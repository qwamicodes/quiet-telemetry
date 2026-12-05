"""Check an app's quiet logging: start it, send the probes, read its JSON lines.

Usage: python3 verify_logging.py logging-probes.json
Standard library only. Exits 1 if any check fails.
"""

import json
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

CANARY = "quietcanary7c1e"
LEVELS = {"info", "warn", "error"}
LEGACY_KEYS = ("wideEvents", "status")
START_TIMEOUT_S = 30
SETTLE_S = 1.0


def load_config(path):
    with open(path) as file:
        return json.load(file)


def start_app(command):
    """Start the app and collect every line it prints, on stdout and stderr: a secret must reach neither."""
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    lines = []

    def read():
        for line in process.stdout:
            lines.append(line.rstrip("\n"))

    threading.Thread(target=read, daemon=True).start()
    return process, lines


def wait_until_up(url):
    deadline = time.time() + START_TIMEOUT_S
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=1)
            return True
        except urllib.error.HTTPError:
            return True  # any HTTP answer means the server is up
        except Exception:
            time.sleep(0.3)
    return False


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def with_canaries(probe):
    """The same probe carrying fake secrets in its headers, query and body."""
    path = probe["path"] + ("&" if "?" in probe["path"] else "?") + "token=" + CANARY
    headers = {**probe.get("headers", {}), "authorization": "Bearer " + CANARY, "cookie": "session=" + CANARY}
    body = probe.get("body")
    if isinstance(body, dict):
        body = {**body, "password": CANARY, "api_key": CANARY}
    return {**probe, "name": probe["name"] + " (with fake secrets)", "path": path, "headers": headers, "body": body, "status": None}


def send(url, probe):
    """Send one probe. Returns (status, request id from the response)."""
    data = None
    headers = dict(probe.get("headers", {}))
    if "body" in probe and probe["body"] is not None:
        data = json.dumps(probe["body"]).encode()
        headers.setdefault("content-type", "application/json")
    request = urllib.request.Request(url + probe["path"], data=data, headers=headers, method=probe.get("method", "GET"))
    try:
        response = OPENER.open(request, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    return response.status, response.headers.get("x-request-id")


def parse_lines(raw_lines):
    events, other = [], []
    for raw in raw_lines:
        try:
            value = json.loads(raw)
        except ValueError:
            other.append(raw)
            continue
        if isinstance(value, dict):
            events.append(value)
        else:
            other.append(raw)
    return events, other


def check_common(event, problems):
    if not isinstance(event.get("timestamp"), str):
        problems.append("no `timestamp` string")
    if event.get("level") not in LEVELS:
        problems.append(f"`level` is {event.get('level')!r}, not info, warn or error")
    if not isinstance(event.get("service"), str):
        problems.append("no `service`")
    for key in LEGACY_KEYS:
        if key in event:
            problems.append(f"has the old `{key}` field")
    if not isinstance(event.get("duration_ms"), (int, float)):
        problems.append("no numeric `duration_ms`")
    rate = event.get("sample_rate")
    if event.get("sample_reason") == "sampled" and not (
            isinstance(rate, (int, float)) and not isinstance(rate, bool) and 0 < rate <= 1):
        problems.append(f"a `sampled` line needs a `sample_rate` from 0 to 1, has {rate!r}")


def check_request_line(event, status):
    problems = []
    check_common(event, problems)
    if not isinstance(event.get("method"), str):
        problems.append("no `method`")
    path = event.get("path")
    if not isinstance(path, str):
        problems.append("no `path`")
    elif "?" in path:
        problems.append("`path` includes the query string")
    if event.get("status_code") != status:
        problems.append(f"`status_code` is {event.get('status_code')!r}, the client got {status}")
    if not isinstance(event.get("request"), dict):
        problems.append("no `request` object")
    if status >= 400 and event.get("level") != "error":
        problems.append(f"status {status} but `level` is {event.get('level')!r}")
    if status >= 500 and not isinstance(event.get("error"), dict):
        problems.append(f"status {status} but no `error`")
    return problems


def check_job_line(event):
    problems = []
    check_common(event, problems)
    for key in ("queue", "flow"):
        if not isinstance(event.get(key), str):
            problems.append(f"no `{key}`")
    attempt = event.get("attempt")
    if not isinstance(attempt, int) or attempt < 1:
        problems.append("`attempt` is not a number from 1")
    return problems


def main():
    config = load_config(sys.argv[1])
    url = config["url"].rstrip("/")
    process, raw_lines = start_app(config["command"])
    failures = []
    notes = []
    try:
        if not wait_until_up(url):
            print(f"FAIL  the app did not answer at {url} within {START_TIMEOUT_S}s")
            sys.exit(1)
        startup_lines = len(raw_lines)
        sent = []
        for probe in config["probes"]:
            for variant in (probe, with_canaries(probe)):
                status, request_id = send(url, variant)
                expected = variant.get("status")
                if expected is not None and status != expected:
                    failures.append(f"{variant['name']}: expected status {expected}, got {status}")
                sent.append((variant["name"], status, request_id))
        time.sleep(SETTLE_S)
    finally:
        process.terminate()
        process.wait(timeout=10)

    events, other = parse_lines(raw_lines[startup_lines:])
    by_id = {}
    for event in events:
        by_id.setdefault(event.get("request_id"), []).append(event)

    for name, status, request_id in sent:
        if not request_id:
            failures.append(f"{name}: the response has no x-request-id header")
            continue
        lines = [event for event in by_id.get(request_id, []) if "job_id" not in event]
        if len(lines) > 1:
            failures.append(f"{name}: {len(lines)} lines for one request (expected one)")
            continue
        if not lines:
            if status >= 400 and status != 404:
                failures.append(f"{name}: no line for a {status} (failures are always kept)")
            else:
                notes.append(f"{name}: no line ({status}); fine if sampling dropped it")
            continue
        for problem in check_request_line(lines[0], status):
            failures.append(f"{name}: {problem}")

    for event in events:
        if "job_id" in event:
            for problem in check_job_line(event):
                failures.append(f"job {event.get('job_id')}: {problem}")

    leaked = [raw for raw in raw_lines if CANARY in raw]
    if leaked:
        failures.append(f"a fake secret reached the output in {len(leaked)} line(s): {leaked[0][:160]}")
    if other:
        notes.append(f"{len(other)} output line(s) after startup are not JSON objects, e.g. {other[0][:120]!r}")

    for note in notes:
        print(f"NOTE  {note}")
    for failure in failures:
        print(f"FAIL  {failure}")
    checked = len(sent)
    print(f"\n{checked} requests sent, {len(events)} lines read, {len(failures)} problem(s)")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()

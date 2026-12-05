# quiet · Django · Bodies and response

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
The line says what was sent and what went back, on every route: the request body, the
response headers and the response body.

```json
"request": {"route": "/signup", "body": {"email": "ama@example.com", "password": "[REDACTED]"}},
"response": {"headers": {"content-type": "application/json", "location": "/users/u1"}, "body": {"id": "u1"}}
```

The app writes everything; quiet decides what to keep, trim or hide. What can't be
written as it is:
- **JSON, form and text bodies are read when the request arrives.** Django keeps
  `request.body`, so DRF and the view still read it as usual.
- **Uploads are read after the view**, from the fields and files it (or DRF) parsed, so
  a large file is never loaded twice. Files become their name, type and size. An upload
  the view never parsed is left out.
- **Only JSON response bodies are read.** A streaming response is never read: reading
  it would use it up before the client gets it. Every response's headers are recorded.

Bodies and headers go through the redaction phase like the rest of the line, so keys
in `REDACT_KEYS` (passwords, tokens, `set-cookie`…) show `"[REDACTED]"`.

## Step 1 — Look first
List (file:line):
- secret-looking field names in request and response bodies that `REDACT_KEYS` doesn't
  cover yet (a PIN, an OTP, a national id number…), and offer to add them to
  `REDACT_KEYS`;
- views that read `request.read()` or `request.stream` themselves.
Stop.

## Step 2 — Body helper
Add a body module next to the request event module (propose the name if the Layout
doesn't list one):

```python
import json
from urllib.parse import parse_qsl

from django.core.files.uploadedfile import UploadedFile

READ_ON_ARRIVAL = ("application/json", "application/x-www-form-urlencoded", "text/")


def content_type_of(request) -> str:
    """The request's content type, or "" when it has none."""
    if not request.content_type:
        return ""
    return request.content_type


def file_summary(upload: UploadedFile) -> dict:
    """A file as its name, type and size: the file itself is never read."""
    return {"file": upload.name, "type": upload.content_type, "size": upload.size}


def parsed(content_type: str, raw: bytes):
    """A small body as plain JSON: JSON parsed, a form as a dict, text as text."""
    if content_type == "application/json":
        return json.loads(raw)
    if content_type == "application/x-www-form-urlencoded":
        return dict(parse_qsl(raw.decode(), keep_blank_values=True))
    return raw.decode()


def body_on_arrival(request):
    """JSON, form and text bodies, read when the request arrives. Django keeps `request.body`,
    so DRF and the view still read it as usual. Uploads are left for `body_after_view`."""
    content_type = content_type_of(request)
    if not content_type.startswith(READ_ON_ARRIVAL) or not request.body:
        return None
    try:
        return parsed(content_type, request.body)
    except ValueError:
        return request.body.decode(errors="replace")


def body_after_view(request, arrived):
    """The request body for the line: what was read on arrival or, for an upload, the fields
    and files the view (or DRF) parsed. An upload the view never parsed is left out."""
    if arrived is not None:
        return arrived
    if not content_type_of(request).startswith("multipart/form-data"):
        return None
    if not hasattr(request, "_files"):
        return None
    fields = {key: request.POST.get(key) for key in request.POST}
    files = {key: file_summary(upload) for key, upload in request.FILES.items()}
    return {**fields, **files}


def response_body(response):
    """The response body, for JSON responses only. A streaming response is never read."""
    if response.streaming:
        return None
    if not response.get("Content-Type", "").startswith("application/json"):
        return None
    try:
        return json.loads(response.content)
    except ValueError:
        return None


def response_part(response) -> dict:
    """Every response header (lowercase names) and the response body."""
    part = {"headers": {name.lower(): value for name, value in response.headers.items()}}
    body = response_body(response)
    if body is not None:
        part["body"] = body
    return part
```

Its test, next to it:

```python
import json

from django.core.files.uploadedfile import SimpleUploadedFile
from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
from django.test import RequestFactory

from <body module> import body_after_view, body_on_arrival, response_part

factory = RequestFactory()


def test_a_json_body_is_read_on_arrival_and_the_view_can_still_read_it():
    request = factory.post("/", json.dumps({"a": 1}), content_type="application/json")
    assert body_on_arrival(request) == {"a": 1}
    assert json.loads(request.body) == {"a": 1}


def test_an_upload_is_left_for_after_the_view_and_files_are_summarised():
    request = factory.post("/", {"note": "id", "file": SimpleUploadedFile("card.png", b"abc", content_type="image/png")})
    assert body_on_arrival(request) is None
    request.FILES  # what the view (or DRF) does
    assert body_after_view(request, None) == {"note": "id", "file": {"file": "card.png", "type": "image/png", "size": 3}}


def test_only_json_response_bodies_are_read_and_streams_never():
    assert response_part(JsonResponse({"ok": True}))["body"] == {"ok": True}
    assert "body" not in response_part(HttpResponse("<p>hi</p>"))
    assert "body" not in response_part(StreamingHttpResponse(iter(["a"]), content_type="application/json"))


def test_every_response_header_with_lowercase_names():
    response = JsonResponse({})
    response["Location"] = "/x"
    assert response_part(response)["headers"]["location"] == "/x"
```

## Step 3 — Use it in the request event
In the request event module, make these changes. Nothing else in it changes.

Import the helper:

```python
from <body module> import body_after_view, body_on_arrival, response_part
```

`write` takes what was exchanged, and adds the request body and the response to the
line:

```python
    def write(self, status: int, matched: dict, exchange: dict | None = None) -> None:
        …
            if exchange is None:
                exchange = {}
            arrived = {key: value for key, value in self._client.items() if key not in ("method", "path")}
            request = present({**matched, **arrived, "body": exchange.get("request_body")})
            write_line(level, redact({
                **self._fields, "request_id": self._request_id, "method": method, "path": path,
                "request": request, "response": exchange.get("response"), "status_code": status,
                "duration_ms": duration_ms, **sampling_fields(sample_reason, unmatched),
            }))
```

And the middleware reads the body when the request arrives, and the rest once the
response is ready:

```python
    def __call__(self, request):
        request.log = RequestLog(request.request_id, read_request(request))
        arrived = body_on_arrival(request)
        response = self.get_response(request)
        exchange = {"request_body": body_after_view(request, arrived), "response": response_part(response)}
        request.log.write(response.status_code, matched_route(request), exchange)
        return response
```

## Done when
- The body test passes, and the request event tests still pass.
- A request with a JSON body prints `request.body`, with keys in `REDACT_KEYS` as
  `"[REDACTED]"`, and its `response.body` and `response.headers`.
- A rejected input (400) still prints `request.body`.
- A redirect prints `response.headers.location`.
- If a route takes uploads, its line shows each file's name, type and size.
- A streaming response still reaches the client in full, with no `response.body`.
Stop. Show the diff and the lines.

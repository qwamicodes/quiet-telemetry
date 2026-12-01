# quiet · Django · Headers

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
The line says who sent the request, so it can be traced back to a client: every
request header (user agent, device id, app version, tenant…) and, if chosen, the
client's IP, read when the request arrives.

Every header is recorded; quiet decides what to show. Credentials (`authorization`,
`cookie`) are hidden by the redaction phase, which comes next: until it is done, lines
carry them as sent.

Not in this phase: redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
List what sits in front of the app (Traefik, Nginx, Cloudflare, a load balancer) and which
  header carries the client's IP there.
Stop.

## Step 2 — Choose
Ask the user to select one:

**Client IP** (personal data)
1. Don't log it.
2. The connection's address (`socket`, `REMOTE_ADDR`): only when nothing sits in front
   of the app. Behind a proxy (Traefik with Dokploy or Coolify, Nginx, Cloudflare, a
   load balancer) this is the proxy's address, not the client's.
3. From a proxy header (`proxy`): name the header the proxy sets, such as
   `x-forwarded-for` (Traefik, Nginx), `cf-connecting-ip` (Cloudflare) or `x-real-ip`.
   Only correct behind a proxy that sets it.

If Step 1 found a proxy in front of the app, tell the user that option 2 would log the
proxy's address, and which header that proxy sets for option 3.

Stop.

## Step 3 — Constants
Add the selected values to the constants module:

```python
CLIENT_IP = "none"  # "none", "socket" or "proxy"
CLIENT_IP_HEADER = "x-forwarded-for"  # used only with "proxy"
```

If the app already relies on a middleware that rewrites `REMOTE_ADDR` from a proxy
header (django-ipware, a `SECURE_PROXY_SSL_HEADER`-style setup), say so: option 2 then
reads what that middleware wrote.

## Step 4 — Request context
The request context module after this phase, in full. `read_request` now also reads
every header and the client's IP, and the helpers above it are new. Views and services
can read them from `request.headers` as before, and the line gets them:

```python
import re
from urllib.parse import parse_qsl

from <constants module> import CLIENT_IP, CLIENT_IP_HEADER

# A DRF router's regex group, such as `(?P<pk>[^/.]+)`.
NAMED_GROUP = re.compile(r"\(\?P<(\w+)>[^)]*\)")


def query_of(request) -> dict | None:
    """The query string as a dict, or None when there is none."""
    query = dict(parse_qsl(request.META.get("QUERY_STRING", ""), keep_blank_values=True))
    if not query:
        return None
    return query


def headers_of(request) -> dict:
    """Every request header, lowercase names. The redaction phase hides credentials (authorization, cookie…)."""
    return {name.lower(): value for name, value in request.headers.items()}


def first_address(value: str | None) -> str | None:
    """The first address in a proxy header such as `x-forwarded-for: client, proxy1`."""
    if not value:
        return None
    first = value.split(",")[0].strip()
    if not first:
        return None
    return first


def client_ip(request) -> str | None:
    """The client's IP, per the CLIENT_IP choice."""
    if CLIENT_IP == "socket":
        return request.META.get("REMOTE_ADDR")
    if CLIENT_IP == "proxy":
        return first_address(request.headers.get(CLIENT_IP_HEADER))
    return None


def read_request(request) -> dict:
    """What came in, read the moment the request arrives."""
    return {
        "method": request.method,
        "path": request.path,
        "query": query_of(request),
        "headers": headers_of(request),
        "ip": client_ip(request),
    }


def route_of(pattern: str) -> str:
    """A route as people read it: `^orders/(?P<pk>[^/.]+)$` becomes `/orders/<pk>`."""
    route = NAMED_GROUP.sub(r"<\1>", pattern).lstrip("^").rstrip("$")
    return "/" + route.lstrip("/")


def matched_route(request) -> dict:
    """The route that matched and its params. An unmatched request has neither."""
    match = request.resolver_match
    if match is None:
        return {}
    if not match.kwargs:
        return {"route": route_of(match.route)}
    return {"route": route_of(match.route), "params": match.kwargs}
```

## Step 5 — The request event
In `RequestLog.write`, the request section now takes everything that arrived except
the method and path, which sit at the top of the line:

```python
            arrived = {key: value for key, value in self._client.items() if key not in ("method", "path")}
            request = present({**matched, **arrived})
```

Nothing else in the module changes. Keep what earlier phases chose.

## Done when
- A line shows every request header under `request.headers` (lowercase names), and
  `request.ip` if chosen.
- The IP appears only if chosen, from the chosen source.
- The request event tests still pass.
Stop. Show the diff and the lines.

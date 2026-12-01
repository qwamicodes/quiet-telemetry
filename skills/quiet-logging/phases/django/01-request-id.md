# quiet · Django · Request id

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
Every request gets one id, set before anything else runs. Views read it as
`request.request_id`, and the response returns it in the `x-request-id` header, so a
client or a support ticket can quote it.

Not in this phase: the request line itself (the request event phase writes it),
flow names, breadcrumbs, errors, levels, headers, redaction, sampling, jobs.

## Step 1 — Look first
List (file:line): any existing request-id middleware (django-request-id, django-guid,
django-log-request-id…), and anything that reads or sets `X-Request-Id`.
If one already exists and does what Step 2 does, keep it: it only needs to set
`request.request_id` and the response header.
Stop.

## Step 2 — Choose
Ask the user to select one:

1. **Server only**: every request gets a new id. Client-sent ids are ignored.
2. **Accept client id**: use the client's `x-request-id` if it is valid, otherwise
   generate one. Client and server logs share one id.
3. **Keep both**: always generate the server id, and log a valid client id separately
   as `client_request_id`. Clients can't reuse another request's id.

Stop. Write only the selected option, and record it in the Layout section of
`docs/logging.md` (later phases read it).

## Step 3 — Request id middleware
Add to the constants module (options 2 and 3 only):

```python
REQUEST_ID_PATTERN = r"^[A-Za-z0-9_.-]{1,128}$"  # blocks oversized or unsafe ids
```

The middleware, in the agreed module:

```python
import re
import uuid

from <constants module> import REQUEST_ID_HEADER, REQUEST_ID_PATTERN

VALID_ID = re.compile(REQUEST_ID_PATTERN)


def client_request_id(request) -> str | None:
    """The client's id, if it sent a valid one. Options 2 and 3 only."""
    request_id = request.headers.get(REQUEST_ID_HEADER)
    if not request_id or not VALID_ID.match(request_id):
        return None
    return request_id


class RequestIdMiddleware:
    """Gives every request an id (`request.request_id`) and returns it in the response header."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.request_id = str(uuid.uuid4())                               # options 1 and 3
        # request.request_id = client_request_id(request) or str(uuid.uuid4())  # option 2
        response = self.get_response(request)
        response[REQUEST_ID_HEADER] = request.request_id
        return response
```

Option 1 doesn't need `client_request_id`, `VALID_ID` or `REQUEST_ID_PATTERN`: leave
them out. Django turns every exception into a response before this middleware sees it,
so error responses get the header too.

## Step 4 — Test
Next to the middleware, following the codebase's test layout (pytest-django or
Django's `TestCase`). Keep the cases for the selected option only:

```python
from django.test import Client


def test_the_response_returns_an_id():
    assert Client().get("/").headers["x-request-id"]


def test_an_unmatched_route_and_a_failed_request_still_get_an_id():
    client = Client(raise_request_exception=False)
    assert client.get("/no-such-route").headers["x-request-id"]


# Options 1 and 3: a client id is never used as the request id
def test_ignores_the_client_id():
    response = Client().get("/", HTTP_X_REQUEST_ID="web-abc123")
    assert response.headers["x-request-id"] != "web-abc123"


# Option 2: a valid client id is kept, an invalid one is replaced
def test_keeps_a_valid_client_id():
    assert Client().get("/", HTTP_X_REQUEST_ID="web-abc123").headers["x-request-id"] == "web-abc123"


def test_replaces_an_invalid_client_id():
    assert Client().get("/", HTTP_X_REQUEST_ID="bad id").headers["x-request-id"] != "bad id"
```

## Step 5 — Use it
Add the middleware to `MIDDLEWARE`, first, so it runs for every request, including
unknown routes and requests other middleware reject. Until the request event phase,
nothing else changes.

## Done when
- The test passes.
- A request to any route, including an unknown one and one whose view raises, returns
  `x-request-id`.
Stop. Show the diff and the test output.

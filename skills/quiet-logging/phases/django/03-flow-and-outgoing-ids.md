# quiet · Django · Flow names and outgoing ids

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
Every route's line carries a `flow`: a short, stable business name such as
`create_order`. quiet uses it to label rows in the stream. It is not an id.
When this service calls another service of ours, it sends its `request_id` so both
lines share one id. Third-party APIs never receive it.

Not in this phase: business breadcrumbs, error shape, levels, headers, redaction,
sampling, jobs.

## Step 1 — Name the flows
List every route (`urls.py` files and DRF routers, with each ViewSet's actions) and
propose a flow name:

| Method | Route | View (action) | Proposed flow | Notes |
|---|---|---|---|---|
| POST | /orders | OrderViewSet (create) | create_order | |

Naming rules:
- `snake_case`, written as `<verb>_<noun>`: `create_order`, `list_orders`,
  `refund_payment`, `sign_in`.
- Business language, not URL language: `sign_in`, not `post_auth_login`.
- One flow per route and method. The same operation keeps the same name across API
  versions.
- Health checks, docs, admin and static routes get no flow unless the user asks.
- If a view already sets a flow-like name (a log message or span name), reuse it.

Existing project: flag routes where you are unsure what the operation is.
Stop. The user reviews and edits the names.

## Step 2 — Where flow is set
Ask the user to select one:

1. **On the view**: `@flow("create_order")` on a function view, `flow = "…"` on a class
   view, or `flows = {"create": "create_order", …}` on a ViewSet. The middleware reads it
   before the view runs, so a rejected input (400) still carries the flow.
2. **In the view**: `request.log.set_flow("create_order")` as the first line.
   Requests rejected before that line (authentication, permissions, a DRF parse error)
   have no flow.

Stop.

## Step 3 — Add the flows
Both options: add a `set_flow` method to `RequestLog`, next to `fail`:

```python
    def set_flow(self, name: str) -> None:
        """Middleware only: name the flow (from the view's `flow`)."""
        self._fields["flow"] = name
```

Option 1: add these to the request event module, before the middleware class:

```python
def flow(name: str):
    """Names a function view's flow: `@flow("create_order")`, above `@api_view`."""
    def name_view(view):
        view.flow = name
        return view
    return name_view


def view_class_of(view_func):
    """The class behind a view: DRF's `cls`, Django's `view_class`, or None for a function view."""
    if hasattr(view_func, "cls"):
        return view_func.cls
    return getattr(view_func, "view_class", None)


def flow_of(view_func, method: str) -> str | None:
    """The view's flow: `@flow` on a function, or `flow` / `flows` on a DRF or Django class."""
    named = getattr(view_func, "flow", None)
    if named:
        return named
    view_class = view_class_of(view_func)
    flows = getattr(view_class, "flows", None)       # a ViewSet: {"create": "create_order", …}
    actions = getattr(view_func, "actions", None)    # the router's {"post": "create", …}
    if flows and actions:
        return flows.get(actions.get(method.lower()))
    return getattr(view_class, "flow", None)
```

and this method to `RequestEventMiddleware`, before `process_exception`:

```python
    def process_view(self, request, view_func, view_args, view_kwargs):
        """Before the view runs (and before DRF validates), so a rejected input still has the flow."""
        name = flow_of(view_func, request.method)
        if name:
            request.log.set_flow(name)
        return None
```

Then on the views:

```python
from <request event module> import flow


class OrderViewSet(viewsets.ModelViewSet):
    flows = {"list": "list_orders", "create": "create_order", "retrieve": "get_order"}
    …


class Health(APIView):
    flow = "check_health"
    …


@flow("refund_payment")            # above @api_view
@api_view(["POST"])
def refund(request):
    …
```

Option 2: call `request.log.set_flow(…)` as the first line of each view (or ViewSet
action).

Use the reviewed names exactly. Add a **Flows** section to `docs/logging.md`
listing them (method, route, flow), and keep it in sync when routes change.

## Step 4 — Outgoing calls
List every outgoing HTTP call (file:line): requests, httpx, urllib or any shared API
client. For each, say whether it goes to **one of our services** or a **third party**
(payments, email, SMS…).
Stop. The user confirms the list.

For calls to our own services only, send the id in the header:

```python
response = httpx.get(f"{INVENTORY_URL}/stock", headers={REQUEST_ID_HEADER: request.request_id})
```

- If calls to that service already go through one shared client (a `requests.Session`
  or `httpx.Client`), add the header there once, with the request id as a parameter.
- Never send the id to third parties.
- The receiving service must use the request id phase's option 2 (accept client id)
  to keep it. If it uses option 1 or 3, say so.
- What came back is recorded in the breadcrumbs phase, with `request.log.add`.

## Done when
- Every route in the Flows section prints its flow on success, on an exception and
  (option 1) on a rejected input. Show one of each.
- One call to our own service shows the same `request_id` in both services' lines,
  or this is reported as "no calls between our services".
- No third-party call sends `x-request-id`.
Stop. Show the diff and the lines.

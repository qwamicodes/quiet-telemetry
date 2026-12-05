# quiet · Django · Business breadcrumbs

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13; the view and service code below is an example to adapt.

## Before you start
Also read the Flows section of `docs/logging.md`: this phase works through it.

## Goal
When something goes wrong, the line alone says what happened: who it was for, what
it was working on, which step it reached, what each step returned, and what failed.
Nobody should need to open the code to understand a line.

Views and services add to the line with `request.log.add(entity, data)`. Entities and
keys are free-form: add whatever explains the flow. A second `add` on the same entity
merges into it, and any value (dates, decimals, UUIDs, dataclasses, sets, errors,
circular data) becomes plain JSON.

Not in this phase: error shape, levels, headers, redaction, sampling, jobs,
request/response bodies.

## Rules
- **One entity per thing, owned by its module.** `orders` adds `order`, `payments`
  adds `payment`, auth adds `user`. Keys are `snake_case`.
- **Same entity, same keys** in every flow. `order.id` is never `order_id` elsewhere.
- **Add what you know before a step, then its result after it**, so a step that
  throws still shows what it was doing:

  ```python
  log.add("payment", {"provider": "paystack"})
  charge = paystack.charge(order)
  log.add("payment", {"reference": charge.reference, "status": charge.status})
  ```

- **Record outcomes, not just errors.** A step that returns a decision without
  raising still adds it: `log.add("payment", {"status": "declined", "reason": "insufficient_funds"})`.
- **Ids, counts, amounts, statuses, reasons.** Not sentences or free text.
- **Money** is an integer in minor units with its currency:
  `"total_minor": 125000, "currency": "GHS"`. Never floats, and not `Decimal`.
- **Numbers say their unit in the key:** `_ms` for durations, `_bytes` for sizes, `_minor`
  for money, `_count` for counts (`retry_after_ms`, `file_bytes`, `item_count`). A bare
  number makes the reader guess, and quiet reads these endings as measurements.
- **Third-party results** are the few fields you'd search on, never the raw response.
- **No lists that grow.** Use a count (`item_count`), or at most the first few ids.
- **Omit, don't null.** If a value isn't known, leave the key out (`None` is dropped).
- **Never added:** passwords, tokens, card or account numbers, full addresses, file
  contents, whole request or response bodies.

## Step 1 — Map each flow
For every flow in the Flows section, read its view and the services it calls,
and list what the line should say:

| Flow | Step | Entity | Before the step | After the step | Module (file:line) |
|---|---|---|---|---|---|
| create_order | auth | user | | id | auth middleware |
| create_order | insert order | order | item_count | id, total_minor, currency | orders/services.py:12 |
| create_order | charge | payment | provider | reference, status | payments/services.py:8 |

Existing project: include what current log lines in those functions already carry,
and say which lines they come from.
Stop. The user reviews the table.

## Step 2 — Personal data
Ask the user to select one for email and phone numbers:

1. **Keep visible**: allowed on the line (quiet shows them by default).
2. **Leave out**: use the user id only.

Stop.

## Step 3 — `log.add`
Add a fields module next to the request event module (propose the name if the Layout
doesn't list one). It is what `log.add` does: merge into an entity at any depth, turn
dates, decimals, UUIDs, enums, dataclasses, sets and exceptions into plain JSON, drop
`None`, survive circular data, and refuse the keys the middleware owns:

```python
from dataclasses import asdict, is_dataclass
from datetime import date, datetime, time
from decimal import Decimal
from enum import Enum
from uuid import UUID

# Keys the middleware owns. `log.add` can't overwrite them: flow comes from the view, errors from `capture`.
RESERVED = {
    "timestamp", "level", "service", "env", "version", "commit_sha",
    "request_id", "client_request_id", "method", "path", "request", "response", "status_code", "duration_ms",
    "flow", "error", "sample_reason", "sample_rate",
    "queue", "job_id", "attempt", "queue_wait_ms", "retry", "final",
}

SCALARS = (bool, int, float, str)


def clean(value, path=frozenset()):
    """Make a value safe for a JSON line: dates, decimals, UUIDs, enums, dataclasses, sets and
    exceptions become plain JSON; None inside a dict is dropped; a loop back to a parent is marked."""
    if value is None or isinstance(value, SCALARS):
        return value
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, (Decimal, UUID)):
        return str(value)
    if isinstance(value, Enum):
        return clean(value.value, path)
    if isinstance(value, BaseException):
        return {"name": type(value).__name__, "message": str(value)}
    if id(value) in path:
        return "[CIRCULAR]"
    inner = path | {id(value)}
    if is_dataclass(value) and not isinstance(value, type):
        return clean(asdict(value), inner)
    if isinstance(value, dict):
        return {str(key): clean(item, inner) for key, item in value.items() if item is not None}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [clean(item, inner) for item in value]
    return str(value)


def merge(current, new):
    """Merge `new` into `current`: dicts merge key by key, at any depth; anything else replaces."""
    if not isinstance(current, dict) or not isinstance(new, dict):
        return new
    merged = dict(current)
    for key, value in new.items():
        merged[key] = merge(current.get(key), value)
    return merged


def add_fields(fields: dict, entity: str, data) -> bool:
    """Add `data` under `entity` on the line. A second add for the same entity merges into it.
    Returns False, and changes nothing, when the entity is empty or reserved, or data is None."""
    key = entity.strip()
    if not key or key in RESERVED or data is None:
        return False
    fields[key] = merge(fields.get(key), clean(data))
    return True
```

```python
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal

from <fields module> import add_fields


def test_a_second_add_merges_into_the_entity_at_any_depth():
    fields = {}
    add_fields(fields, "payment", {"provider": "paystack", "attempt": {"n": 1}})
    add_fields(fields, "payment", {"status": "success", "attempt": {"at": "now"}})
    assert fields == {"payment": {"provider": "paystack", "status": "success", "attempt": {"n": 1, "at": "now"}}}


def test_lists_and_plain_values_replace_instead_of_merging():
    fields = {}
    add_fields(fields, "cart", {"ids": ["a", "b"]})
    add_fields(fields, "cart", {"ids": ["c"]})
    add_fields(fields, "cache", "miss")
    add_fields(fields, "cache", "hit")
    assert fields == {"cart": {"ids": ["c"]}, "cache": "hit"}


@dataclass
class Fee:
    name: str
    amount: Decimal


def test_values_become_plain_json_and_none_is_dropped():
    fields = {}
    add_fields(fields, "order", {
        "at": datetime(2026, 11, 29, tzinfo=timezone.utc), "fee": Fee("momo", Decimal("0.50")),
        "tags": {"a"}, "note": None, "failure": ValueError("x"),
    })
    assert fields == {"order": {
        "at": "2026-11-29T00:00:00+00:00", "fee": {"name": "momo", "amount": "0.50"},
        "tags": ["a"], "failure": {"name": "ValueError", "message": "x"},
    }}


def test_survives_circular_data():
    loop = {"id": "l"}
    loop["self"] = loop
    fields = {}
    add_fields(fields, "loop", loop)
    assert fields == {"loop": {"id": "l", "self": "[CIRCULAR]"}}


def test_refuses_reserved_or_empty_entities_and_none():
    fields = {}
    assert add_fields(fields, "status_code", 1) is False
    assert add_fields(fields, "flow", "x") is False
    assert add_fields(fields, "error", {}) is False
    assert add_fields(fields, "  ", {}) is False
    assert add_fields(fields, "cart", None) is False
    assert fields == {}
```

Then, in the request event module, add a `Log` type before `RequestLog`, and an `add`
method to `RequestLog`, first among its methods:

```python
from typing import Any, Protocol

from <fields module> import add_fields
…


class Log(Protocol):
    """What views and services use. A job's log has the same methods, so services work in both."""

    def add(self, entity: str, data: Any) -> bool: ...
…
    def add(self, entity: str, data: Any) -> bool:
        """Add to an entity on this request's line; a second add merges into it."""
        return add_fields(self._fields, entity, data)
```

`add` returns `False` when it refused the data (a reserved or empty entity, or
`None`); it never raises.

## Step 4 — Pass `log` to services
Services that add to the line take `log` as their first parameter, typed with the
`Log` type from the request event module:

```python
from <request event module> import Log


def create_order(log: Log, user_id: str, items: list[str]) -> Order: …
```

List every function whose signature changes and every place that calls it.
Stop. The user confirms the list.

## Step 5 — Add the breadcrumbs
Add the reviewed `log.add` calls, in the view and in each service:

```python
# orders/views.py
class OrderViewSet(viewsets.ModelViewSet):
    flows = {"create": "create_order", …}

    def create(self, request):
        serializer = OrderSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        request.log.add("user", {"id": request.user.id})
        order = create_order(request.log, request.user.id, serializer.validated_data["items"])
        return Response(OrderSerializer(order).data, status=201)
```

```python
# orders/services.py
def create_order(log: Log, user_id: str, items: list[str]) -> Order:
    log.add("order", {"item_count": len(items)})
    order = Order.objects.create(user_id=user_id, items=items)
    log.add("order", {"id": order.id, "total_minor": order.total_minor, "currency": order.currency})
    charge_payment(log, order)
    return order
```

```python
# payments/services.py
def charge_payment(log: Log, order: Order) -> Charge:
    log.add("payment", {"provider": "paystack"})
    charge = paystack.charge(order)
    log.add("payment", {"reference": charge.reference, "status": charge.status})
    if charge.status == "declined":
        log.add("payment", {"reason": charge.reason})
    return charge
```

Then write an **Entities** section in `docs/logging.md`: each entity, the module
that adds it and its keys, so the next person adds to the same shape.

Existing project: when a log line in these functions only repeated what the
breadcrumbs now carry, remove it. Keep lines that record something the line doesn't
(audit, security).

## Done when
The fields test passes. For one flow, show a success line and a failure line where a later step failed.
Reading only the failure line, it is clear who it was for, which step failed, and
what the earlier steps had done. Example:

`{"flow":"create_order","user":{"id":"u107"},"order":{"item_count":2,"id":"ord_u107"},"payment":{"provider":"paystack"},"error":{"name":"Error","message":"paystack timeout"},"status_code":500,…}`

- Every flow in the Flows section has its breadcrumbs.
- No secret, card number or raw provider payload appears on any line.
Stop. Show the diff and the lines.

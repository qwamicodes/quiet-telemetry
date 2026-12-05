# quiet · Gin · Business breadcrumbs

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26; the
handler and service code below is an example to adapt.

## Before you start
Also read the Flows section of `docs/logging.md`: this phase works through it.

## Goal
When something goes wrong, the line alone says what happened: who it was for, what
it was working on, which step it reached, what each step returned, and what failed.
Nobody should need to open the code to understand a line.

Handlers and services add to the line with `qlog.Add(ctx, entity, data)`, using the
`ctx` they already receive. Entities and keys are free-form: add whatever explains the
flow. A second `Add` on the same entity merges into it, and any value (structs with
their JSON tags, times, maps, slices, errors) becomes plain JSON.

Not in this phase: error shape, levels, headers, redaction, sampling, jobs,
request/response bodies.

## Rules
- **One entity per thing, owned by its package.** `orders` adds `order`, `payments`
  adds `payment`, auth adds `user`. Keys are `snake_case`.
- **Same entity, same keys** in every flow. `order.id` is never `order_id` elsewhere.
- **Add what you know before a step, then its result after it**, so a step that
  fails still shows what it was doing:

  ```go
  qlog.Add(ctx, "payment", qlog.Fields{"provider": "paystack"})
  charge, err := paystack.Charge(ctx, order)
  if err != nil {
  	return err
  }
  qlog.Add(ctx, "payment", qlog.Fields{"reference": charge.Reference, "status": charge.Status})
  ```

- **Record outcomes, not just errors.** A step that returns a decision without an
  error still adds it: `qlog.Add(ctx, "payment", qlog.Fields{"status": "declined", "reason": "insufficient_funds"})`.
- **Ids, counts, amounts, statuses, reasons.** Not sentences or free text.
- **Money** is an integer in minor units with its currency:
  `"total_minor": 125000, "currency": "GHS"`. Never `float64`.
- **Numbers say their unit in the key:** `_ms` for durations, `_bytes` for sizes, `_minor`
  for money, `_count` for counts (`retry_after_ms`, `file_bytes`, `item_count`). A bare
  number makes the reader guess, and quiet reads these endings as measurements.
- **Third-party results** are the few fields you'd search on, never the raw response.
- **No lists that grow.** Use a count (`item_count`), or at most the first few ids.
- **Omit, don't null.** If a value isn't known, leave the key out (`nil` is dropped).
- **Never added:** passwords, tokens, card or account numbers, full addresses, file
  contents, whole request or response bodies.

## Step 1 — Map each flow
For every flow in the Flows section, read its handler and the services it calls,
and list what the line should say:

| Flow | Step | Entity | Before the step | After the step | Package (file:line) |
|---|---|---|---|---|---|
| create_order | auth | user | | id | auth middleware |
| create_order | insert order | order | item_count | id, total_minor, currency | orders/service.go:12 |
| create_order | charge | payment | provider | reference, status | payments/service.go:8 |

Also list the services in these flows that don't take `ctx context.Context` yet.

Existing project: include what current log lines in those functions already carry,
and say which lines they come from.
Stop. The user reviews the table.

## Step 2 — Personal data
Ask the user to select one for email and phone numbers:

1. **Keep visible**: allowed on the line (quiet shows them by default).
2. **Leave out**: use the user id only.

Stop.

## Step 3 — `qlog.Add`
Add a fields file to the logging package. It is what `Add` does: merge into an entity
at any depth, turn any value into plain JSON the way `encoding/json` writes it, turn
errors into their type and message, drop `nil`, survive cycles, and refuse the keys
the middleware owns:

```go
package qlog

import (
	"encoding/json"
	"fmt"
	"strings"
)

// reserved are the keys the middleware owns. Add can't overwrite them: flow comes from
// the route, errors from Capture.
var reserved = map[string]bool{
	"timestamp": true, "level": true, "service": true, "env": true, "version": true, "commit_sha": true,
	"request_id": true, "client_request_id": true, "method": true, "path": true, "request": true,
	"response": true, "status_code": true, "duration_ms": true, "flow": true, "error": true,
	"sample_reason": true, "sample_rate": true, "queue": true, "job_id": true, "attempt": true, "queue_wait_ms": true,
	"retry": true, "final": true,
}

// clean makes a value safe for a JSON line, the way encoding/json writes it (struct
// tags, times as RFC 3339). Errors become their type and message; nil values inside
// maps are dropped; a value JSON can't hold (a cycle, a channel) becomes a short note.
func clean(value any) any {
	encoded, err := json.Marshal(errorsAsFields(value))
	if err != nil {
		return "[unserializable: " + err.Error() + "]"
	}
	var plain any
	if err := json.Unmarshal(encoded, &plain); err != nil {
		return "[unserializable]"
	}
	return dropNulls(plain)
}

// errorsAsFields turns errors into their type and message, at any depth of maps and
// lists: encoding/json would write most errors as {}.
func errorsAsFields(value any) any {
	switch typed := value.(type) {
	case error:
		return Fields{"name": fmt.Sprintf("%T", typed), "message": typed.Error()}
	case map[string]any:
		converted := Fields{}
		for key, item := range typed {
			converted[key] = errorsAsFields(item)
		}
		return converted
	case []any:
		converted := make([]any, len(typed))
		for index, item := range typed {
			converted[index] = errorsAsFields(item)
		}
		return converted
	}
	return value
}

// dropNulls removes null values from maps at any depth: omit, don't null.
func dropNulls(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		kept := Fields{}
		for key, item := range typed {
			if item == nil {
				continue
			}
			kept[key] = dropNulls(item)
		}
		return kept
	case []any:
		for index, item := range typed {
			typed[index] = dropNulls(item)
		}
		return typed
	}
	return value
}

// merge merges next into current: maps merge key by key, at any depth; anything else replaces.
func merge(current, next any) any {
	currentMap, currentIsMap := current.(map[string]any)
	nextMap, nextIsMap := next.(map[string]any)
	if !currentIsMap || !nextIsMap {
		return next
	}
	merged := Fields{}
	for key, value := range currentMap {
		merged[key] = value
	}
	for key, value := range nextMap {
		merged[key] = merge(currentMap[key], value)
	}
	return merged
}

// addFields adds data under entity. A second add for the same entity merges into it.
// It returns false, and changes nothing, when the entity is empty or reserved or data is nil.
func addFields(fields Fields, entity string, data any) bool {
	key := strings.TrimSpace(entity)
	if key == "" || reserved[key] || data == nil {
		return false
	}
	fields[key] = merge(fields[key], clean(data))
	return true
}
```

Its test (`fields_test.go`):

```go
package qlog

import (
	"errors"
	"reflect"
	"testing"
	"time"
)

func TestASecondAddMergesIntoTheEntityAtAnyDepth(t *testing.T) {
	fields := Fields{}
	addFields(fields, "payment", Fields{"provider": "paystack", "attempt": Fields{"n": 1}})
	addFields(fields, "payment", Fields{"status": "success", "attempt": Fields{"at": "now"}})
	want := Fields{"payment": Fields{"provider": "paystack", "status": "success", "attempt": Fields{"n": float64(1), "at": "now"}}}
	if !reflect.DeepEqual(fields, want) {
		t.Fatalf("got %v", fields)
	}
}

func TestListsAndPlainValuesReplaceInsteadOfMerging(t *testing.T) {
	fields := Fields{}
	addFields(fields, "cart", Fields{"ids": []string{"a", "b"}})
	addFields(fields, "cart", Fields{"ids": []string{"c"}})
	addFields(fields, "cache", "miss")
	addFields(fields, "cache", "hit")
	want := Fields{"cart": Fields{"ids": []any{"c"}}, "cache": "hit"}
	if !reflect.DeepEqual(fields, want) {
		t.Fatalf("got %v", fields)
	}
}

type fee struct {
	Name     string  `json:"name"`
	Minor    int     `json:"amount_minor"`
	Note     *string `json:"note"`
	internal string
}

func TestValuesBecomePlainJSONAndNilIsDropped(t *testing.T) {
	fields := Fields{}
	addFields(fields, "order", Fields{
		"at":      time.Date(2026, 11, 29, 0, 0, 0, 0, time.UTC),
		"fee":     fee{Name: "momo", Minor: 50, internal: "x"},
		"note":    nil,
		"failure": errors.New("x"),
	})
	want := Fields{"order": Fields{
		"at":      "2026-11-29T00:00:00Z",
		"fee":     Fields{"name": "momo", "amount_minor": float64(50)},
		"failure": Fields{"name": "*errors.errorString", "message": "x"},
	}}
	if !reflect.DeepEqual(fields, want) {
		t.Fatalf("got %v", fields)
	}
}

type node struct {
	ID   string `json:"id"`
	Next *node  `json:"next"`
}

func TestSurvivesCircularData(t *testing.T) {
	loop := &node{ID: "l"}
	loop.Next = loop
	fields := Fields{}
	addFields(fields, "loop", loop)
	note, isString := fields["loop"].(string)
	if !isString || note == "" {
		t.Fatalf("got %v", fields["loop"])
	}
}

func TestRefusesReservedOrEmptyEntitiesAndNil(t *testing.T) {
	fields := Fields{}
	for _, entity := range []string{"status_code", "flow", "error", "  "} {
		if addFields(fields, entity, Fields{"x": 1}) {
			t.Errorf("accepted %q", entity)
		}
	}
	if addFields(fields, "cart", nil) || len(fields) != 0 {
		t.Fatalf("got %v", fields)
	}
}
```

Then, in the request event file, add an `add` method to `RequestLog`, before `fail`:

```go
// add adds to an entity on this request's line; a second add merges into it.
func (log *RequestLog) add(entity string, data any) bool {
	log.mu.Lock()
	defer log.mu.Unlock()
	return addFields(log.fields, entity, data)
}
```

And at the end of the file, the function handlers and services call:

```go
// adder is any log that takes breadcrumbs: a request's log, and later a job's.
type adder interface {
	add(entity string, data any) bool
}

// Add adds data to an entity on the line of the request (or job) in ctx; a second add
// merges into it. It returns false, and changes nothing, outside a request, for an
// empty or reserved entity, or for nil data. It never panics.
func Add(ctx context.Context, entity string, data any) bool {
	log, found := ctx.Value(logKey{}).(adder)
	if !found {
		return false
	}
	return log.add(entity, data)
}
```

Values are copied into the line when `Add` is called, so changing a struct afterwards
doesn't change what was logged. A struct field of an interface type holding an error is
written as `{}` by `encoding/json`: pass `err.Error()` there, or the error itself as a
map value.

## Step 4 — Pass `ctx` to services
Services in these flows take `ctx context.Context` as their first parameter. Handlers
pass `c.Request.Context()`, never `c` itself: a `*gin.Context` must not outlive the
request, and the request's log lives in `c.Request.Context()`.

List the functions from Step 1 that don't take `ctx` yet, and every place that calls
them.
Stop. The user confirms the list.

## Step 5 — Add the breadcrumbs
Add the reviewed `qlog.Add` calls, in the handler and in each service:

```go
// internal/orders/handler.go
func createOrder(c *gin.Context) {
	ctx := c.Request.Context()
	var body newOrder
	if err := c.ShouldBindJSON(&body); err != nil {
		…
	}
	qlog.Add(ctx, "user", qlog.Fields{"id": currentUserID(c)})
	order, err := orders.Create(ctx, currentUserID(c), body.Items)
	if err != nil {
		_ = c.Error(err)
		c.AbortWithStatus(http.StatusInternalServerError)
		return
	}
	c.JSON(http.StatusCreated, order)
}
```

```go
// internal/orders/service.go
func Create(ctx context.Context, userID string, items []string) (Order, error) {
	qlog.Add(ctx, "order", qlog.Fields{"item_count": len(items)})
	order, err := insert(ctx, userID, items)
	if err != nil {
		return Order{}, err
	}
	qlog.Add(ctx, "order", qlog.Fields{"id": order.ID, "total_minor": order.TotalMinor, "currency": order.Currency})
	if err := payments.Charge(ctx, order); err != nil {
		return order, err
	}
	return order, nil
}
```

```go
// internal/payments/service.go
func Charge(ctx context.Context, order orders.Order) error {
	qlog.Add(ctx, "payment", qlog.Fields{"provider": "paystack"})
	charge, err := paystack.Charge(ctx, order)
	if err != nil {
		return err
	}
	qlog.Add(ctx, "payment", qlog.Fields{"reference": charge.Reference, "status": charge.Status})
	if charge.Status == "declined" {
		qlog.Add(ctx, "payment", qlog.Fields{"reason": charge.Reason})
	}
	return nil
}
```

`qlog.Add` takes any value, so passing a small struct with JSON tags works too.

Then write an **Entities** section in `docs/logging.md`: each entity, the package
that adds it and its keys, so the next person adds to the same shape.

Existing project: when a log line in these functions only repeated what the
breadcrumbs now carry, remove it. Keep lines that record something the line doesn't
(audit, security).

## Done when
`go test` passes. For one flow, show a success line and a failure line where a later
step failed. Reading only the failure line, it is clear who it was for, which step
failed, and what the earlier steps had done. Example:

`{"flow":"create_order","user":{"id":"u107"},"order":{"item_count":2,"id":"ord_u107"},"payment":{"provider":"paystack"},"error":{"name":"*errors.errorString","message":"paystack timeout"},"status_code":500,…}`

- Every flow in the Flows section has its breadcrumbs.
- No secret, card number or raw provider payload appears on any line.
Stop. Show the diff and the lines.

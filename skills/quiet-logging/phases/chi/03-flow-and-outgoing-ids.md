# quiet · chi · Flow names and outgoing ids

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26.

## Goal
Every route's line carries a `flow`: a short, stable business name such as
`create_order`. quiet uses it to label rows in the stream. It is not an id.
When this service calls another service of ours, it sends its `request_id` so both
lines share one id. Third-party APIs never receive it.

Not in this phase: business breadcrumbs, error shape, levels, headers, redaction,
sampling, jobs.

## Step 1 — Name the flows
List every route (including those in `Route`, `Group` and `Mount`ed subrouters) and propose a flow name:

| Method | Route | Proposed flow | Notes |
|---|---|---|---|
| POST | /orders | create_order | |

Naming rules:
- `snake_case`, written as `<verb>_<noun>`: `create_order`, `list_orders`,
  `refund_payment`, `sign_in`.
- Business language, not URL language: `sign_in`, not `post_auth_login`.
- One flow per route. The same operation keeps the same name across API versions.
- Health checks, docs and static routes get no flow unless the user asks.
- If a handler already sets a flow-like name (a log message or span name), reuse it.

Existing project: flag routes where you are unsure what the operation is.
Stop. The user reviews and edits the names.

## Step 2 — Where flow is set
Ask the user to select one:

1. **Route middleware**: `router.With(qlog.Flow("create_order")).Post(…)`. The name sits
   next to the route, where it's registered.
2. **In the handler**: `qlog.SetFlow(r.Context(), "create_order")` as the handler's
   first line.

Both keep the flow on a failed decode or validation, since chi handlers decode their
own body. With option 2, a request rejected by middleware that runs before the handler
(auth, rate limits) has no flow.
Stop.

## Step 3 — Add the flows
Add to the request event file, after `Logging` (`logOf` is already there from the
request event phase):

```go
func (log *RequestLog) setFlow(name string) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["flow"] = name
}

// SetFlow names the request's flow from a handler. Does nothing outside a request.
func SetFlow(ctx context.Context, name string) {
	log := logOf(ctx)
	if log == nil {
		return
	}
	log.setFlow(name)
}

// Flow names the route's flow: router.With(qlog.Flow("create_order")).Post(…).
func Flow(name string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
			SetFlow(request.Context(), name)
			next.ServeHTTP(w, request)
		})
	}
}
```

Option 1 keeps `Flow` and `SetFlow`; option 2 needs only `SetFlow`.

Option 1, in the routes:

```go
router.With(qlog.Flow("create_order")).Post("/orders", createOrder)
router.With(qlog.Flow("list_orders")).Get("/orders", listOrders)
```

Option 2, in each handler:

```go
func createOrder(w http.ResponseWriter, r *http.Request) {
	qlog.SetFlow(r.Context(), "create_order")
	…
}
```

Its test, next to the request event test (`flow_test.go`):

```go
package qlog

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func flowRouter() chi.Router {
	router := chi.NewRouter()
	router.Use(Logging)
	router.With(Flow("create_order")).Post("/orders", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Items []string `json:"items"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			Fail(r.Context(), err)
			http.Error(w, "invalid", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusCreated)
	})
	router.Get("/orders", func(w http.ResponseWriter, r *http.Request) {
		SetFlow(r.Context(), "list_orders")
	})
	return router
}

func TestFlowIsOnEveryOutcome(t *testing.T) {
	cases := []struct{ method, body, flow string }{
		{"POST", `{"items":["a"]}`, "create_order"},
		{"POST", `{"items":`, "create_order"}, // failed decoding
		{"GET", "", "list_orders"},            // set in the handler
	}
	for _, each := range cases {
		buffer := captureLines(t)
		flowRouter().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(each.method, "/orders", strings.NewReader(each.body)))
		line := linesOf(t, buffer)[0]
		if line["flow"] != each.flow {
			t.Errorf("%s %q: flow %v, want %s", each.method, each.body, line["flow"], each.flow)
		}
	}
}

func TestSetFlowOutsideARequestDoesNothing(t *testing.T) {
	SetFlow(httptest.NewRequest(http.MethodGet, "/", nil).Context(), "x")
}
```

Write the test for the selected option: option 2 has only `SetFlow` cases.

## Step 4 — Outgoing calls
List every outgoing HTTP call (file:line): `http.Get`, `http.Client.Do`, `resty`, a
generated client, or any shared API client. For each, say whether it goes to **one of
our services** or a **third party** (payments, email, SMS…).
Stop. The user confirms the list.

For calls to our own services only, send the id in the header, from the request's
context:

```go
ctx := r.Context()
request, err := http.NewRequestWithContext(ctx, http.MethodGet, inventoryURL+"/stock", nil)
if err != nil {
	…
}
request.Header.Set(qlog.RequestIDHeader, qlog.RequestIDOf(ctx))
response, err := http.DefaultClient.Do(request)
```

- Services that make the call take `ctx context.Context` as their first parameter, as
  Go code usually does; pass `r.Context()` from the handler.
- If calls to that service already go through one shared client function, set the
  header there once, from its `ctx`. Do not wrap `http.DefaultClient` or its transport
  for every call.
- Never send the id to third parties.
- The receiving service must use the request id phase's option 2 (accept client id)
  to keep it. If it uses option 1 or 3, say so.
- What came back is recorded in the breadcrumbs phase.

## Done when
- `go test` passes, and every route in the Flows section prints its flow on success,
  on a panic and on a failed decode. Show one of each.
- One call to our own service shows the same `request_id` in both services' lines, or
  this is reported as "no calls between our services".
- No third-party call sends `X-Request-Id`.
Stop. Show the diff and the lines.

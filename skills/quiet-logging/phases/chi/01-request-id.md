# quiet · chi · Request id

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26.

## Goal
Every request gets one id, set before anything else runs. Code reads it from the
request's context with `qlog.RequestIDOf(ctx)`, and the response returns it in the
`X-Request-Id` header, so a client or a support ticket can quote it.

Not in this phase: the request line itself (the request event phase writes it),
flow names, breadcrumbs, errors, levels, headers, redaction, sampling, jobs.

## Step 1 — Look first
List (file:line): any existing request-id middleware, and anything that reads or sets
`X-Request-Id`. chi's own `middleware.RequestID` keeps its id under its own context key
(read with `middleware.GetReqID`) and never sets the response header: if it is in use,
list every `GetReqID` call, since this phase replaces it.
Stop.

## Step 2 — Choose
Ask the user to select one:

1. **Server only**: every request gets a new id. Client-sent ids are ignored.
2. **Accept client id**: use the client's `X-Request-Id` if it is valid, otherwise
   generate one. Client and server logs share one id.
3. **Keep both**: always generate the server id, and log a valid client id separately
   as `client_request_id`. Clients can't reuse another request's id.

Stop. Write only the selected option, and record it in the Layout section of
`docs/logging.md` (later phases read it).

## Step 3 — Request id middleware
Add to the constants file (options 2 and 3 only), with `regexp` imported:

```go
// RequestIDPattern blocks oversized or unsafe client ids. Options 2 and 3 only.
var RequestIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)
```

The middleware, in the logging package:

```go
package qlog

import (
	"context"
	"crypto/rand"
	"net/http"
)

type requestIDKey struct{}

// RequestIDOf returns the request's id from its context ("" outside a request).
func RequestIDOf(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

// ClientRequestID returns the client's id, if it sent a valid one. Options 2 and 3 only.
func ClientRequestID(request *http.Request) string {
	id := request.Header.Get(RequestIDHeader)
	if !RequestIDPattern.MatchString(id) {
		return ""
	}
	return id
}

// newRequestID is 26 random characters (crypto/rand.Text, Go 1.24+).
func newRequestID() string {
	return rand.Text()
}

// RequestID gives every request one id: in the request's context, and in the
// response's X-Request-Id header.
func RequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		id := newRequestID()
		w.Header().Set(RequestIDHeader, id)
		next.ServeHTTP(w, request.WithContext(context.WithValue(request.Context(), requestIDKey{}, id)))
	})
}
```

Option 2: start the handler with the client's id, and generate one only without it:

```go
		id := ClientRequestID(request)
		if id == "" {
			id = newRequestID()
		}
```

Option 1 doesn't need `ClientRequestID` or `RequestIDPattern`: leave them out.
On Go older than 1.24 there is no `rand.Text`: use the module's existing id package
(`github.com/google/uuid` is common) and ask before adding one.

The id lives in the request's `context.Context`, so handlers and the services they call
with `r.Context()` can read it (and later phases log through it). The header is set
before the handler runs, so every response carries it, including 404s and 405s.

If chi's `middleware.RequestID` was in use, replace it with this one, and each
`middleware.GetReqID(ctx)` from Step 1 with `qlog.RequestIDOf(ctx)`.

## Step 4 — Test
Next to the middleware (`request_id_test.go`). Keep the cases for the selected option
only:

```go
package qlog

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
)

func testRouter() chi.Router {
	router := chi.NewRouter()
	router.Use(RequestID)
	router.Get("/", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(RequestIDOf(r.Context()))) })
	router.Get("/declined", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusPaymentRequired) })
	return router
}

func call(path, clientID string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, path, nil)
	if clientID != "" {
		request.Header.Set(RequestIDHeader, clientID)
	}
	recorder := httptest.NewRecorder()
	testRouter().ServeHTTP(recorder, request)
	return recorder
}

func TestResponseReturnsTheIDTheHandlerSaw(t *testing.T) {
	response := call("/", "")
	if response.Header().Get(RequestIDHeader) != response.Body.String() {
		t.Fatalf("header %q, handler saw %q", response.Header().Get(RequestIDHeader), response.Body.String())
	}
}

func TestEveryResponseGetsAnID(t *testing.T) {
	for _, path := range []string{"/nope", "/declined"} {
		if call(path, "").Header().Get(RequestIDHeader) == "" {
			t.Errorf("%s: no %s", path, RequestIDHeader)
		}
	}
}

// Options 1 and 3: a client id is never used as the request id.
func TestIgnoresTheClientID(t *testing.T) {
	if call("/", "web-abc123").Body.String() == "web-abc123" {
		t.Fatal("used the client's id")
	}
}

// Option 2: a valid client id is kept, an invalid one is replaced.
func TestKeepsAValidClientID(t *testing.T) {
	if call("/", "web-abc123").Body.String() != "web-abc123" {
		t.Fatal("dropped a valid client id")
	}
	if call("/", "bad id").Body.String() == "bad id" {
		t.Fatal("kept an invalid client id")
	}
}

// Options 2 and 3: only valid client ids are read.
func TestClientRequestID(t *testing.T) {
	valid := httptest.NewRequest(http.MethodGet, "/", nil)
	valid.Header.Set(RequestIDHeader, "web-abc123")
	invalid := httptest.NewRequest(http.MethodGet, "/", nil)
	invalid.Header.Set(RequestIDHeader, "bad id")
	if ClientRequestID(valid) != "web-abc123" || ClientRequestID(invalid) != "" {
		t.Fatal("ClientRequestID kept an invalid id or dropped a valid one")
	}
}
```

## Step 5 — Use it
`router.Use(qlog.RequestID)` once where the router is built, before other middleware
and routes, so it runs for every request, including unknown routes. Until the request
event phase, nothing else changes: the request event middleware will bring this one
with it.

## Done when
- `go test` passes for the logging package.
- A request to any route, including an unknown one and one that answers an error,
  returns `X-Request-Id`.
Stop. Show the diff and the test output.

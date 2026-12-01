# quiet · chi · Request event

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26.

## Goal
Every request produces exactly one line, including errors, panics, redirects, unknown
routes and wrong methods. The line says what came in (method, path, query), the route
and its params, and how it ended (the status the client got, duration). The middleware
writes it once, after the handler. Writing it must never change the response or crash
the process.

chi gives two things: `chi.RouteContext(ctx).RoutePattern()` is the matched route,
including mounted subrouters (empty when no route matched), and its
`middleware.NewWrapResponseWriter` records the status the handler wrote. A handler's
error doesn't reach middleware in `net/http`, so the handler hands it over with
`qlog.Fail(ctx, err)` before writing its error response. Panics are recovered here and
answered with 500, in place of chi's `middleware.Recoverer`.

Not in this phase: flow names and outgoing ids, business breadcrumbs, error shape,
levels, headers, redaction, sampling, jobs. Log everything at `info`.

## Step 1 — Look first
List (file:line): chi's `middleware.Logger` and `middleware.Recoverer`, other
access-log or recovery middleware, per-handler "request started/finished" logs, and the
handlers' error branches (where they write a 4xx or 5xx after an error).
Stop.

## Step 2 — Request event
Two files, plus a test.

**Request context.** What came in, read the moment the request arrives, and the route
chi matched (read after the handler, since chi fills it while routing):

```go
package qlog

import (
	"net/http"
	"net/url"

	"github.com/go-chi/chi/v5"
)

type Fields = map[string]any

// Client is what came in, read the moment the request arrives.
type Client struct {
	Method string
	Path   string
	Query  Fields
}

// queryOf keeps one value as a string and repeated values as a list; nil when empty.
func queryOf(values url.Values) Fields {
	if len(values) == 0 {
		return nil
	}
	query := Fields{}
	for key, list := range values {
		if len(list) == 1 {
			query[key] = list[0]
			continue
		}
		query[key] = list
	}
	return query
}

func readRequest(request *http.Request) Client {
	return Client{Method: request.Method, Path: request.URL.Path, Query: queryOf(request.URL.Query())}
}

// matchedRoute is the route chi matched and its params; empty when no route matched.
// chi fills the route context while routing, so this is read after the handler.
func matchedRoute(request *http.Request) Fields {
	routing := chi.RouteContext(request.Context())
	if routing == nil {
		return Fields{}
	}
	route := routing.RoutePattern()
	if route == "" {
		return Fields{}
	}
	matched := Fields{"route": route}
	if len(routing.URLParams.Keys) == 0 {
		return matched
	}
	params := Fields{}
	for index, key := range routing.URLParams.Keys {
		params[key] = routing.URLParams.Values[index]
	}
	matched["params"] = params
	return matched
}
```

Request id option 3 only (see the Layout): add `ClientRequestID string` to `Client`,
set it in `readRequest` with `ClientRequestID(request)`, and in `write` add
`client_request_id` to the line when it isn't empty, next to `request_id`.

**Request event middleware.** It builds one `RequestLog` per request, keeps it in the
request's context (later phases read it there), and writes the line once, after the
handler. The line's own keys are set last, so nothing added later can replace them. A
`RequestLog` has a mutex: handlers can start goroutines that use it.

```go
package qlog

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/go-chi/chi/v5/middleware"
)

type logKey struct{}

// RequestLog collects one request's line. Safe to use from several goroutines.
type RequestLog struct {
	mu      sync.Mutex
	id      string
	client  Client
	start   time.Time
	fields  Fields
	written bool
}

func newRequestLog(id string, client Client) *RequestLog {
	return &RequestLog{id: id, client: client, start: time.Now(), fields: Fields{}}
}

// errorSummary is a basic error for the line. The error shape phase replaces it.
func errorSummary(failure any) Fields {
	err, isError := failure.(error)
	if !isError {
		return Fields{"message": fmt.Sprint(failure)}
	}
	return Fields{"name": fmt.Sprintf("%T", err), "message": err.Error()}
}

func (log *RequestLog) fail(failure any) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["error"] = errorSummary(failure)
}

// write prints the line, once. The line's own keys are set last, so nothing added
// earlier can replace them. Middleware only.
func (log *RequestLog) write(ctx context.Context, status int, matched Fields) {
	log.mu.Lock()
	defer log.mu.Unlock()
	if log.written {
		return
	}
	log.written = true
	defer func() {
		_ = recover() // a logging failure must never affect the response or the process
	}()
	request := Fields{}
	for key, value := range matched {
		request[key] = value
	}
	if log.client.Query != nil {
		request["query"] = log.client.Query
	}
	line := Fields{}
	for key, value := range log.fields {
		line[key] = value
	}
	line["request_id"] = log.id
	line["method"] = log.client.Method
	line["path"] = log.client.Path
	line["request"] = request
	line["status_code"] = status
	line["duration_ms"] = time.Since(log.start).Milliseconds()
	emit(ctx, slog.LevelInfo, line)
}

// emit writes one line, its keys in a stable order.
func emit(ctx context.Context, level slog.Level, line Fields) {
	keys := make([]string, 0, len(line))
	for key := range line {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	attrs := make([]slog.Attr, 0, len(keys))
	for _, key := range keys {
		attrs = append(attrs, slog.Any(key, line[key]))
	}
	Logger.LogAttrs(ctx, level, "", attrs...)
}

// logOf returns the request's log, or nil outside a request.
func logOf(ctx context.Context) *RequestLog {
	log, _ := ctx.Value(logKey{}).(*RequestLog)
	return log
}

// Fail records the error the request failed with, so its line shows it. Call it in the
// handler's error branch, before writing the error response. Does nothing outside a request.
func Fail(ctx context.Context, err error) {
	log := logOf(ctx)
	if log == nil || err == nil {
		return
	}
	log.fail(err)
}

// statusOf is the status the client got: a handler that wrote nothing got 200.
func statusOf(writer middleware.WrapResponseWriter) int {
	if writer.Status() == 0 {
		return http.StatusOK
	}
	return writer.Status()
}

// RequestEvent writes one line per request once the handler is done, whatever
// happened. It also answers panics with a 500, in place of middleware.Recoverer.
func RequestEvent(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		log := newRequestLog(RequestIDOf(request.Context()), readRequest(request))
		request = request.WithContext(context.WithValue(request.Context(), logKey{}, log))
		writer := middleware.NewWrapResponseWriter(w, request.ProtoMajor)
		defer func() {
			recovered := recover()
			if recovered == nil {
				return
			}
			log.fail(recovered)
			if writer.Status() == 0 {
				writer.WriteHeader(http.StatusInternalServerError)
			}
			log.write(request.Context(), statusOf(writer), matchedRoute(request))
			if recovered == http.ErrAbortHandler {
				panic(recovered) // the server's own signal to drop the connection quietly
			}
		}()
		next.ServeHTTP(writer, request)
		log.write(request.Context(), statusOf(writer), matchedRoute(request))
	})
}

// Logging is the request id and the request event, in that order: router.Use(qlog.Logging).
func Logging(next http.Handler) http.Handler {
	return RequestID(RequestEvent(next))
}
```

`emit` sorts the keys so every line reads the same way. If the chosen logger isn't
slog, change only `emit`. Do not read bodies in this phase.

Its test, next to it (`request_event_test.go`). `captureLines` sends the logger to a
buffer for one test; later phases reuse it:

```go
package qlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

// captureLines sends the logger's output to a buffer for one test.
func captureLines(t *testing.T) *bytes.Buffer {
	var buffer bytes.Buffer
	previous := Logger
	Logger = newLogger(&buffer)
	t.Cleanup(func() { Logger = previous })
	return &buffer
}

func linesOf(t *testing.T, buffer *bytes.Buffer) []map[string]any {
	var lines []map[string]any
	for _, text := range strings.Split(strings.TrimSpace(buffer.String()), "\n") {
		if text == "" {
			continue
		}
		var line map[string]any
		if err := json.Unmarshal([]byte(text), &line); err != nil {
			t.Fatalf("not JSON: %s", text)
		}
		lines = append(lines, line)
	}
	return lines
}

func eventRouter() chi.Router {
	router := chi.NewRouter()
	router.Use(Logging)
	router.Get("/orders/{id}", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("ok")) })
	router.Route("/admin", func(admin chi.Router) {
		admin.Get("/users/{userID}", func(w http.ResponseWriter, r *http.Request) {})
	})
	router.Get("/boom", func(w http.ResponseWriter, r *http.Request) { panic("boom") })
	router.Get("/failed", func(w http.ResponseWriter, r *http.Request) {
		Fail(r.Context(), errors.New("db down"))
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
	})
	router.Get("/go", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/orders/1", http.StatusFound) })
	return router
}

// oneLine sends a request and returns its only line and the response.
func oneLine(t *testing.T, method, path string) (map[string]any, *httptest.ResponseRecorder) {
	t.Helper()
	buffer := captureLines(t)
	recorder := httptest.NewRecorder()
	eventRouter().ServeHTTP(recorder, httptest.NewRequest(method, path, nil))
	lines := linesOf(t, buffer)
	if len(lines) != 1 {
		t.Fatalf("%s: %d lines, want 1", path, len(lines))
	}
	return lines[0], recorder
}

func TestOneLineWithRouteParamsAndQuery(t *testing.T) {
	line, response := oneLine(t, http.MethodGet, "/orders/42?page=2")
	request := line["request"].(map[string]any)
	if line["request_id"] != response.Header().Get(RequestIDHeader) || line["path"] != "/orders/42" || line["status_code"] != float64(200) {
		t.Fatalf("line: %v", line)
	}
	if request["route"] != "/orders/{id}" || request["params"].(map[string]any)["id"] != "42" || request["query"].(map[string]any)["page"] != "2" {
		t.Fatalf("request: %v", request)
	}
}

func TestASubrouterGivesTheFullRoute(t *testing.T) {
	line, _ := oneLine(t, http.MethodGet, "/admin/users/u1")
	request := line["request"].(map[string]any)
	if request["route"] != "/admin/users/{userID}" || line["status_code"] != float64(200) {
		t.Fatalf("line: %v", line)
	}
}

func TestAPanicIsAnsweredAndLogged(t *testing.T) {
	line, response := oneLine(t, http.MethodGet, "/boom")
	if response.Code != 500 || line["status_code"] != float64(500) || line["error"].(map[string]any)["message"] != "boom" {
		t.Fatalf("status %d, line %v", response.Code, line)
	}
}

func TestAnErrorPassedToFailIsLogged(t *testing.T) {
	line, _ := oneLine(t, http.MethodGet, "/failed")
	if line["status_code"] != float64(503) || line["error"].(map[string]any)["message"] != "db down" {
		t.Fatalf("line: %v", line)
	}
}

func TestARedirectKeepsItsStatus(t *testing.T) {
	line, _ := oneLine(t, http.MethodGet, "/go")
	if line["status_code"] != float64(302) {
		t.Fatalf("line: %v", line)
	}
}

func TestAnUnknownRouteOrMethodHasNoRoute(t *testing.T) {
	line, _ := oneLine(t, http.MethodGet, "/nope?q=1")
	request := line["request"].(map[string]any)
	if line["status_code"] != float64(404) || request["route"] != nil || request["query"].(map[string]any)["q"] != "1" {
		t.Fatalf("line: %v", line)
	}
	line, _ = oneLine(t, http.MethodDelete, "/orders/42")
	if line["status_code"] != float64(405) {
		t.Fatalf("line: %v", line)
	}
	t.Logf("405 route: %v", line["request"])
}
```

## Step 3 — Register it
Where the router is built, replace `router.Use(qlog.RequestID)` with
`router.Use(qlog.Logging)`, first, before other middleware and routes, so it runs for
every request, including unknown routes, wrong methods and mounted subrouters.

Remove chi's `middleware.Logger` and `middleware.Recoverer`:
- `middleware.Logger` is an access log: it repeats this line and prints the full URL,
  query secrets included.
- `middleware.Recoverer` placed after `Logging` answers panics before this middleware
  sees them, so the line loses the error, and it prints the stack to stderr.

If the project has its own recovery middleware that does more than answer 500 (such as
reporting to an error tracker), keep it after `Logging` and say so: it then needs to
call `qlog.Fail(ctx, err)` before answering.

## Step 4 — Hand failures to the line
In each error branch from Step 1, call `qlog.Fail(r.Context(), err)` before writing the
error response, and keep the response as it is:

```go
order, err := orders.Create(r.Context(), body)
if err != nil {
	qlog.Fail(r.Context(), err)
	http.Error(w, "could not create the order", http.StatusInternalServerError)
	return
}
```

If the app answers errors through one helper (`respondError(w, r, err)`), call it once
there instead.

Existing project: remove the access-log middleware and "request started/finished" lines
from Step 1 that only repeat what this line now has (method, path, status, duration).
Leave lines that carry anything else: the breadcrumbs phase moves that into the line.

## Done when
- `go test` passes for the logging package.
- A 200, a redirect, a panic, a failure passed to `qlog.Fail`, an unknown route and a
  wrong method each print exactly one line with `request_id` and the status the client
  got (302 for the redirect, 500 for the panic, 405 for the wrong method), and the
  response's `X-Request-Id` matches it.
- `path` has no query string; the query is under `request.query`, and route params
  under `request.params`. A route in a subrouter shows its full pattern.
- A panic prints nothing to stderr.
- Note any streaming routes (server-sent events): `duration_ms` covers the whole stream.
Stop. Show the diff and the lines.

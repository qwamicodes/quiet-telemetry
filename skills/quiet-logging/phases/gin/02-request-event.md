# quiet · Gin · Request event

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26.

## Goal
Every request produces exactly one line, including errors, panics, redirects and
unknown routes. The line says what came in (method, path, query), the route and its
params, and how it ended (the status the client got, duration). The middleware writes
it once, after the handlers. Writing it must never change the response or crash the
process.

Gin gives three things for free: `c.FullPath()` is the matched route (empty when no
route matched), `c.Writer.Status()` is the status the client got (404s, redirects and
aborted requests included), and `c.Errors` holds what handlers passed to `c.Error`.
Panics are the exception: this middleware recovers them and answers 500 itself, in
place of `gin.Recovery()`.

Not in this phase: flow names and outgoing ids, business breadcrumbs, error shape,
levels, headers, redaction, sampling, jobs. Log everything at `info`.

## Step 1 — Look first
List (file:line): `gin.Default()` (it adds `gin.Logger()` and `gin.Recovery()`),
access-log middleware, custom recovery middleware, and per-handler "request
started/finished" logs.
Stop.

## Step 2 — Request event
Two files, plus a test.

**Request context.** What came in, read the moment the request arrives, and the route
Gin matched:

```go
package qlog

import (
	"net/http"
	"net/url"

	"github.com/gin-gonic/gin"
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

// matchedRoute is the route Gin matched and its params; empty when no route matched.
func matchedRoute(c *gin.Context) Fields {
	route := c.FullPath()
	if route == "" {
		return Fields{}
	}
	matched := Fields{"route": route}
	if len(c.Params) == 0 {
		return matched
	}
	params := Fields{}
	for _, param := range c.Params {
		params[param.Key] = param.Value
	}
	matched["params"] = params
	return matched
}
```

Request id option 3 only (see the Layout): add `ClientRequestID string` to `Client`,
set it in `readRequest` with `ClientRequestID(request)`, and in `write` add
`client_request_id` to the line when it isn't empty, next to `request_id`.

**Request event middleware.** It builds one `RequestLog` per request, keeps it in the
request's context (later phases read it there), and writes the line once, after
`c.Next()`. The line's own keys are set last, so nothing added later can replace them.
A `RequestLog` has a mutex: handlers can start goroutines that use it.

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

	"github.com/gin-gonic/gin"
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

// fail records the error the request failed with. Middleware only.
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

// RequestEvent writes one line per request once the handlers are done, whatever
// happened. It also answers panics with a 500, in place of gin.Recovery().
func RequestEvent() gin.HandlerFunc {
	return func(c *gin.Context) {
		log := newRequestLog(RequestIDOf(c.Request.Context()), readRequest(c.Request))
		c.Request = c.Request.WithContext(context.WithValue(c.Request.Context(), logKey{}, log))
		defer func() {
			recovered := recover()
			if recovered == nil {
				return
			}
			log.fail(recovered)
			if !c.Writer.Written() {
				c.AbortWithStatus(http.StatusInternalServerError)
			}
			log.write(c.Request.Context(), c.Writer.Status(), matchedRoute(c))
			if recovered == http.ErrAbortHandler {
				panic(recovered) // the server's own signal to drop the connection quietly
			}
		}()
		c.Next()
		if len(c.Errors) > 0 {
			log.fail(c.Errors.Last().Err)
		}
		log.write(c.Request.Context(), c.Writer.Status(), matchedRoute(c))
	}
}

// Logging is the request id and the request event, in that order.
func Logging() []gin.HandlerFunc {
	return []gin.HandlerFunc{RequestID(), RequestEvent()}
}
```

`emit` sorts the keys so every line reads the same way. If the chosen logger isn't
slog, change only `emit`. Do not read bodies or wrap the response writer in this phase.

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

	"github.com/gin-gonic/gin"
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

func eventRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(Logging()...)
	router.GET("/orders/:id", func(c *gin.Context) { c.String(200, "ok") })
	router.GET("/boom", func(c *gin.Context) { panic("boom") })
	router.GET("/failed", func(c *gin.Context) {
		_ = c.Error(errors.New("db down"))
		c.AbortWithStatus(503)
	})
	router.GET("/go", func(c *gin.Context) { c.Redirect(302, "/orders/1") })
	return router
}

// oneLine sends a request and returns its only line and the response.
func oneLine(t *testing.T, path string) (map[string]any, *httptest.ResponseRecorder) {
	t.Helper()
	buffer := captureLines(t)
	recorder := httptest.NewRecorder()
	eventRouter().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	lines := linesOf(t, buffer)
	if len(lines) != 1 {
		t.Fatalf("%s: %d lines, want 1", path, len(lines))
	}
	return lines[0], recorder
}

func TestOneLineWithRouteParamsAndQuery(t *testing.T) {
	line, response := oneLine(t, "/orders/42?page=2")
	request := line["request"].(map[string]any)
	if line["request_id"] != response.Header().Get(RequestIDHeader) || line["path"] != "/orders/42" || line["status_code"] != float64(200) {
		t.Fatalf("line: %v", line)
	}
	if request["route"] != "/orders/:id" || request["params"].(map[string]any)["id"] != "42" || request["query"].(map[string]any)["page"] != "2" {
		t.Fatalf("request: %v", request)
	}
}

func TestAPanicIsAnsweredAndLogged(t *testing.T) {
	line, response := oneLine(t, "/boom")
	if response.Code != 500 || line["status_code"] != float64(500) || line["error"].(map[string]any)["message"] != "boom" {
		t.Fatalf("status %d, line %v", response.Code, line)
	}
}

func TestAnErrorAddedWithCErrorIsLogged(t *testing.T) {
	line, _ := oneLine(t, "/failed")
	if line["status_code"] != float64(503) || line["error"].(map[string]any)["message"] != "db down" {
		t.Fatalf("line: %v", line)
	}
}

func TestARedirectKeepsItsStatus(t *testing.T) {
	line, _ := oneLine(t, "/go")
	if line["status_code"] != float64(302) {
		t.Fatalf("line: %v", line)
	}
}

func TestAnUnknownRouteHasNoRoute(t *testing.T) {
	line, _ := oneLine(t, "/nope?q=1")
	request := line["request"].(map[string]any)
	if line["status_code"] != float64(404) || request["route"] != nil || request["query"].(map[string]any)["q"] != "1" {
		t.Fatalf("line: %v", line)
	}
}
```

## Step 3 — Register it
Where the router is built, replace `router.Use(qlog.RequestID())` with
`router.Use(qlog.Logging()...)`, before other middleware and routes, so it runs for
every request, including unknown routes and `NoRoute` handlers.

Build the router with `gin.New()`, or remove `gin.Logger()` and `gin.Recovery()`:
- `gin.Logger()` is an access log: it repeats this line and prints the full URL, query
  secrets included.
- `gin.Recovery()` placed after `Logging()` answers panics before this middleware sees
  them, so the line loses the error, and it prints the stack and the request's headers
  to stderr.

If the project has its own recovery middleware that does more than answer 500 (such as
reporting to an error tracker), keep it after `Logging()` and say so: the line then
needs that middleware to call `c.Error(err)` before answering.

Existing project: remove the access-log middleware and "request started/finished" lines
from Step 1 that only repeat what this line now has (method, path, status, duration).
Leave lines that carry anything else: the breadcrumbs phase moves that into the line.

## Done when
- `go test` passes for the logging package.
- A 200, a redirect, a panic, a request aborted with `c.Error`, and an unknown route
  each print exactly one line with `request_id` and the status the client got (302 for
  the redirect, 500 for the panic), and the response's `X-Request-Id` matches it.
- `path` has no query string; the query is under `request.query`, and route params
  under `request.params`.
- A panic prints nothing to stderr.
- Note any streaming routes (`c.Stream`, server-sent events): `duration_ms` covers the
  whole stream.
Stop. Show the diff and the lines.

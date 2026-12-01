# quiet · chi · Error shape

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26 and
go-playground/validator v10.

## Goal
A failing line's `error` says what broke and why, in quiet's error fields: the error's
real type, a readable message, its code, its details and its cause. A rejected input
lists what was wrong without repeating what was sent. An error the app handled and
carried on from is recorded too.

**The app keeps its own errors.** Most apps already have error types and an API error
response (`{"error": {"code": …, "message": …}}` or similar). Nothing in them changes for
quiet: this phase maps the app's errors onto quiet's fields, and the client keeps
getting the app's own responses.

Three chi and Go facts shape this phase:
- **The line reads what `qlog.Fail` hands it.** chi has no binding or validation of its
  own, so the handler's error branch passes the error with `qlog.Fail(ctx, err)` (the
  request event phase added it). Validation issues are read when the app validates with
  go-playground/validator, the usual choice with chi.
- **Go errors have no stack.** Only a panic has one, so the stack choice below is about
  panics.
- **Error types are named `package.Type`** on the line: `apperr.AppError`,
  `validator.ValidationErrors`, `runtime.plainError`.

Not in this phase: levels (everything stays at `info`), headers, redaction, sampling,
jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- the app's error types: what each carries (its code, status, details, under whatever
  names it uses) and which HTTP status each one returns today;
- where the app builds its API error response (a helper such as `respondError`, or each
  handler);
- where request bodies are decoded and validated (`json.NewDecoder`, `validate.Struct`,
  chi's `render.Bind`), and what each failure branch does;
- `if err != nil` branches that log the error and carry on (`log.Printf`, `slog.Error`)
  instead of returning it.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Errors in this app**
1. **Map the app's own errors.** Its error types and API responses stay exactly as they
   are; `fromAppError` (Step 4) reads its code and details.
2. **Add the domain error family** (Step 7), for an app with no error types yet. Each
   kind has a code and the status it answers with. This changes what the API returns,
   so confirm the list with the user.

**Stack traces on panics**: the list of files, lines and functions that led to the
panic. It points at the exact line in the code, but it is long (often 2–4 KB), it
repeats in every panicking line, and it shows internal file paths.
1. Never: the panic's type and message are enough to understand it.
2. Outside production only: full detail while developing, compact lines in production.
3. Always.

**Issue paths** in rejected inputs (go-playground/validator only):
1. **JSON names** (`/email`): `validate.RegisterTagNameFunc(qlog.JSONName)` where the
   app builds its validator. The validator's own error messages then use JSON names too.
2. **Go field names** (`/Email`): nothing changes in the app.

Stop.

## Step 3 — Constants
Add the stack choice to the constants file:

```go
// LogStack puts a panic's stack on its line. Never: false; always: true.
var LogStack = Env != "production"
```

## Step 4 — Error shape
Add an errors file to the logging package:

```go
package qlog

import (
	"errors"
	"fmt"
	"reflect"
	"strings"

	"github.com/go-playground/validator/v10"
)

// codedError is how the line reads an app error's code and details. The app's error
// type has these two methods; the logging package never imports it.
type codedError interface {
	ErrorCode() string
	ErrorDetails() map[string]any
}

// typeName is an error's type as package.Type, without the pointer: "apperr.AppError".
func typeName(value any) string {
	kind := reflect.TypeOf(value)
	for kind.Kind() == reflect.Pointer {
		kind = kind.Elem()
	}
	return kind.String()
}

// fromAppError copies the app error's code and details onto the line. Edit this to read
// the app's own error type; never change the app's errors or responses for quiet.
func fromAppError(err error, fields Fields) {
	var coded codedError
	if !errors.As(err, &coded) {
		return
	}
	fields["code"] = coded.ErrorCode()
	details := coded.ErrorDetails()
	if len(details) > 0 {
		fields["details"] = clean(details)
	}
}

// issuePath is a field's path below the validated struct: /items/0. Register JSONName
// on the app's validator so it uses JSON names.
func issuePath(failure validator.FieldError) string {
	parts := strings.Split(failure.Namespace(), ".")
	return "/" + strings.Join(parts[1:], "/")
}

// issuesOf lists a binding error's issues: each field's path and the rule it broke,
// never the value that was sent.
func issuesOf(err error) []Fields {
	var failures validator.ValidationErrors
	if !errors.As(err, &failures) {
		return nil
	}
	issues := make([]Fields, 0, len(failures))
	for _, failure := range failures {
		message := "failed " + failure.Tag()
		if failure.Param() != "" {
			message += "=" + failure.Param()
		}
		issues = append(issues, Fields{"path": issuePath(failure), "message": message})
	}
	return issues
}

// errorFields is any error as a readable, structured error for the line.
func errorFields(err error) Fields {
	fields := Fields{"name": typeName(err), "message": err.Error()}
	fromAppError(err, fields)
	issues := issuesOf(err)
	if issues != nil {
		fields["message"] = "invalid input"
		fields["details"] = Fields{"issues": issues}
	}
	cause := errors.Unwrap(err)
	if cause != nil {
		fields["cause"] = Fields{"name": typeName(cause), "message": cause.Error()}
	}
	return fields
}

// panicFields is a recovered panic for the line, with its stack when LogStack is on.
func panicFields(recovered any, stack []byte) Fields {
	fields := Fields{"name": "panic", "message": fmt.Sprint(recovered)}
	err, isError := recovered.(error)
	if isError {
		fields = errorFields(err)
	}
	if LogStack {
		fields["stack"] = string(stack)
	}
	return fields
}

// JSONName is a struct field's name in its json tag, or its Go name without one. Give it
// to the app's validator, validate.RegisterTagNameFunc(qlog.JSONName), so issue paths
// read /email instead of /Email. The validator's own messages then use JSON names too.
func JSONName(field reflect.StructField) string {
	name := strings.SplitN(field.Tag.Get("json"), ",", 2)[0]
	if name == "-" {
		return ""
	}
	if name == "" {
		return field.Name
	}
	return name
}
```

Why each part is there:
- **`fromAppError`** is the only place that knows the app's error shape. By default it
  reads any error with `ErrorCode()` and `ErrorDetails()` methods (the domain family in
  Step 7 has them). For option 1, change it to read the app's own type with
  `errors.As`, such as `var api *httperr.APIError` and its `Code` and `Meta` fields.
- **`errors.As`** finds the app error even when it was wrapped with `%w`.
- **`issuesOf`** reads go-playground/validator errors: every field's path and the rule
  it broke, never the value that was sent. A JSON syntax or type error from
  `json.Decoder` keeps its own message, which names the field and type, not the value.
  If the app doesn't use go-playground/validator, leave out `issuesOf`, `issuePath`,
  `JSONName` and the validator import.
- **`cause`** is the error the outer one wraps (`fmt.Errorf("…: %w", err)`).

Issue paths option 1: where the app builds its validator, call
`validate.RegisterTagNameFunc(qlog.JSONName)` once.

Write an **Errors** section in `docs/logging.md`: the app's error types and how each
field maps (for example `APIError.Code → error.code`, `APIError.Meta → error.details`).

## Step 5 — Use it in the request event
In the request event file:
- delete `errorSummary`, and remove `fmt` from the imports if nothing else uses it;
- `fail` takes an `error` and records `errorFields(err)`;
- add `failPanic` and `capture` next to it;
- the panic branch records `log.failPanic(recovered, debug.Stack())` (import
  `runtime/debug`);
- add `Capture` at the end of the file.

```go
// fail records the error the request failed with.
func (log *RequestLog) fail(err error) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["error"] = errorFields(err)
}

// failPanic records a recovered panic. Middleware only.
func (log *RequestLog) failPanic(recovered any, stack []byte) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["error"] = panicFields(recovered, stack)
}

// capture records an error the request handled and carried on from.
func (log *RequestLog) capture(err error) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["error"] = errorFields(err)
}
```

```go
			log.failPanic(recovered, debug.Stack())
```

```go
// capturer is any log that records handled errors: a request's log, and later a job's.
type capturer interface {
	capture(err error)
}

// Capture records an error the request (or job) in ctx handled and carried on from, so
// its line still shows what failed. Does nothing outside a request or for a nil error.
func Capture(ctx context.Context, err error) {
	log, found := ctx.Value(logKey{}).(capturer)
	if !found || err == nil {
		return
	}
	log.capture(err)
}
```

`Fail` stays as it is. Nothing else in the file changes. Its test (`errors_test.go`):

```go
package qlog

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-playground/validator/v10"
)

// appError stands in for the app's own error type: it has a code and details.
type appError struct{ code string }

func (err appError) Error() string                { return "payment declined" }
func (err appError) ErrorCode() string            { return err.code }
func (err appError) ErrorDetails() map[string]any { return map[string]any{"provider": "paystack"} }

type signUp struct {
	Email    string `json:"email" validate:"required,email"`
	Password string `json:"password" validate:"required,min=8"`
}

var validate = validator.New()

func errorRouter() chi.Router {
	validate.RegisterTagNameFunc(JSONName)
	router := chi.NewRouter()
	router.Use(Logging)
	router.Post("/sign-up", func(w http.ResponseWriter, r *http.Request) {
		var body signUp
		_ = json.NewDecoder(r.Body).Decode(&body)
		if err := validate.Struct(body); err != nil {
			Fail(r.Context(), err)
			http.Error(w, "invalid input", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusCreated)
	})
	router.Get("/pay", func(w http.ResponseWriter, r *http.Request) {
		Fail(r.Context(), fmt.Errorf("charge order: %w", appError{code: "PAYMENT_FAILED"}))
		w.WriteHeader(http.StatusPaymentRequired)
	})
	router.Get("/cache", func(w http.ResponseWriter, r *http.Request) {
		Capture(r.Context(), errors.New("cache down"))
	})
	router.Get("/boom", func(w http.ResponseWriter, r *http.Request) {
		var orders map[string]int
		orders["x"] = 1 // a runtime panic
	})
	return router
}

func errorOf(t *testing.T, method, path, body string) map[string]any {
	t.Helper()
	buffer := captureLines(t)
	errorRouter().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, path, strings.NewReader(body)))
	line := linesOf(t, buffer)[0]
	failure, found := line["error"].(map[string]any)
	if !found {
		t.Fatalf("%s: no error on %v", path, line)
	}
	return failure
}

func TestARejectedInputListsIssuesWithoutValues(t *testing.T) {
	failure := errorOf(t, "POST", "/sign-up", `{"email":"nope","password":"hunter2"}`)
	text := fmt.Sprint(failure)
	if failure["message"] != "invalid input" || strings.Contains(text, "hunter2") || strings.Contains(text, "nope") {
		t.Fatalf("got %v", failure)
	}
	issues := failure["details"].(map[string]any)["issues"].([]any)
	if len(issues) != 2 || issues[0].(map[string]any)["path"] != "/email" {
		t.Fatalf("issues: %v", issues)
	}
}

func TestAnAppErrorKeepsItsCodeDetailsAndCause(t *testing.T) {
	failure := errorOf(t, "GET", "/pay", "")
	if failure["code"] != "PAYMENT_FAILED" || failure["details"].(map[string]any)["provider"] != "paystack" {
		t.Fatalf("got %v", failure)
	}
	if failure["cause"].(map[string]any)["message"] != "payment declined" {
		t.Fatalf("cause: %v", failure["cause"])
	}
}

func TestAHandledErrorIsOnASuccessfulLine(t *testing.T) {
	failure := errorOf(t, "GET", "/cache", "")
	if failure["message"] != "cache down" {
		t.Fatalf("got %v", failure)
	}
}

func TestAPanicHasItsTypeAndStack(t *testing.T) {
	failure := errorOf(t, "GET", "/boom", "")
	if !strings.Contains(failure["message"].(string), "nil map") || failure["stack"] == nil {
		t.Fatalf("got %v", failure)
	}
}
```

## Step 6 — Decoding and validation
In every failure branch from Step 1 (a body that doesn't decode, a struct that doesn't
validate), pass the error with `qlog.Fail` before answering, and keep the app's own
response:

```go
var body signUp
if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
	qlog.Fail(r.Context(), err)
	http.Error(w, "invalid JSON", http.StatusBadRequest)
	return
}
if err := validate.Struct(body); err != nil {
	qlog.Fail(r.Context(), err)
	http.Error(w, "invalid input", http.StatusBadRequest)
	return
}
```

## Step 7 — Use it in app code
**Option 1 (map the app's own errors):** edit `fromAppError` to read the app's type.
Don't rename, reshape or re-status the app's errors. Where a handler answers an app
error, call `qlog.Fail(r.Context(), err)` before the response so the line has it (or do
it once in the app's error helper).

**Option 2 (domain error family):** add an app errors package (for example
`internal/apperr`) with the confirmed kinds. Each answers with its status and carries
a code and details for the line; `Write` records the error and answers in one call:

```go
package apperr

import (
	"encoding/json"
	"errors"
	"net/http"

	"quietchi/internal/qlog"
)

// AppError is this app's error: a stable code, the HTTP status to answer with, and
// details for the line.
type AppError struct {
	Code    string
	Status  int
	Message string
	Details map[string]any
	Cause   error
}

func (err *AppError) Error() string                { return err.Message }
func (err *AppError) Unwrap() error                { return err.Cause }
func (err *AppError) ErrorCode() string            { return err.Code }
func (err *AppError) ErrorDetails() map[string]any { return err.Details }

// WithCause keeps the original error, so its reason stays on the line.
func (err *AppError) WithCause(cause error) *AppError {
	err.Cause = cause
	return err
}

func newError(code string, status int, message string, details map[string]any) *AppError {
	return &AppError{Code: code, Status: status, Message: message, Details: details}
}

// BadRequest: the request itself is malformed or missing something.
func BadRequest(message string, details map[string]any) *AppError {
	return newError("BAD_REQUEST", http.StatusBadRequest, message, details)
}

// Unauthorized: no valid credentials.
func Unauthorized(message string, details map[string]any) *AppError {
	return newError("UNAUTHORIZED", http.StatusUnauthorized, message, details)
}

// Payment: a payment was declined or failed.
func Payment(message string, details map[string]any) *AppError {
	return newError("PAYMENT_FAILED", http.StatusPaymentRequired, message, details)
}

// Forbidden: signed in, but not allowed to do this.
func Forbidden(message string, details map[string]any) *AppError {
	return newError("FORBIDDEN", http.StatusForbidden, message, details)
}

// NotFound: the thing asked for doesn't exist.
func NotFound(message string, details map[string]any) *AppError {
	return newError("NOT_FOUND", http.StatusNotFound, message, details)
}

// Conflict: it clashes with the current state (already exists, already paid, stale version).
func Conflict(message string, details map[string]any) *AppError {
	return newError("CONFLICT", http.StatusConflict, message, details)
}

// BusinessRule: valid input, but a business rule says no (limit reached, not eligible).
func BusinessRule(message string, details map[string]any) *AppError {
	return newError("RULE_VIOLATED", http.StatusUnprocessableEntity, message, details)
}

// RateLimit: too many requests from this client.
func RateLimit(message string, details map[string]any) *AppError {
	return newError("RATE_LIMITED", http.StatusTooManyRequests, message, details)
}

// Dependency: a service we depend on (payments, SMS, email, another of ours) failed.
func Dependency(message string, details map[string]any) *AppError {
	return newError("DEPENDENCY_FAILED", http.StatusBadGateway, message, details)
}

// Unavailable: we are temporarily unable to serve this (maintenance, overloaded).
func Unavailable(message string, details map[string]any) *AppError {
	return newError("UNAVAILABLE", http.StatusServiceUnavailable, message, details)
}

// Write records err on the request's line (through qlog.Fail) and answers with its
// status and code: the AppError's own, or 500 for anything else.
func Write(w http.ResponseWriter, r *http.Request, err error) {
	qlog.Fail(r.Context(), err)
	status, code, message := http.StatusInternalServerError, "INTERNAL", "internal error"
	var app *AppError
	if errors.As(err, &app) {
		status, code, message = app.Status, app.Code, app.Message
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": message}})
}
```

Return them from services where the app decides something failed, and answer with
`Write` in the handler:

```go
return apperr.Payment("payment declined", map[string]any{"provider": "paystack", "reason": charge.Reason, "order_id": order.ID})
return apperr.Dependency("sms provider failed", map[string]any{"provider": "hubtel"}).WithCause(err)
```

```go
order, err := orders.Create(r.Context(), userID, body.Items)
if err != nil {
	apperr.Write(w, r, err)
	return
}
```

**Both options:**
- **Wrap with `%w`** when returning an error up, so the original reason stays on the
  line as `cause`: `return fmt.Errorf("insert order: %w", err)`.
- **Handled errors** use `qlog.Capture`:

  ```go
  if err := cache.Set(ctx, key, value); err != nil {
  	qlog.Capture(ctx, err) // the request carries on; the line still shows what failed
  }
  ```

Existing project: for each branch from Step 1 that logs and carries on, replace the log
call with `qlog.Capture(ctx, err)`. Leave branches that return the error as they are.

## Done when
`go test` passes. Show one line each for: a rejected input, an unknown route, an error
returned with a `cause`, an app (or domain) error with `details`, a panic, and a handled
error on a successful request. For example:

`{"level":"info","flow":"sign_up","status_code":400,"error":{"name":"validator.ValidationErrors","message":"invalid input","details":{"issues":[{"path":"/email","message":"failed email"},{"path":"/password","message":"failed min=8"}]}},…}`

- An app error's line shows its mapped `code` and `details`, and the client still
  receives the app's own error response.
- A rejected input lists every issue, and no submitted value (such as a password)
  appears in it.
- A panic's line has its type and message, and a stack only where `LogStack` is on.
- Lines are still `info`: the levels phase is next.
Stop. Show the diff and the lines.

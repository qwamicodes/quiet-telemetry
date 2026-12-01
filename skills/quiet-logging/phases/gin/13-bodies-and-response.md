# quiet · Gin · Bodies and response

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26.

## Goal
The line says what was sent and what went back, on every route: the request body, the
response headers and the response body.

```json
"request": {"route": "/sign-up", "body": {"email": "ama@example.com", "password": "[REDACTED]"}},
"response": {"headers": {"content-type": "application/json; charset=utf-8", "location": "/users/u1"}, "body": {"id": "u1"}}
```

The app writes everything; quiet decides what to keep, trim or hide. What can't be
written as it is:
- **JSON, form and text bodies are read when the request arrives**, then put back, so
  the handler's `ShouldBindJSON` or `PostForm` reads them as usual.
- **Uploads are read after the handler**, from the multipart form it parsed, so a large
  file is never loaded twice. Files become their name, type and size. An upload the
  handler never parsed is left out.
- **Only JSON response bodies are kept.** A copy is made as the handler writes; once
  anything flushes (`c.Stream`, server-sent events), nothing is kept, so a stream is
  never held in memory. Every response's headers are recorded.

Bodies and headers go through the redaction phase like the rest of the line, so keys in
`RedactKeys` (passwords, tokens, `set-cookie`…) show `"[REDACTED]"`.

## Step 1 — Look first
List (file:line):
- secret-looking field names in request and response bodies that `RedactKeys` doesn't
  cover yet (a PIN, an OTP, a national id number…), and offer to add them to
  `RedactKeys`;
- handlers that read `c.Request.Body` themselves, and any `http.MaxBytesReader` or body
  size limit (it must run before `Logging()` to also bound what this phase reads).
Stop.

## Step 2 — Body helper
Add a body file to the logging package:

```go
package qlog

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
)

// mediaType is a Content-Type without its parameters: "application/json".
func mediaType(contentType string) string {
	media, _, _ := strings.Cut(contentType, ";")
	return strings.ToLower(strings.TrimSpace(media))
}

func isJSON(media string) bool {
	if media == "application/json" {
		return true
	}
	return strings.HasSuffix(media, "+json")
}

const formMedia = "application/x-www-form-urlencoded"

// readsOnArrival: JSON, form and text bodies are read when the request arrives.
func readsOnArrival(media string) bool {
	if isJSON(media) || media == formMedia {
		return true
	}
	return strings.HasPrefix(media, "text/")
}

// parsed turns a body into a value for the line: JSON as JSON, a form as fields, text
// as text. A body that doesn't parse is kept as text.
func parsed(media string, data []byte) any {
	if len(data) == 0 {
		return nil
	}
	if isJSON(media) {
		var value any
		if json.Unmarshal(data, &value) == nil {
			return value
		}
		return string(data)
	}
	if media == formMedia {
		values, err := url.ParseQuery(string(data))
		if err == nil {
			return queryOf(values)
		}
	}
	return string(data)
}

// bodyOnArrival reads a JSON, form or text body, and puts it back for the handler.
func bodyOnArrival(request *http.Request) any {
	media := mediaType(request.Header.Get("Content-Type"))
	if request.Body == nil || !readsOnArrival(media) {
		return nil
	}
	data, err := io.ReadAll(request.Body)
	request.Body = io.NopCloser(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	return parsed(media, data)
}

// fileSummary is an uploaded file as its name, type and size, never its content.
func fileSummary(headers []*multipart.FileHeader) any {
	files := make([]any, 0, len(headers))
	for _, header := range headers {
		files = append(files, Fields{
			"filename":     header.Filename,
			"content_type": header.Header.Get("Content-Type"),
			"size":         header.Size,
		})
	}
	if len(files) == 1 {
		return files[0]
	}
	return files
}

// bodyAfterHandler is an upload, read from the form the handler parsed: its fields,
// and its files by name, type and size. Nil when the handler parsed none.
func bodyAfterHandler(request *http.Request) any {
	form := request.MultipartForm
	if form == nil {
		return nil
	}
	body := Fields{}
	for key, values := range form.Value {
		if len(values) == 1 {
			body[key] = values[0]
			continue
		}
		body[key] = values
	}
	for key, headers := range form.File {
		body[key] = fileSummary(headers)
	}
	return body
}

// responseRecorder keeps a copy of a JSON response body as it is written, and never of
// a stream: once anything flushes, it stops and drops what it had.
type responseRecorder struct {
	gin.ResponseWriter
	body      bytes.Buffer
	streaming bool
}

func (writer *responseRecorder) keep(data []byte) {
	if writer.streaming {
		return
	}
	if !isJSON(mediaType(writer.Header().Get("Content-Type"))) {
		return
	}
	writer.body.Write(data)
}

func (writer *responseRecorder) Write(data []byte) (int, error) {
	writer.keep(data)
	return writer.ResponseWriter.Write(data)
}

func (writer *responseRecorder) WriteString(text string) (int, error) {
	writer.keep([]byte(text))
	return writer.ResponseWriter.WriteString(text)
}

func (writer *responseRecorder) Flush() {
	writer.streaming = true
	writer.body.Reset()
	writer.ResponseWriter.Flush()
}

// part is the response for the line: every header, and the JSON body when there is one.
func (writer *responseRecorder) part() Fields {
	response := Fields{"headers": headersOf(writer.Header())}
	if writer.streaming || writer.body.Len() == 0 {
		return response
	}
	response["body"] = parsed("application/json", writer.body.Bytes())
	return response
}
```

## Step 3 — Use it in the request event
In the request context file, `Client` gets `Body any`, and `readRequest` sets it with
`Body: bodyOnArrival(request)`.

In the request event file, `write` takes what was read after the handlers:

```go
// exchange is what the request event middleware read once the handlers were done.
type exchange struct {
	response Fields // the response's headers and body
	upload   any    // an upload the handler parsed, when the body wasn't read on arrival
}

func (log *RequestLog) write(ctx context.Context, status int, matched Fields, done exchange) {
```

and in `write`, after the IP:

```go
	if log.client.Body != nil {
		request["body"] = log.client.Body
	}
	if done.upload != nil {
		request["body"] = done.upload
	}
```

and next to `line["request"] = request`:

```go
	line["response"] = done.response
```

The middleware wraps the response writer and passes the exchange in both places it
writes the line:

```go
func RequestEvent() gin.HandlerFunc {
	return func(c *gin.Context) {
		log := newRequestLog(RequestIDOf(c.Request.Context()), readRequest(c))
		c.Request = c.Request.WithContext(context.WithValue(c.Request.Context(), logKey{}, log))
		recorder := &responseRecorder{ResponseWriter: c.Writer}
		c.Writer = recorder
		defer func() {
			recovered := recover()
			if recovered == nil {
				return
			}
			log.failPanic(recovered, debug.Stack())
			if !c.Writer.Written() {
				c.AbortWithStatus(http.StatusInternalServerError)
			}
			log.write(c.Request.Context(), c.Writer.Status(), matchedRoute(c), exchangeOf(c, recorder))
			if recovered == http.ErrAbortHandler {
				panic(recovered) // the server's own signal to drop the connection quietly
			}
		}()
		c.Next()
		if len(c.Errors) > 0 {
			log.fail(c.Errors.Last().Err)
		}
		log.write(c.Request.Context(), c.Writer.Status(), matchedRoute(c), exchangeOf(c, recorder))
	}
}

// exchangeOf reads the response and any upload once the handlers are done.
func exchangeOf(c *gin.Context, recorder *responseRecorder) exchange {
	return exchange{response: recorder.part(), upload: bodyAfterHandler(c.Request)}
}
```

Keep what earlier phases chose. Its test (`body_test.go`):

```go
package qlog

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func bodyRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(Logging()...)
	router.POST("/sign-up", func(c *gin.Context) {
		var body struct {
			Email string `json:"email"`
		}
		_ = c.ShouldBindJSON(&body) // the handler still reads the body
		c.Header("Set-Cookie", "session=s1")
		c.JSON(201, gin.H{"id": "u1", "email": body.Email})
	})
	router.POST("/avatar", func(c *gin.Context) {
		_, _ = c.FormFile("avatar")
		c.String(200, "ok")
	})
	router.GET("/events", func(c *gin.Context) {
		c.Header("Content-Type", "application/json")
		c.Stream(func(w io.Writer) bool {
			_, _ = w.Write([]byte(`{"tick":1}`))
			return false
		})
	})
	return router
}

func bodyLine(t *testing.T, request *http.Request) (map[string]any, map[string]any) {
	t.Helper()
	buffer := captureLines(t)
	bodyRouter().ServeHTTP(httptest.NewRecorder(), request)
	line := linesOf(t, buffer)[0]
	return line["request"].(map[string]any), line["response"].(map[string]any)
}

func TestAJSONBodyAndResponseAreOnTheLine(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/sign-up", strings.NewReader(`{"email":"ama@example.com","password":"p"}`))
	request.Header.Set("Content-Type", "application/json")
	sent, answered := bodyLine(t, request)
	body := sent["body"].(map[string]any)
	if body["email"] != "ama@example.com" || body["password"] != r {
		t.Fatalf("request body: %v", body)
	}
	if answered["body"].(map[string]any)["email"] != "ama@example.com" {
		t.Fatalf("the handler didn't read the body, or the response body is missing: %v", answered)
	}
	if answered["headers"].(map[string]any)["set-cookie"] != r {
		t.Fatalf("response headers: %v", answered["headers"])
	}
}

func TestAnUploadIsItsFileNameTypeAndSize(t *testing.T) {
	var form bytes.Buffer
	writer := multipart.NewWriter(&form)
	_ = writer.WriteField("caption", "me")
	file, _ := writer.CreateFormFile("avatar", "me.png")
	_, _ = file.Write([]byte("png bytes"))
	_ = writer.Close()
	request := httptest.NewRequest(http.MethodPost, "/avatar", &form)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	sent, answered := bodyLine(t, request)
	body := sent["body"].(map[string]any)
	avatar := body["avatar"].(map[string]any)
	if body["caption"] != "me" || avatar["filename"] != "me.png" || avatar["size"] != float64(9) {
		t.Fatalf("request body: %v", body)
	}
	if answered["body"] != nil {
		t.Fatalf("a text response was read: %v", answered)
	}
}

func TestAStreamIsNeverRead(t *testing.T) {
	_, answered := bodyLine(t, httptest.NewRequest(http.MethodGet, "/events", nil))
	if answered["body"] != nil {
		t.Fatalf("the stream was read: %v", answered)
	}
}
```

## Done when
- `go test` passes for the logging package.
- A JSON request shows its body (secrets redacted), and the handler still reads it.
- A form shows its fields; an upload shows its fields and each file's name, type and
  size, never its content.
- A JSON response shows its body; a text, file or streamed response shows only its
  headers; `set-cookie` shows `[REDACTED]`.
- The verification phase is next.
Stop. Show the diff and the lines.

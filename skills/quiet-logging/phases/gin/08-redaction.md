# quiet · Gin · Redaction

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26.

## Goal
No secret ever reaches the line, wherever it was added: the request's query or
headers, `qlog.Add` data, or error details. The request is read raw when it arrives
(and stays raw in `c.Request` for app code); redaction runs once on the whole line,
just before it is written. Any key whose words match `RedactKeys` becomes
`"[REDACTED]"`, at any depth.

quiet also redacts credentials when it receives a line. That is a second line of
defence, not a reason to skip this one.

Not in this phase: sampling, jobs, request/response bodies.

## Step 1 — Look first
List any redaction already configured (a slog `ReplaceAttr` that hides values, custom
scrubbers), file:line.
Stop.

Redact keys are not a choice: this phase sets the standard credentials in Step 2. The
app's own secret names (a PIN, an OTP, a national id number…) are the user's to add to
`RedactKeys` later; do not search the codebase for them.

## Step 2 — Constants
Update `RedactKeys` in the constants file (it is already there from the layout phase):

```go
// RedactKeys are standard credentials. Add the app's own secret names (pin, otp, national id…) here.
var RedactKeys = []string{
	"authorization", "cookie", "password", "passwd", "token", "api_key", "secret",
	"private_key", "credential", "credentials", "card_number", "cvv",
}
```

## Step 3 — Redaction
Add a redact file to the logging package. Everything on the line is already plain maps
and lists by the time it is written (`Add` cleans values through JSON; headers and
errors are built as maps), so `redact` walks those and nothing else:

```go
package qlog

import (
	"regexp"
	"slices"
	"strings"
)

var (
	camelCase  = regexp.MustCompile(`([a-z0-9])([A-Z])`)
	separators = regexp.MustCompile(`[^a-z0-9]+`)
	secrets    = secretWords()
)

const redacted = "[REDACTED]"

// words splits a key into lowercase words: "accessToken" → access, token; "x-api-key" → x, api, key.
func words(key string) []string {
	spaced := strings.ToLower(camelCase.ReplaceAllString(key, "$1 $2"))
	return strings.FieldsFunc(separators.ReplaceAllString(spaced, " "), func(r rune) bool { return r == ' ' })
}

func secretWords() [][]string {
	list := make([][]string, 0, len(RedactKeys))
	for _, key := range RedactKeys {
		list = append(list, words(key))
	}
	return list
}

// contains says whether secret's words appear in keyWords, whole and in order.
func contains(keyWords, secret []string) bool {
	for start := 0; start+len(secret) <= len(keyWords); start++ {
		if slices.Equal(keyWords[start:start+len(secret)], secret) {
			return true
		}
	}
	return false
}

// isSecret: a key is secret when its words contain one of RedactKeys as whole words, in order.
func isSecret(key string) bool {
	keyWords := words(key)
	for _, secret := range secrets {
		if contains(keyWords, secret) {
			return true
		}
	}
	return false
}

// redact returns a copy of value with every secret key's value replaced by "[REDACTED]",
// at any depth of maps and lists. Other values are left as they are.
func redact(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		copied := make(Fields, len(typed))
		for key, item := range typed {
			if isSecret(key) {
				copied[key] = redacted
				continue
			}
			copied[key] = redact(item)
		}
		return copied
	case []any:
		copied := make([]any, len(typed))
		for index, item := range typed {
			copied[index] = redact(item)
		}
		return copied
	case []map[string]any:
		copied := make([]any, len(typed))
		for index, item := range typed {
			copied[index] = redact(item)
		}
		return copied
	}
	return value
}
```

Keys match by whole words: `secret` redacts `client_secret` but not `secretary`, and
`token` redacts `refresh_token` (and also `token_count`). Its test (`redact_test.go`),
which also checks a whole line:

```go
package qlog

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

const r = "[REDACTED]"

func assertRedacts(t *testing.T, in, want Fields) {
	t.Helper()
	if got := redact(in); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v\nwant %v", got, want)
	}
}

func TestReplacesSecretKeysAtAnyDepth(t *testing.T) {
	assertRedacts(t,
		Fields{"user": Fields{"id": "u1", "password": "p", "profile": Fields{"api_key": "k", "refresh_token": "t"}}},
		Fields{"user": Fields{"id": "u1", "password": r, "profile": Fields{"api_key": r, "refresh_token": r}}})
}

func TestMatchesKeyVariants(t *testing.T) {
	assertRedacts(t,
		Fields{"accessToken": "a", "x-api-key": "b", "Authorization": "c", "client_secret": "d", "set-cookie": "e"},
		Fields{"accessToken": r, "x-api-key": r, "Authorization": r, "client_secret": r, "set-cookie": r})
}

func TestRedactsInsideListsAndLeavesOtherValuesAlone(t *testing.T) {
	assertRedacts(t,
		Fields{"list": []any{Fields{"token": "t"}, Fields{"name": "ok", "count": 2}}, "issues": []Fields{{"password": "p"}}},
		Fields{"list": []any{Fields{"token": r}, Fields{"name": "ok", "count": 2}}, "issues": []any{Fields{"password": r}}})
}

func TestMatchesWholeWordsOnly(t *testing.T) {
	assertRedacts(t,
		Fields{"secretary": "Ama", "keyboard": "qwerty", "card_type": "visa", "secret_key": "s", "card_number": "n"},
		Fields{"secretary": "Ama", "keyboard": "qwerty", "card_type": "visa", "secret_key": r, "card_number": r})
}

func TestTheWholeLineIsRedacted(t *testing.T) {
	buffer := captureLines(t)
	request := httptest.NewRequest(http.MethodGet, "/orders/1?token=t1", nil)
	request.Header.Set("Authorization", "Bearer secret")
	request.Header.Set("Cookie", "session=s")
	eventRouter().ServeHTTP(httptest.NewRecorder(), request)
	line := linesOf(t, buffer)[0]["request"].(map[string]any)
	headers := line["headers"].(map[string]any)
	if headers["authorization"] != r || headers["cookie"] != r || line["query"].(map[string]any)["token"] != r {
		t.Fatalf("request: %v", line)
	}
}
```

## Step 4 — The request event
In `write`, the last line wraps the whole line in `redact`:

```go
	emit(ctx, levelFor(status, durationMS, hasError), redact(line).(Fields))
```

Nothing else in the file changes. Keep what earlier phases chose.

## Done when
- `go test` passes for the logging package.
- A request with `Authorization`, `Cookie` and `?token=…`, and a breadcrumb with an
  `api_token`, prints `[REDACTED]` for each, and none of their values appears anywhere
  in the output (stdout or stderr).
- Other values (ids, counts, the user agent) are unchanged.
Stop. Show the diff and the line.

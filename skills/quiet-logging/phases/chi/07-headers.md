# quiet · chi · Headers

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26.

## Goal
The line says who sent the request, so it can be traced back to a client: every
request header (user agent, device id, app version, tenant…) and, if chosen, the
client's IP, read when the request arrives.

Every header is recorded; quiet decides what to show. Credentials (`authorization`,
`cookie`) are hidden by the redaction phase, which comes next: until it is done, lines
carry them as sent.

Not in this phase: redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
List what sits in front of the app (Traefik, Nginx, Cloudflare, a load balancer) and
which header carries the client's IP there. Also list chi's `middleware.RealIP` if it is
in use (file:line): it rewrites `r.RemoteAddr` from `True-Client-IP`, `X-Real-IP` or
`X-Forwarded-For`, whoever sent them.
Stop.

## Step 2 — Choose
Ask the user to select one:

**Client IP** (personal data)
1. Don't log it.
2. The connection's address (`socket`, `r.RemoteAddr` without its port): only when
   nothing sits in front of the app. Behind a proxy (Traefik with Dokploy or Coolify, Nginx,
   Cloudflare, a load balancer) this is the proxy's address, not the client's.
3. From a proxy header (`proxy`): name the header the proxy sets, such as
   `X-Forwarded-For` (Traefik, Nginx), `CF-Connecting-IP` (Cloudflare) or `X-Real-IP`.
   Only correct behind a proxy that sets it.

If Step 1 found a proxy in front of the app, tell the user that option 2 would log the
proxy's address, and which header that proxy sets for option 3. If `middleware.RealIP`
is in use, say that option 2 then reads the address it wrote from those headers.
Stop.

## Step 3 — Constants
Add the selected values to the constants file:

```go
const (
	ClientIP       = "none"            // "none", "socket" or "proxy"
	ClientIPHeader = "X-Forwarded-For" // used only with "proxy"
)
```

## Step 4 — Request context
The request context file after this phase, in full. `readRequest` now also reads every
header and the client's IP; the helpers above it are new:

```go
package qlog

import (
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
)

type Fields = map[string]any

// Client is what came in, read the moment the request arrives.
type Client struct {
	Method  string
	Path    string
	Query   Fields
	Headers Fields
	IP      string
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

// headersOf is every request header, with lowercase names; repeated headers are joined
// with ", ". The redaction phase hides credentials (authorization, cookie…).
func headersOf(header http.Header) Fields {
	headers := Fields{}
	for name, values := range header {
		headers[strings.ToLower(name)] = strings.Join(values, ", ")
	}
	return headers
}

// firstAddress is the first address in a proxy header such as "client, proxy1".
func firstAddress(value string) string {
	first, _, _ := strings.Cut(value, ",")
	return strings.TrimSpace(first)
}

// socketAddress is the connection's address without its port.
func socketAddress(remoteAddr string) string {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		return remoteAddr
	}
	return host
}

// clientIP is the client's IP, per the ClientIP choice ("" when not logged).
func clientIP(request *http.Request) string {
	if ClientIP == "socket" {
		return socketAddress(request.RemoteAddr)
	}
	if ClientIP == "proxy" {
		return firstAddress(request.Header.Get(ClientIPHeader))
	}
	return ""
}

func readRequest(request *http.Request) Client {
	return Client{
		Method:  request.Method,
		Path:    request.URL.Path,
		Query:   queryOf(request.URL.Query()),
		Headers: headersOf(request.Header),
		IP:      clientIP(request),
	}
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

Request id option 3: keep `ClientRequestID` in `Client` and in `readRequest`.

## Step 5 — The request event
In `write`, after the query, the request section gets the
headers and the IP:

```go
	request["headers"] = log.client.Headers
	if log.client.IP != "" {
		request["ip"] = log.client.IP
	}
```

Nothing else in the file changes. Keep what earlier phases chose. Its test
(`headers_test.go`):

```go
package qlog

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestEveryHeaderIsOnTheLine(t *testing.T) {
	buffer := captureLines(t)
	request := httptest.NewRequest(http.MethodGet, "/orders/1", nil)
	request.Header.Set("User-Agent", "legivent-ios/2.4")
	request.Header.Add("X-Device-Id", "d1")
	request.Header.Add("Accept", "application/json")
	request.Header.Add("Accept", "text/plain")
	eventRouter().ServeHTTP(httptest.NewRecorder(), request)
	headers := linesOf(t, buffer)[0]["request"].(map[string]any)["headers"].(map[string]any)
	if headers["user-agent"] != "legivent-ios/2.4" || headers["x-device-id"] != "d1" || headers["accept"] != "application/json, text/plain" {
		t.Fatalf("headers: %v", headers)
	}
}

func TestFirstAddress(t *testing.T) {
	if firstAddress("41.66.12.8, 10.0.0.2") != "41.66.12.8" || firstAddress("") != "" {
		t.Fatal("firstAddress")
	}
}

func TestSocketAddressDropsThePort(t *testing.T) {
	if socketAddress("41.66.12.8:51234") != "41.66.12.8" || socketAddress("[::1]:80") != "::1" {
		t.Fatal("socketAddress")
	}
}
```

## Done when
- `go test` passes for the logging package.
- A line shows every request header under `request.headers` (lowercase names), and
  `request.ip` if chosen, from the chosen source.
Stop. Show the diff and the lines.

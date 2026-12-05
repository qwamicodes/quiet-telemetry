# quiet · chi · Tail sampling

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26.

## Goal
Busy apps write fewer lines without losing the ones that matter. The decision is made
when the request ends (tail sampling), once its status, duration and errors are known:

| Line | Kept | `sample_reason` |
|---|---|---|
| Failed (any 4xx or 5xx) or has an error, including one handled with `qlog.Capture` | always | `error` |
| Slow (`duration_ms` ≥ `SlowMS`) | always | `slow_request` |
| A vital operation (the route's `qlog.Keep`, or `qlog.KeepLine(ctx)`) | always | `vital_operation_sampled` |
| A clean, ordinary success | at `SampleRate` | `sampled`, with `sample_rate` |
| No route matched (bots probing `/wp-admin`, `/.env`) | always, or at its own rate | `error`, or `sampled` with `sample_rate` |

A line that isn't kept is not written (`dropped`). Every written line says why it was
kept in `sample_reason`, which quiet shows with the line.

A `sampled` line also carries `sample_rate`: the share it was kept at (`0.1` keeps 10%).
quiet counts it as 1 ÷ `sample_rate` lines, so request counts and error rates stay true
however many lines are dropped.

Dropped lines are gone: quiet can't show, search or count them. Only clean successes
(and, if chosen, unmatched routes) can be dropped, so anything worth investigating is
always there.

Not in this phase: jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- any sampling already in place (a sample rate, a "skip logging" flag, log filters);
- the busiest routes, if the codebase or its docs show them (health checks, polling,
  webhooks);
- the flows from the Flows section of `docs/logging.md`.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Clean successes**: what share of ordinary, clean successes to keep.
100% (keep every line: sampling is off) · 50% · 25% · 10% · 5% · 1%

**No route matched**: these are 404s from scanners and bots, often most of an
internet-facing app's errors.
1. **Keep all**: they stay errors like any other 404. quiet can mute them in the
   stream (still stored, hidden from view).
2. **Keep a share**: write them at their own rate (the user picks the %). A 404 a
   matched route answers, such as an order that doesn't exist, is still always kept.

**Always kept**: operations that must never be sampled away, even when clean.
1. **None**: only failures and slow requests are always kept.
2. **`qlog.Keep` and `qlog.KeepLine(ctx)`**: a route gets `qlog.Keep` next to its
   `Flow` when it always matters (a refund, an admin change). A handler calls
   `qlog.KeepLine(ctx)` when it only knows while running (a payment above a set amount).

Stop.

## Step 3 — Constants
Update `SampleRate` (it is already there from the layout phase), and add
`UnmatchedSampleRate` if "keep a share" was selected:

```go
	SampleRate      = 0.1 // share of clean successes kept; 1 keeps every line
```

```go
// UnmatchedSampleRate is the share of unmatched-route lines kept ("keep a share" only).
const UnmatchedSampleRate = 0.05
```

## Step 4 — Sampling helper
Add a sampling file to the logging package. The draw is a package variable, so tests
can replace it:

```go
package qlog

import "math/rand/v2"

// Why a line was kept, in its sample_reason; "dropped" lines are not written.
const (
	reasonError   = "error"
	reasonSlow    = "slow_request"
	reasonVital   = "vital_operation_sampled"
	reasonSampled = "sampled"
	reasonDropped = "dropped"
)

// random is the draw; tests replace it.
var random = rand.Float64

type sampleInput struct {
	status     int
	durationMS int64
	hasError   bool // the request failed, or an error was captured
	unmatched  bool // no route matched: scanners and bots probing for pages (/wp-admin, /.env)
	forced     bool // kept on purpose: the route's Keep, or KeepLine(ctx)
}

// draw keeps a line at this rate: "sampled", or "dropped".
func draw(rate float64) string {
	if random() < rate {
		return reasonSampled
	}
	return reasonDropped
}

// evaluateSampling says whether to write this line, and why. Decided when the request
// ends (tail sampling), so every failure, slow request and vital operation is kept, and
// only ordinary clean successes are thinned out.
func evaluateSampling(input sampleInput) string {
	if input.unmatched {
		return draw(UnmatchedSampleRate)
	}
	if input.hasError {
		return reasonError
	}
	if input.status >= 400 {
		return reasonError
	}
	if input.durationMS >= SlowMS {
		return reasonSlow
	}
	if input.forced {
		return reasonVital
	}
	return draw(SampleRate)
}

// sampleRateFor is the share a "sampled" line was kept at, written as its sample_rate;
// other lines were never drawn.
func sampleRateFor(reason string, unmatched bool) (float64, bool) {
	if reason != reasonSampled {
		return 0, false
	}
	if unmatched {
		return UnmatchedSampleRate, true
	}
	return SampleRate, true
}
```

Keep only what was selected: with "keep all" unmatched routes, remove `unmatched` and
its check (they then reach the `error` rule), and `sampleRateFor` returns `SampleRate`
for every sampled line; with "none" always kept, remove `forced` and its check.

Its test (`sampling_test.go`):

```go
package qlog

import "testing"

// withDraw makes every draw return value for one test: 0 is always kept, 0.999999 only at 100%.
func withDraw(t *testing.T, value float64) {
	previous := random
	random = func() float64 { return value }
	t.Cleanup(func() { random = previous })
}

var clean200 = sampleInput{status: 200, durationMS: 5}

func TestFailuresAreAlwaysKept(t *testing.T) {
	withDraw(t, 0.999999)
	for _, input := range []sampleInput{{status: 500}, {status: 404}, {status: 200, hasError: true}} {
		if got := evaluateSampling(input); got != reasonError {
			t.Errorf("%+v: %s", input, got)
		}
	}
}

func TestSlowRequestsAreAlwaysKept(t *testing.T) {
	withDraw(t, 0.999999)
	if got := evaluateSampling(sampleInput{status: 200, durationMS: SlowMS}); got != reasonSlow {
		t.Fatal(got)
	}
}

func TestVitalOperationsAreAlwaysKept(t *testing.T) {
	withDraw(t, 0.999999)
	if got := evaluateSampling(sampleInput{status: 200, forced: true}); got != reasonVital {
		t.Fatal(got)
	}
}

func TestACleanSuccessIsKeptAtSampleRate(t *testing.T) {
	withDraw(t, 0)
	if got := evaluateSampling(clean200); got != reasonSampled {
		t.Fatal(got)
	}
	if SampleRate >= 1 {
		return
	}
	withDraw(t, 0.999999)
	if got := evaluateSampling(clean200); got != reasonDropped {
		t.Fatal(got)
	}
}

// Unmatched routes at their own rate ("keep a share" only).
func TestAnUnmatchedRouteIsKeptAtItsOwnRate(t *testing.T) {
	withDraw(t, 0)
	if got := evaluateSampling(sampleInput{status: 404, unmatched: true}); got != reasonSampled {
		t.Fatal(got)
	}
	withDraw(t, 0.999999)
	if got := evaluateSampling(sampleInput{status: 404, unmatched: true}); got != reasonDropped {
		t.Fatal(got)
	}
}

func TestASampledLineCarriesTheRateItWasKeptAt(t *testing.T) {
	if rate, drawn := sampleRateFor(reasonSampled, false); !drawn || rate != SampleRate {
		t.Fatal(rate, drawn)
	}
	if rate, drawn := sampleRateFor(reasonSampled, true); !drawn || rate != UnmatchedSampleRate {
		t.Fatal(rate, drawn)
	}
	if _, drawn := sampleRateFor(reasonError, false); drawn {
		t.Fatal("an error line was never drawn")
	}
}
```

In the request event test, `captureLines` now also draws 0, so every line the earlier
tests send is kept whatever the rates:

```go
// captureLines sends the logger's output to a buffer for one test, and draws 0 so
// sampling keeps every line.
func captureLines(t *testing.T) *bytes.Buffer {
	var buffer bytes.Buffer
	previousLogger, previousRandom := Logger, random
	Logger = newLogger(&buffer)
	random = func() float64 { return 0 }
	t.Cleanup(func() {
		Logger = previousLogger
		random = previousRandom
	})
	return &buffer
}
```

## Step 5 — Use it in the request event
In the request event file:
- `RequestLog` gets a `kept bool` field, and a `keep` method next to `fail`:

  ```go
  // keep always writes this line, whatever the sample rate.
  func (log *RequestLog) keep() {
  	log.mu.Lock()
  	defer log.mu.Unlock()
  	log.kept = true
  }
  ```

- in `write`, the decision comes after the level's inputs and before `redact`, so a
  dropped line costs no redaction work:

  ```go
  	_, hasError := log.fields["error"]
  	_, routed := matched["route"]
  	unmatched := status == http.StatusNotFound && !routed
  	reason := evaluateSampling(sampleInput{
  		status:     status,
  		durationMS: durationMS,
  		hasError:   hasError,
  		unmatched:  unmatched,
  		forced:     log.kept,
  	})
  	if reason == reasonDropped {
  		return
  	}
  	line["sample_reason"] = reason
  	if rate, drawn := sampleRateFor(reason, unmatched); drawn {
  		line["sample_rate"] = rate
  	}
  	emit(ctx, levelFor(status, durationMS, hasError), redact(line).(Fields))
  ```

- at the end of the file ("`Keep` and `KeepLine`" only):

  ```go
  // keeper is any log that can be kept whatever the sample rate: a request's, and later a job's.
  type keeper interface {
  	keep()
  }

  // KeepLine always writes the line of the request (or job) in ctx, whatever the sample
  // rate: for a handler that only knows while running that this one matters.
  func KeepLine(ctx context.Context) {
  	log, found := ctx.Value(logKey{}).(keeper)
  	if !found {
  		return
  	}
  	log.keep()
  }

  // Keep always writes the route's lines, whatever the sample rate:
  // router.With(qlog.Flow("refund_payment"), qlog.Keep).Post(…).
  func Keep(next http.Handler) http.Handler {
  	return http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
  		KeepLine(request.Context())
  		next.ServeHTTP(w, request)
  	})
  }
  ```

Unmatched routes are told apart by the route: chi only has one when a route matched, so
a 404 a handler answers is never treated as noise. A wrong method (405) is an error like
any other 4xx. With "none" always kept, leave out
`kept`, `keep`, `KeepLine` and `Keep`, and pass `forced: false`.

## Step 6 — Use it in the routes
"`Keep` and `KeepLine`" only. List the routes to mark with `qlog.Keep` and the
handlers that should call `qlog.KeepLine(ctx)`, each with why.
Stop. The user confirms the list.

Then add them. A route that always matters:

```go
router.With(qlog.Flow("refund_payment"), qlog.Keep).Post("/refunds", refundPayment)
```

A handler that only knows while running:

```go
func createPayment(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	payment, err := payments.Create(ctx, body)
	…
	if payment.AmountMinor >= LargePaymentMinor { // the threshold lives in the constants file
		qlog.KeepLine(ctx)
	}
	…
}
```

Record the choices in a **Sampling** section in `docs/logging.md`: the rates, how
unmatched routes are handled, and the routes and handlers that keep their lines.

## Done when
- `go test` passes for the logging package.
- Send 200 requests to a clean route: about `SampleRate` of them print a line, each
  with `"sample_reason":"sampled"` and `"sample_rate"` set to `SampleRate`.
- A failing request, a handled error and (if selected) a `Keep` route and a
  `KeepLine` handler print a line every time, with `error` or
  `vital_operation_sampled`.
- "Keep a share" only: 200 requests to an unknown path print about
  `UnmatchedSampleRate` of them; a 404 a handler answers prints every time.
Stop. Show the diff, the counts and one line of each kind.

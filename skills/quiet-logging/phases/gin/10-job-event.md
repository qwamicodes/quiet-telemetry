# quiet · Gin · Job event

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26.

## Goal
Every job attempt writes one line, like a request does: what the job was working on
(`qlog.Add`), how the attempt ended, and whether the queue will try again. A job
enqueued by a request carries that request's `request_id`, so quiet shows the request
and its jobs as one flow, retries included:

| Field | What it says |
|---|---|
| `flow`, `queue`, `job_id` | which job; one `job_id` for all its attempts |
| `attempt` | 1 for the first try |
| `request_id` | the request that enqueued it (none for a job nothing enqueued) |
| `queue_wait_ms` | how long it waited before starting, when the queue says |
| `retry: {retries_left}` | it failed and the queue will retry it |
| `final: true` | it failed and the queue will not retry it |

The level and sampling rules are the same as for requests: a failed attempt is
`error`, and is always kept. A success after a retry is always kept too, so the line
shows how the job recovered.

`qlog.RunJob` puts the job's log and the enqueuing request's id into the `ctx` it gives
the job, so services written for requests (`qlog.Add`, `qlog.Capture`,
`qlog.KeepLine`, outgoing calls with `qlog.RequestIDOf`) work in jobs unchanged.

This phase builds the job line; the queue workers phase connects it to the queue.

Not in this phase: connecting the queue's workers, scheduled runs, request/response
bodies.

## Step 1 — Jobs in this project
Read the jobs answer in the Layout section of `docs/logging.md`.

- **A queue is in use** (asynq, River, or another): use it. Do not suggest switching.
- **Only scheduled runs** (a command run by cron, a systemd timer or the platform's
  scheduler; robfig/cron or gocron inside a process): this phase still runs, because
  the scheduled runs phase uses the job event; skip only Step 2's queue questions. The
  queue workers phase is skipped.
- **"none"**: stop here and tell the user this phase, the queue workers phase and the
  scheduled runs phase are skipped.
- **"planned"**: ask the user to select one, then stop:

  Queues (work triggered by requests, with retries):
  1. **asynq** (Redis): handlers per task type, retries and a scheduler built in.
  2. **River** (Postgres): jobs stored in the app's own database, enqueued in the same
     transaction as the data.

  Schedules only (no queue):
  3. **A command** run by cron, a systemd timer or the platform's scheduler.
  4. **robfig/cron** (or gocron): schedules inside a long-running process.

  Installing the selected system is the user's call: confirm before adding it.
  Record the choice in the Layout section.

If the Layout has no jobs answer (the layout phase ran before this step existed),
ask the layout phase's jobs question first.

## Step 2 — Look first
List (file:line):
- every task type or job kind and the handler or worker that runs it;
- each one's retry settings (`asynq.MaxRetry`, River's `MaxAttempts`), and errors that
  stop retries (`asynq.SkipRetry`, `river.JobCancel`);
- every place a job is enqueued, and whether it runs inside a request, a job or neither;
- existing job logging (logs inside handlers, an asynq `ErrorHandler`, River hooks).
Then propose a flow name for each job, with the flow phase's naming rules
(`settle_dealer_payout`, `send_receipt_email`).
Stop. The user reviews the names. Add them to the Flows section of `docs/logging.md`
(queue, job, flow).

## Step 3 — Choose
Ask the user to select one:

**Slow jobs**: jobs usually run longer than requests, so a job has its own threshold
for `warn` and for always keeping it.
1. **Same as requests** (`SlowMS`).
2. **Its own** (the user picks the time, such as 30 seconds).

Stop.

## Step 4 — Constants
Add to the constants file:

```go
// JobSlowMS is a job's slow threshold ("same as requests": SlowMS).
const JobSlowMS = 30_000
```

## Step 5 — Level and sampling inputs
Jobs have no HTTP status and their own slow threshold, so both helpers now take an
input struct. The level file after this change, in full:

```go
package qlog

import "log/slog"

type levelInput struct {
	status     int  // the HTTP status; 0 for a job
	failed     bool // a job attempt failed
	durationMS int64
	slowMS     int64 // SlowMS for requests, JobSlowMS for jobs
	hasError   bool  // the line has an error
}

// levelFor says how the request or job attempt went:
//   - error: it didn't do what was asked (any 4xx or 5xx, or a failed attempt)
//   - warn:  it worked, but not cleanly (an error was handled, or it was slow)
//   - info:  it worked cleanly
//
// When it worked, an error on the line can only be one it handled.
func levelFor(input levelInput) slog.Level {
	if input.failed {
		return slog.LevelError
	}
	if input.status >= 400 {
		return slog.LevelError
	}
	if input.hasError {
		return slog.LevelWarn
	}
	if input.durationMS >= input.slowMS {
		return slog.LevelWarn
	}
	return slog.LevelInfo
}
```

Its test, in full:

```go
package qlog

import (
	"log/slog"
	"testing"
)

func TestLevelFor(t *testing.T) {
	cases := []struct {
		why   string
		input levelInput
		want  slog.Level
	}{
		{"clean success", levelInput{status: 200, durationMS: 5, slowMS: SlowMS}, slog.LevelInfo},
		{"redirect", levelInput{status: 302, durationMS: 5, slowMS: SlowMS}, slog.LevelInfo},
		{"slow (at threshold)", levelInput{status: 200, durationMS: SlowMS, slowMS: SlowMS}, slog.LevelWarn},
		{"handled error", levelInput{status: 200, durationMS: 5, slowMS: SlowMS, hasError: true}, slog.LevelWarn},
		{"not found", levelInput{status: 404, durationMS: 5, slowMS: SlowMS}, slog.LevelError},
		{"failure wins over slow and handled", levelInput{status: 402, durationMS: SlowMS * 2, slowMS: SlowMS, hasError: true}, slog.LevelError},
		{"failed job attempt", levelInput{failed: true, durationMS: 5, slowMS: JobSlowMS, hasError: true}, slog.LevelError},
		{"job uses its own threshold", levelInput{durationMS: SlowMS, slowMS: JobSlowMS}, slog.LevelInfo},
		{"slow job", levelInput{durationMS: JobSlowMS, slowMS: JobSlowMS}, slog.LevelWarn},
	}
	for _, each := range cases {
		if got := levelFor(each.input); got != each.want {
			t.Errorf("%s: got %s, want %s", each.why, got, each.want)
		}
	}
}
```

The sampling file after this change, in full (`sampleInput` gains `failed` and
`slowMS`; a failed attempt is an `error`; the slow check reads `slowMS`):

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
	failed     bool // a job attempt failed
	durationMS int64
	slowMS     int64 // SlowMS for requests, JobSlowMS for jobs
	hasError   bool  // the request failed, or an error was captured
	unmatched  bool  // no route matched: scanners and bots probing for pages (/wp-admin, /.env)
	forced     bool  // kept on purpose: the route's Keep(), or KeepLine(ctx)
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
	if input.failed {
		return reasonError
	}
	if input.hasError {
		return reasonError
	}
	if input.status >= 400 {
		return reasonError
	}
	if input.durationMS >= input.slowMS {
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

In the sampling test, pass `slowMS: SlowMS` in every request case, add
`{failed: true, slowMS: JobSlowMS}` to the failures, and add:

```go
func TestJobsUseTheirOwnSlowThreshold(t *testing.T) {
	withDraw(t, 0.999999)
	if got := evaluateSampling(sampleInput{durationMS: JobSlowMS, slowMS: JobSlowMS}); got != reasonSlow {
		t.Fatal(got)
	}
	withDraw(t, 0)
	if got := evaluateSampling(sampleInput{durationMS: SlowMS, slowMS: JobSlowMS}); got != reasonSampled {
		t.Fatal(got)
	}
}
```

In the request event's `write`, pass `slowMS: SlowMS` to `evaluateSampling`, and pick
the level with:

```go
	level := levelFor(levelInput{status: status, durationMS: durationMS, slowMS: SlowMS, hasError: hasError})
	emit(ctx, level, redact(line).(Fields))
```

Requests behave exactly as before.

## Step 6 — The job event
Add a job event file to the logging package:

```go
package qlog

import (
	"context"
	"runtime/debug"
	"sync"
	"time"
)

// JobAttempt is one try of one job, as the queue reports it.
type JobAttempt struct {
	Flow        string
	Queue       string
	JobID       string
	Attempt     int    // 1 for the first try
	RetriesLeft int    // tries the queue still has after this one
	QueueWaitMS *int64 // how long it waited before starting; nil when the queue doesn't say
	RequestID   string // the request that enqueued it; "" when nothing did
	// NoRetry says whether the queue won't retry this error, whatever retries are left
	// (asynq.SkipRetry, river.JobCancel). Nil: only RetriesLeft decides.
	NoRetry func(err error) bool
}

// JobLog collects one job attempt's line. Safe to use from several goroutines.
type JobLog struct {
	mu      sync.Mutex
	attempt JobAttempt
	start   time.Time
	fields  Fields
	failed  bool
	kept    bool
}

func (log *JobLog) add(entity string, data any) bool {
	log.mu.Lock()
	defer log.mu.Unlock()
	return addFields(log.fields, entity, data)
}

func (log *JobLog) capture(err error) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["error"] = errorFields(err)
}

func (log *JobLog) keep() {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.kept = true
}

// isFinal says whether the queue gives up after this failure.
func (attempt JobAttempt) isFinal(err error) bool {
	if attempt.RetriesLeft <= 0 {
		return true
	}
	if attempt.NoRetry == nil || err == nil {
		return false
	}
	return attempt.NoRetry(err)
}

// fail records why the attempt failed, and whether the queue will retry it.
func (log *JobLog) fail(failure Fields, final bool) {
	log.mu.Lock()
	defer log.mu.Unlock()
	log.fields["error"] = failure
	log.failed = true
	if final {
		log.fields["final"] = true
		return
	}
	log.fields["retry"] = Fields{"retries_left": log.attempt.RetriesLeft}
}

// write prints the attempt's line. The job's own keys are set last.
func (log *JobLog) write(ctx context.Context) {
	log.mu.Lock()
	defer log.mu.Unlock()
	defer func() {
		_ = recover() // a logging failure must never affect the job
	}()
	attempt := log.attempt
	line := Fields{}
	for key, value := range log.fields {
		line[key] = value
	}
	line["flow"] = attempt.Flow
	line["queue"] = attempt.Queue
	line["job_id"] = attempt.JobID
	line["attempt"] = attempt.Attempt
	if attempt.RequestID != "" {
		line["request_id"] = attempt.RequestID
	}
	if attempt.QueueWaitMS != nil {
		line["queue_wait_ms"] = *attempt.QueueWaitMS
	}
	durationMS := time.Since(log.start).Milliseconds()
	line["duration_ms"] = durationMS
	_, hasError := log.fields["error"]
	reason := evaluateSampling(sampleInput{
		failed:     log.failed,
		durationMS: durationMS,
		slowMS:     JobSlowMS,
		hasError:   hasError,
		forced:     log.kept || attempt.Attempt > 1, // a success after a retry is always kept
	})
	if reason == reasonDropped {
		return
	}
	line["sample_reason"] = reason
	if rate, drawn := sampleRateFor(reason, false); drawn {
		line["sample_rate"] = rate
	}
	level := levelFor(levelInput{failed: log.failed, durationMS: durationMS, slowMS: JobSlowMS, hasError: hasError})
	emit(ctx, level, redact(line).(Fields))
}

// RunJob runs one attempt of a job with its own line, and returns the job's error for
// the queue. Inside work, ctx carries the job's log and the enqueuing request's id, so
// services use qlog.Add, Capture and KeepLine as they do in requests. A panic is
// logged, then re-panicked for the queue's own recovery.
func RunJob(ctx context.Context, attempt JobAttempt, work func(ctx context.Context) error) error {
	log := &JobLog{attempt: attempt, start: time.Now(), fields: Fields{}}
	ctx = context.WithValue(ctx, logKey{}, log)
	if attempt.RequestID != "" {
		ctx = context.WithValue(ctx, requestIDKey{}, attempt.RequestID)
	}
	defer func() {
		recovered := recover()
		if recovered == nil {
			return
		}
		log.fail(panicFields(recovered, debug.Stack()), attempt.isFinal(nil))
		log.write(ctx)
		panic(recovered)
	}()
	err := work(ctx)
	if err != nil {
		log.fail(errorFields(err), attempt.isFinal(err))
	}
	log.write(ctx)
	return err
}
```

- **`NoRetry`** is set by the queue workers phase for errors the queue never retries,
  so their line says `final` even with retries left.
- **A panic** gets its line, then is re-panicked: asynq and River recover a panicking
  handler themselves and count it as a failed attempt.
- **The request id** goes into the job's `ctx`, so a call from the job to another of our
  services sends it, and the job's lines share it with the request.

Its test (`job_event_test.go`):

```go
package qlog

import (
	"context"
	"errors"
	"testing"
)

var errNotRetryable = errors.New("not retryable")

func runAttempt(t *testing.T, attempt JobAttempt, work func(ctx context.Context) error) map[string]any {
	t.Helper()
	buffer := captureLines(t)
	_ = RunJob(context.Background(), attempt, work)
	return linesOf(t, buffer)[0]
}

var sendReceipt = JobAttempt{Flow: "send_receipt", Queue: "emails", JobID: "j1", Attempt: 1, RetriesLeft: 2, RequestID: "req_1"}

func TestASuccessfulAttemptHasItsJobFieldsAndBreadcrumbs(t *testing.T) {
	line := runAttempt(t, sendReceipt, func(ctx context.Context) error {
		Add(ctx, "receipt", Fields{"order_id": "o1"})
		if RequestIDOf(ctx) != "req_1" {
			t.Error("the request id is not in the job's context")
		}
		return nil
	})
	if line["flow"] != "send_receipt" || line["queue"] != "emails" || line["job_id"] != "j1" || line["attempt"] != float64(1) || line["request_id"] != "req_1" || line["level"] != "info" {
		t.Fatalf("line: %v", line)
	}
	if line["receipt"].(map[string]any)["order_id"] != "o1" {
		t.Fatalf("breadcrumbs: %v", line)
	}
}

func TestAFailureWithRetriesLeftSaysRetry(t *testing.T) {
	line := runAttempt(t, sendReceipt, func(ctx context.Context) error { return errors.New("smtp down") })
	if line["level"] != "error" || line["retry"].(map[string]any)["retries_left"] != float64(2) || line["final"] != nil {
		t.Fatalf("line: %v", line)
	}
}

func TestTheLastFailureIsFinal(t *testing.T) {
	last := sendReceipt
	last.Attempt, last.RetriesLeft = 3, 0
	line := runAttempt(t, last, func(ctx context.Context) error { return errors.New("smtp down") })
	if line["final"] != true || line["retry"] != nil {
		t.Fatalf("line: %v", line)
	}
}

func TestAnErrorTheQueueWontRetryIsFinal(t *testing.T) {
	attempt := sendReceipt
	attempt.NoRetry = func(err error) bool { return errors.Is(err, errNotRetryable) }
	line := runAttempt(t, attempt, func(ctx context.Context) error { return errNotRetryable })
	if line["final"] != true {
		t.Fatalf("line: %v", line)
	}
}

func TestAPanicIsLoggedThenRepanicked(t *testing.T) {
	buffer := captureLines(t)
	defer func() {
		if recover() == nil {
			t.Fatal("the panic was swallowed")
		}
		line := linesOf(t, buffer)[0]
		if line["level"] != "error" || line["error"].(map[string]any)["message"] != "boom" {
			t.Fatalf("line: %v", line)
		}
	}()
	_ = RunJob(context.Background(), sendReceipt, func(ctx context.Context) error { panic("boom") })
}
```

Write a **Jobs** section in `docs/logging.md`: the queue, each job's flow, its retry
settings, and the slow threshold.

## Done when
- `go test` passes for the logging package.
- A job run through `qlog.RunJob` in a test or a small command prints one line per
  attempt: a success, a failure with `retry`, a last failure with `final`, each with
  `flow`, `queue`, `job_id`, `attempt` and the enqueuing request's `request_id`.
- Request lines are unchanged.
Stop. Show the diff and the lines.

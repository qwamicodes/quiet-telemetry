# quiet · chi · Queue workers

Follow the style rules and run order in `SKILL.md`. Tested on Go 1.24–1.26 with asynq 0.26
(Redis 7) and River 0.30–0.51 (Postgres 16).

## Goal
Every attempt of every queued job goes through `qlog.RunJob` (the job event phase), once,
in one place: a middleware on the worker, not code in each handler. Jobs enqueued from a
request carry its `request_id`, so the request's line and its jobs' lines share it.

Not in this phase: scheduled runs, request/response bodies.

## Step 1 — Look first
Read the Jobs section of `docs/logging.md`. If the jobs answer is "none" or only
scheduled runs, this phase is skipped: say so and stop. Otherwise list (file:line):
- where the worker is built (`asynq.NewServer` and its `ServeMux`; `river.NewClient`
  with `Workers`), and any middleware already on it;
- every place a job is enqueued (`client.Enqueue…`, `riverClient.Insert…`);
- the worker's own logging (asynq's `LogLevel` or `Logger`, River's `Logger`).
Stop.

## Step 2 — The worker middleware
Add the file for the queue in use to the logging package. Only that one: each imports
its queue's package. The job kinds and their flows are a map, kept with the jobs
(Step 4).

**asynq.** The attempt comes from asynq's context (`GetRetryCount`, `GetMaxRetry`), and
the request id and enqueue time from the task's headers. asynq never retries
`SkipRetry` or `RevokeTask`, so those are final:

```go
package qlog

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/hibiken/asynq"
)

// enqueuedAtHeader is when the task was enqueued (Unix ms), for queue_wait_ms.
const enqueuedAtHeader = "enqueued_at"

// AsynqHeaders are the headers to enqueue a task with: the request's id (when there is
// one) and the enqueue time. asynq.NewTaskWithHeaders(type, payload, qlog.AsynqHeaders(ctx))
func AsynqHeaders(ctx context.Context) map[string]string {
	headers := map[string]string{enqueuedAtHeader: strconv.FormatInt(time.Now().UnixMilli(), 10)}
	id := RequestIDOf(ctx)
	if id != "" {
		headers[RequestIDHeader] = id
	}
	return headers
}

// flowOf is the task's flow from flows, or the task type when it has none.
func flowOf(flows map[string]string, taskType string) string {
	flow, found := flows[taskType]
	if !found {
		return taskType
	}
	return flow
}

// firstAttemptWaitMS is how long the task waited before its first try. Later tries also
// wait out the retry delay, so they report nothing.
func firstAttemptWaitMS(headers map[string]string, attempt int) *int64 {
	if attempt != 1 {
		return nil
	}
	enqueuedAt, err := strconv.ParseInt(headers[enqueuedAtHeader], 10, 64)
	if err != nil {
		return nil
	}
	wait := time.Now().UnixMilli() - enqueuedAt
	return &wait
}

// asynqNoRetry: asynq never retries these, whatever retries are left.
func asynqNoRetry(err error) bool {
	if errors.Is(err, asynq.SkipRetry) {
		return true
	}
	return errors.Is(err, asynq.RevokeTask)
}

func asynqAttempt(ctx context.Context, task *asynq.Task, flows map[string]string) JobAttempt {
	id, _ := asynq.GetTaskID(ctx)
	queue, _ := asynq.GetQueueName(ctx)
	retried, _ := asynq.GetRetryCount(ctx)
	maxRetry, _ := asynq.GetMaxRetry(ctx)
	headers := task.Headers()
	return JobAttempt{
		Flow:        flowOf(flows, task.Type()),
		Queue:       queue,
		JobID:       id,
		Attempt:     retried + 1,
		RetriesLeft: maxRetry - retried,
		QueueWaitMS: firstAttemptWaitMS(headers, retried+1),
		RequestID:   headers[RequestIDHeader],
		NoRetry:     asynqNoRetry,
	}
}

// AsynqJobs gives every task attempt its own line: mux.Use(qlog.AsynqJobs(flows)).
// flows maps each task type to its flow.
func AsynqJobs(flows map[string]string) asynq.MiddlewareFunc {
	return func(next asynq.Handler) asynq.Handler {
		return asynq.HandlerFunc(func(ctx context.Context, task *asynq.Task) error {
			attempt := asynqAttempt(ctx, task, flows)
			return RunJob(ctx, attempt, func(ctx context.Context) error {
				return next.ProcessTask(ctx, task)
			})
		})
	}
}
```

**River.** A global worker middleware. The attempt and its limit come from the job row;
the request id from its metadata. River never retries a cancelled job (`JobCancel`):

```go
package qlog

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

// RiverMetadata is the metadata to insert a job with, carrying the request's id:
// river.InsertOpts{Metadata: qlog.RiverMetadata(ctx)}. Nil outside a request.
func RiverMetadata(ctx context.Context) []byte {
	id := RequestIDOf(ctx)
	if id == "" {
		return nil
	}
	metadata, _ := json.Marshal(map[string]string{"request_id": id})
	return metadata
}

// requestIDFromMetadata reads the request id RiverMetadata stored ("" without one).
func requestIDFromMetadata(metadata []byte) string {
	var stored struct {
		RequestID string `json:"request_id"`
	}
	if err := json.Unmarshal(metadata, &stored); err != nil {
		return ""
	}
	return stored.RequestID
}

// riverWaitMS is how long the job waited before its first try.
func riverWaitMS(job *rivertype.JobRow) *int64 {
	if job.Attempt != 1 || job.AttemptedAt == nil {
		return nil
	}
	wait := job.AttemptedAt.Sub(job.ScheduledAt).Milliseconds()
	return &wait
}

// riverNoRetry: River never retries a cancelled job.
func riverNoRetry(err error) bool {
	var cancelled *rivertype.JobCancelError
	return errors.As(err, &cancelled)
}

// RiverJobs gives every job attempt its own line. Add it to the client's config:
// Middleware: []rivertype.Middleware{&qlog.RiverJobs{Flows: flows}}. Flows maps each
// job kind to its flow.
type RiverJobs struct {
	river.MiddlewareDefaults
	Flows map[string]string
}

func (jobs *RiverJobs) Work(ctx context.Context, job *rivertype.JobRow, doInner func(context.Context) error) error {
	attempt := JobAttempt{
		Flow:        flowOf(jobs.Flows, job.Kind),
		Queue:       job.Queue,
		JobID:       strconv.FormatInt(job.ID, 10),
		Attempt:     job.Attempt,
		RetriesLeft: job.MaxAttempts - job.Attempt,
		QueueWaitMS: riverWaitMS(job),
		RequestID:   requestIDFromMetadata(job.Metadata),
		NoRetry:     riverNoRetry,
	}
	return RunJob(ctx, attempt, doInner)
}
```

Its test, for the file you added (`asynq_jobs_test.go` or `river_jobs_test.go`):

```go
package qlog

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"testing"
	"time"

	"github.com/hibiken/asynq"
)

func TestAsynqHeadersCarryTheRequestID(t *testing.T) {
	ctx := context.WithValue(context.Background(), requestIDKey{}, "req_1")
	if AsynqHeaders(ctx)[RequestIDHeader] != "req_1" {
		t.Fatal("no request id")
	}
	if _, found := AsynqHeaders(context.Background())[RequestIDHeader]; found {
		t.Fatal("a request id outside a request")
	}
}

func TestFirstAttemptWaitMS(t *testing.T) {
	headers := map[string]string{enqueuedAtHeader: strconv.FormatInt(time.Now().Add(-time.Second).UnixMilli(), 10)}
	wait := firstAttemptWaitMS(headers, 1)
	if wait == nil || *wait < 1000 {
		t.Fatalf("wait: %v", wait)
	}
	if firstAttemptWaitMS(headers, 2) != nil || firstAttemptWaitMS(map[string]string{}, 1) != nil {
		t.Fatal("a wait on a retry or without the header")
	}
}

func TestAsynqNoRetry(t *testing.T) {
	if !asynqNoRetry(fmt.Errorf("bad input: %w", asynq.SkipRetry)) || asynqNoRetry(errors.New("timeout")) {
		t.Fatal("asynqNoRetry")
	}
}
```

```go
package qlog

import (
	"context"
	"errors"
	"testing"

	"github.com/riverqueue/river"
)

func TestRiverMetadataCarriesTheRequestID(t *testing.T) {
	ctx := context.WithValue(context.Background(), requestIDKey{}, "req_1")
	if requestIDFromMetadata(RiverMetadata(ctx)) != "req_1" {
		t.Fatal("no request id")
	}
	if RiverMetadata(context.Background()) != nil || requestIDFromMetadata(nil) != "" {
		t.Fatal("a request id outside a request")
	}
}

func TestRiverNoRetry(t *testing.T) {
	if !riverNoRetry(river.JobCancel(errors.New("gone"))) || riverNoRetry(errors.New("timeout")) {
		t.Fatal("riverNoRetry")
	}
}
```

## Step 3 — Enqueue with the request id
At every enqueue site from Step 1, pass the request's `ctx` so the job gets its id:

```go
// asynq
task := asynq.NewTaskWithHeaders(TypeSendReceipt, payload, qlog.AsynqHeaders(ctx))
_, err := queue.EnqueueContext(ctx, task)
```

```go
// River
_, err := riverClient.Insert(ctx, SendReceiptArgs{OrderID: order.ID}, &river.InsertOpts{Metadata: qlog.RiverMetadata(ctx)})
```

A job enqueued from another job gets the same `request_id`: `RunJob` put it in the
job's `ctx`. A job enqueued outside a request has none, and that's correct.

If the app already sets `InsertOpts.Metadata`, merge `request_id` into it instead of
replacing it.

## Step 4 — Register it
In the worker's setup, with the flow names from the Jobs section:

```go
// asynq
var taskFlows = map[string]string{
	TypeSendReceipt:  "send_receipt_email",
	TypeSettlePayout: "settle_dealer_payout",
}

mux := asynq.NewServeMux()
mux.Use(qlog.AsynqJobs(taskFlows))
mux.HandleFunc(TypeSendReceipt, handleSendReceipt)
```

```go
// River
var jobFlows = map[string]string{
	SendReceiptArgs{}.Kind(): "send_receipt_email",
}

riverClient, err := river.NewClient(riverpgxv5.New(pool), &river.Config{
	Workers:    workers,
	Queues:     map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: 10}},
	Middleware: []rivertype.Middleware{&qlog.RiverJobs{Flows: jobFlows}},
	Logger:     slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError})),
})
```

The queues' own logs:
- **River** writes its own text line for every failed attempt ("Job errored;
  retrying") to stdout by default. The job line already says it: give River a logger at
  `Error` level, as above, so only River's own failures print.
- **asynq** prints a recovered panic's stack to stderr at `ERROR`. The job line already
  records the panic (with its stack when `LogStack` is on). Leave it, or set
  `LogLevel: asynq.FatalLevel` to drop it, at the cost of asynq's other errors (a lost
  Redis connection).

River's `JobSnooze` returns an error to River without failing the job: its line shows
the snooze as an error with `retry`. If the app snoozes jobs, say so.

## Done when
- `go test` passes for the logging package.
- A request that enqueues jobs prints its line, and each job's attempts print theirs
  with the same `request_id`.
- A job that fails then succeeds shows `retry` on the failed attempt and
  `vital_operation_sampled` on the success; a job that always fails ends with `final`;
  a `SkipRetry` / `JobCancel` error is `final` on its first attempt; a panicking job is
  logged, and the queue retries it.
- A first attempt shows `queue_wait_ms`.
Stop. Show the diff and the lines.

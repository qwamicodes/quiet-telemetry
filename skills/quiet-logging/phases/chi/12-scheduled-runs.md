# quiet · chi · Scheduled runs

Follow the style rules and run order in `SKILL.md`. Tested on Go 1.24–1.26 and robfig/cron v3.

## Goal
Every run of a schedule writes one line, like a job attempt: what the run did
(`qlog.Add`), how it ended, and when it ran. A schedule's line uses the job event from
the job event phase:

| Field | What it says |
|---|---|
| `flow` | which schedule (`clean_temp_files`) |
| `queue` | `ScheduleQueue`, so quiet groups scheduled runs apart from queue jobs |
| `job_id` | this run: the flow and the time it started |
| `attempt` | always 1: a scheduled run isn't retried |
| `final: true` | on a failed run, since nothing retries it |

This phase covers schedules without a queue: a command run by cron, a systemd timer or
the platform's scheduler, and robfig/cron (or gocron) inside a process. asynq's
`Scheduler` and River's periodic jobs run through the queue's workers, so the queue
workers phase already covers them.

Not in this phase: request/response bodies.

## Step 1 — Look first
Skip this phase if the Layout's jobs answer has no scheduled runs, or is "none".
List (file:line) every scheduled run: the crontab, systemd timer or platform schedule
and the command it runs, or the robfig/cron entry; what it calls; and any logging
inside it or around it. Then propose a flow name for each, with the flow phase's
naming rules (`clean_temp_files`, `send_daily_report`).
Stop. The user reviews the names. Add them to the Flows section of `docs/logging.md`
(schedule, command or entry, flow).

## Step 2 — Choose
Ask the user to select one:

**Clean runs**: schedules run far less often than requests.
1. **Keep every run**: every run writes its line, so quiet shows when each one ran.
2. **Sample like other lines**: clean runs are kept at `SampleRate`; failed and slow
   runs are always kept.

Stop.

## Step 3 — Constants
Add to the constants file:

```go
// ScheduleQueue is the queue value on scheduled runs' lines.
const ScheduleQueue = "schedule"
```

## Step 4 — Scheduled run helper
Add a schedule file to the logging package:

```go
package qlog

import (
	"context"
	"fmt"
	"time"
)

// scheduledAttempt is one run of a schedule: never retried, so attempt 1 with none left.
func scheduledAttempt(flow string, startedAt time.Time) JobAttempt {
	return JobAttempt{
		Flow:        flow,
		Queue:       ScheduleQueue,
		JobID:       flow + "@" + startedAt.UTC().Format(time.RFC3339),
		Attempt:     1,
		RetriesLeft: 0,
	}
}

// RunScheduled runs one scheduled run with its own line, and returns its error. A
// panic is recorded on the line and returned as an error, so a command can exit 1 and
// an in-process scheduler keeps running.
func RunScheduled(ctx context.Context, flow string, work func(ctx context.Context) error) (err error) {
	defer func() {
		recovered := recover()
		if recovered == nil {
			return
		}
		err = fmt.Errorf("scheduled run %s panicked: %v", flow, recovered)
	}()
	return RunJob(ctx, scheduledAttempt(flow, time.Now()), func(ctx context.Context) error {
		KeepLine(ctx) // "keep every run"
		return work(ctx)
	})
}
```

Option 2 ("sample like other lines"): leave out the `KeepLine(ctx)` line.

A scheduled run doesn't re-panic: robfig/cron doesn't recover panics by default, so a
panicking run would take the whole process down. The panic is on the run's line and
comes back as an error instead.

Its test (`schedule_test.go`):

```go
package qlog

import (
	"context"
	"errors"
	"testing"
)

func TestAScheduledRunHasItsOwnLine(t *testing.T) {
	buffer := captureLines(t)
	random = func() float64 { return 0.999999 } // a clean run is kept anyway
	err := RunScheduled(context.Background(), "clean_temp_files", func(ctx context.Context) error {
		Add(ctx, "cleanup", Fields{"removed": 3})
		return nil
	})
	line := linesOf(t, buffer)[0]
	if err != nil || line["flow"] != "clean_temp_files" || line["queue"] != ScheduleQueue || line["attempt"] != float64(1) || line["sample_reason"] != reasonVital {
		t.Fatalf("err %v, line %v", err, line)
	}
}

func TestAFailedRunIsFinal(t *testing.T) {
	buffer := captureLines(t)
	err := RunScheduled(context.Background(), "send_daily_report", func(ctx context.Context) error {
		return errors.New("smtp down")
	})
	line := linesOf(t, buffer)[0]
	if err == nil || line["final"] != true || line["level"] != "error" {
		t.Fatalf("err %v, line %v", err, line)
	}
}

func TestAPanickingRunReturnsAnError(t *testing.T) {
	buffer := captureLines(t)
	err := RunScheduled(context.Background(), "send_daily_report", func(ctx context.Context) error {
		panic("template missing")
	})
	line := linesOf(t, buffer)[0]
	if err == nil || line["final"] != true || line["error"].(map[string]any)["message"] != "template missing" {
		t.Fatalf("err %v, line %v", err, line)
	}
}
```

## Step 5 — Use it
Wrap each scheduled run from Step 1 once, where it starts. Services it calls take the
`ctx` and use `qlog.Add` and `qlog.Capture` as in requests.

A command run by cron, a systemd timer or the platform's scheduler, exiting 1 when the
run fails so the scheduler sees it:

```go
func main() {
	if err := qlog.RunScheduled(context.Background(), "clean_temp_files", cleanTempFiles); err != nil {
		os.Exit(1)
	}
}
```

robfig/cron, inside a long-running process:

```go
schedules := cron.New()
_, err := schedules.AddFunc("0 3 * * *", func() {
	_ = qlog.RunScheduled(context.Background(), "send_daily_report", reports.SendDaily)
})
schedules.Start()
```

If the run already logs its own start and end ("cleanup started", "cleanup done"),
remove those lines: the run's line has both, with its duration.

## Done when
- `go test` passes for the logging package.
- A successful run prints one line with `flow`, `queue: "schedule"`, `attempt: 1` and
  its breadcrumbs; a failed run prints one line with `final: true`, and a command exits
  1.
- A panicking run under robfig/cron prints its line, and the process keeps running.
Stop. Show the diff and the lines.

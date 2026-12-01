# quiet · chi · Levels

Follow the style rules and run order in `SKILL.md`. Tested on chi 5.5 with Go 1.24–1.26.

## Goal
Each line's `level` says how the request went, so quiet can show failures first and
nobody has to read the status codes to find them.

The levels are the same in every project:

| Level | Meaning | Examples |
|---|---|---|
| `error` | The request didn't do what was asked | any 4xx or 5xx: 401, 404, 422, 500 |
| `warn` | It worked, but not cleanly | an error was handled with `qlog.Capture`, or it was slow |
| `info` | It worked cleanly | everything else |

A failure is always `error`, even if it was also slow. Noise from expected 4xx (bots
probing for pages, expired tokens) is handled by sampling, not by lowering the level.

Not in this phase: headers, redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
The levels are not a choice. Check that `SlowMS` is in the constants file (the layout
phase added it) and tell the user its value; they can change it there.
Stop.

## Step 2 — Level helper
Add a level file to the logging package. Every request line has a status, and below
400 an error on the line can only be one the request handled, so the helper
needs no separate "handled" flag:

```go
package qlog

import "log/slog"

// levelFor says how the request went:
//   - error: it didn't do what was asked (any 4xx or 5xx)
//   - warn:  it worked, but not cleanly (an error was handled, or it was slow)
//   - info:  it worked cleanly
//
// Below 400, an error on the line can only be one the request handled.
func levelFor(status int, durationMS int64, hasError bool) slog.Level {
	if status >= 400 {
		return slog.LevelError
	}
	if hasError {
		return slog.LevelWarn
	}
	if durationMS >= SlowMS {
		return slog.LevelWarn
	}
	return slog.LevelInfo
}
```

Its test (`level_test.go`):

```go
package qlog

import (
	"log/slog"
	"testing"
)

func TestLevelFor(t *testing.T) {
	cases := []struct {
		why        string
		status     int
		durationMS int64
		hasError   bool
		want       slog.Level
	}{
		{"clean success", 200, 5, false, slog.LevelInfo},
		{"redirect", 302, 5, false, slog.LevelInfo},
		{"slow (at threshold)", 200, SlowMS, false, slog.LevelWarn},
		{"handled error", 200, 5, true, slog.LevelWarn},
		{"not found", 404, 5, false, slog.LevelError},
		{"validation", 400, 5, true, slog.LevelError},
		{"failure wins over slow and handled", 402, SlowMS * 2, true, slog.LevelError},
		{"server error", 500, 5, true, slog.LevelError},
	}
	for _, each := range cases {
		got := levelFor(each.status, each.durationMS, each.hasError)
		if got != each.want {
			t.Errorf("%d %s: got %s, want %s", each.status, each.why, got, each.want)
		}
	}
}
```

## Step 3 — Use it in the request event
In `write`, the end of the method becomes:

```go
	durationMS := time.Since(log.start).Milliseconds()
	line["duration_ms"] = durationMS
	_, hasError := log.fields["error"]
	emit(ctx, levelFor(status, durationMS, hasError), line)
```

`emit` already takes the level. Nothing else in the file changes. Edit the existing
file to match; don't replace code the user added since.

## Done when
- `go test` passes for the logging package, and each line's level matches the table in
  the Goal.
- Show one line each for: a success (`info`), a slow success (`warn`), a handled error
  on a successful request (`warn`), an unknown route (`error`), a rejected input
  (`error`), a wrong method (`error`) and a panic (`error`).
Stop. Show the diff and the lines.

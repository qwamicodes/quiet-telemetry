# quiet · Gin · Goals

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26.

## Goal
Write down what "good" means for the flows that matter, and make the logging honour it.
A goal is per flow (SLO):

| Kind | Example | What the logging does |
|---|---|---|
| Speed | 99.9% of `create_order` finish under 500 ms, over 30 days | a line slower than 500 ms is `warn` and always kept (`slow_request`) |
| Success | 99.5% of `create_order` succeed, over 30 days | nothing new: failures are already `error` and always kept |

A speed goal replaces `SlowMS` (jobs: `JobSlowMS`) for its flow only. Flows without a
goal keep the thresholds they have.

This phase adds no new field to the lines. The goals live in the Goals section of
`docs/logging.md`, next to the flows they belong to.

## Step 1 — Look first
List:
- the flows from the Flows section of `docs/logging.md`, requests and jobs apart;
- `SlowMS` and `JobSlowMS` from the constants file;
- any targets the codebase or its docs already state (SLAs, "must answer in 1 s",
  alert thresholds), file:line.
Stop.

## Step 2 — Choose
Ask the user to select, for each flow: **no goal**, **speed**, **success**, or **both**.

For each speed goal:
- the threshold in ms (the user types it; no suggested value);
- the share: 99% · 99.5% · 99.9% · 99.99%.

For each success goal, the share: 99% · 99.5% · 99.9% · 99.99%.

For all goals:

**Window**: 7 days · 28 days · 30 days.

**What counts as success**:
1. **No server error**: a request fails on a 5xx, a job on a final failure. A 4xx is
   the caller's mistake and doesn't count against the goal.
2. **No error at all**: any 4xx or 5xx fails the request; any failed attempt fails the job.

**Counting**: sampling drops clean successes, so quiet would count fewer successes than
happened and the share would look worse than it is.
1. **Keep every line of a flow with a goal**: exact counts; more lines for those flows.
2. **Sample like other lines**: fewer lines; the share in quiet is not exact.

Stop.

## Step 3 — Constants
Add to the constants file, with the selected values:

```go
// FlowGoalMS are speed goals: a line of this flow slower than its goal is warn and
// always kept. Other flows use SlowMS (jobs: JobSlowMS).
var FlowGoalMS = map[string]int64{
	"create_order": 500,
}

// GoalFlows are every flow with a goal (speed or success): each of its lines is kept,
// so quiet counts them all. "Keep every line" only.
var GoalFlows = []string{"create_order", "pay_order"}
```

## Step 4 — Goals helper
Add a goals file to the logging package:

```go
package qlog

import "slices"

// slowMSFor is the flow's speed goal in ms, or fallback when it has none (SlowMS for
// requests, JobSlowMS for jobs).
func slowMSFor(flow string, fallback int64) int64 {
	goal, found := FlowGoalMS[flow]
	if !found {
		return fallback
	}
	return goal
}

// hasGoal says whether the flow has a goal. Its lines are always kept, so quiet can
// count every one.
func hasGoal(flow string) bool {
	return slices.Contains(GoalFlows, flow)
}
```

Its test (`goals_test.go`):

```go
package qlog

import "testing"

func TestAFlowWithASpeedGoalUsesItsThreshold(t *testing.T) {
	for flow, goal := range FlowGoalMS {
		if slowMSFor(flow, SlowMS) != goal {
			t.Errorf("%s: got %d, want %d", flow, slowMSFor(flow, SlowMS), goal)
		}
	}
}

func TestAnyOtherFlowOrNoneUsesTheFallback(t *testing.T) {
	if slowMSFor("no_goal_here", SlowMS) != SlowMS || slowMSFor("", SlowMS) != SlowMS {
		t.Fatal("no fallback")
	}
}

func TestOnlyFlowsInGoalFlowsHaveAGoal(t *testing.T) {
	if !hasGoal(GoalFlows[0]) || hasGoal("no_goal_here") || hasGoal("") {
		t.Fatal("hasGoal")
	}
}
```

## Step 5 — Use it where lines are written
`levelFor` and `evaluateSampling` already take `slowMS` (the job event phase added it).
In the request event's `write`, after `routed`:

```go
	flow, _ := log.fields["flow"].(string)
	slowMS := slowMSFor(flow, SlowMS)
	if hasGoal(flow) {
		log.kept = true
	}
```

and pass `slowMS: slowMS` (instead of `SlowMS`) to both `evaluateSampling` and
`levelFor`.

In the job event's `write`, after `hasError`, the same with the attempt's flow:

```go
	slowMS := slowMSFor(attempt.Flow, JobSlowMS)
	if hasGoal(attempt.Flow) {
		log.kept = true
	}
```

and pass `slowMS: slowMS` (instead of `JobSlowMS`) to both helpers.

Keep everything else in `write` as it is. Leave out what wasn't selected:
- "Sample like other lines": no `GoalFlows`, no `hasGoal` and no `if hasGoal…` blocks.
- No speed goals at all: no `FlowGoalMS` and no `slowMSFor`; pass `SlowMS` and
  `JobSlowMS` as before.
- The sampling phase chose "none always kept", so there is no `kept` field: pass
  `forced: hasGoal(flow)` instead (jobs: `hasGoal(attempt.Flow)`).

## Step 6 — Write the goals down
Add a **Goals** section to `docs/logging.md`:

```md
## Goals
Success means: no server error (5xx; jobs: final failure). Counting: every line of these flows is kept.

| Flow | Speed | Success | Window |
|---|---|---|---|
| create_order | 99.9% under 500 ms | 99.5% | 30 days |
| pay_order | — | 99.9% | 30 days |
```

The thresholds in the table and in `FlowGoalMS` must match: change both together.

## Done when
- `go test` passes for the logging package.
- With `SampleRate` set to `0` for the check (put it back after): a clean request to a
  flow with a goal prints a line every time (`vital_operation_sampled`); a clean
  request to a flow without one prints nothing.
- A request slower than its flow's goal, but faster than `SlowMS`, prints `warn` with
  `slow_request` (set its goal to `0` for the check, then put it back).
- The verification script still reports 0 problems.
Stop. Show the diff, the Goals section and one line of each kind.

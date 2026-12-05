# quiet · Django · Goals

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
Write down what "good" means for the flows that matter, and make the logging honour it.
A goal is per flow (SLO):

| Kind | Example | What the logging does |
|---|---|---|
| Speed | 99.9% of `create_order` finish under 500 ms, over 30 days | a line slower than 500 ms is `warn` and always kept (`slow_request`) |
| Success | 99.5% of `create_order` succeed, over 30 days | nothing new: failures are already `error` and always kept |

A speed goal replaces `SLOW_MS` (jobs: `JOB_SLOW_MS`) for its flow only. Flows without a
goal keep the thresholds they have.

This phase adds no new field to the lines. The goals live in the Goals section of
`docs/logging.md`, next to the flows they belong to.

## Step 1 — Look first
List:
- the flows from the Flows section of `docs/logging.md`, requests and jobs apart;
- `SLOW_MS` and `JOB_SLOW_MS` from the constants file;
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
Add to the constants module, with the selected values:

```python
# Speed goals: a line of this flow slower than its goal is `warn` and always kept.
# Other flows use SLOW_MS (jobs: JOB_SLOW_MS).
FLOW_GOAL_MS: dict[str, int] = {
    "create_order": 500,
}

# Every flow with a goal (speed or success): each of its lines is kept, so quiet
# counts them all. "Keep every line" only.
GOAL_FLOWS: list[str] = ["create_order", "pay_order"]
```

## Step 4 — Goals helper
Add a goals module next to the level module:

```python
from <constants module> import FLOW_GOAL_MS, GOAL_FLOWS


def slow_ms_for(flow: object, fallback: int) -> int:
    """The flow's speed goal in ms, or `fallback` when it has none (SLOW_MS for requests, JOB_SLOW_MS for jobs)."""
    if not isinstance(flow, str):
        return fallback
    if flow not in FLOW_GOAL_MS:
        return fallback
    return FLOW_GOAL_MS[flow]


def has_goal(flow: object) -> bool:
    """Does this flow have a goal? Its lines are always kept, so quiet can count every one."""
    if not isinstance(flow, str):
        return False
    return flow in GOAL_FLOWS
```

Its test, next to it:

```python
from <constants module> import FLOW_GOAL_MS, GOAL_FLOWS, SLOW_MS
from <goals module> import has_goal, slow_ms_for

GOAL_FLOW = next(iter(FLOW_GOAL_MS))


def test_a_flow_with_a_speed_goal_uses_its_threshold():
    assert slow_ms_for(GOAL_FLOW, SLOW_MS) == FLOW_GOAL_MS[GOAL_FLOW]


def test_any_other_flow_or_none_uses_the_fallback():
    assert slow_ms_for("no_goal_here", SLOW_MS) == SLOW_MS
    assert slow_ms_for(None, SLOW_MS) == SLOW_MS


def test_only_flows_in_goal_flows_have_a_goal():
    assert has_goal(GOAL_FLOWS[0])
    assert not has_goal("no_goal_here")
    assert not has_goal(None)
```

## Step 5 — Use it where lines are written
`level_for` and `evaluate_sampling` already take `slow_ms` (the job event phase added
it). Only the start of `write` changes. In the request event module, import `SLOW_MS`,
`slow_ms_for` and `has_goal`, then:

```python
            duration_ms = round((time.perf_counter() - self._start) * 1000)
            flow = self._fields.get("flow")
            slow_ms = slow_ms_for(flow, SLOW_MS)
            if has_goal(flow):
                self._kept = True
            level = level_for(status, duration_ms, self._handled, slow_ms=slow_ms)
            unmatched = status == 404 and "route" not in matched
            sample_reason = evaluate_sampling(
                status, duration_ms,
                has_error="error" in self._fields,
                unmatched=unmatched,
                forced=self._kept,
                slow_ms=slow_ms,
            )
```

In the job event module, the same, with the attempt's flow and `JOB_SLOW_MS`:

```python
            slow_ms = slow_ms_for(attempt.flow, JOB_SLOW_MS)
            if has_goal(attempt.flow):
                self._kept = True
            level = level_for(None, duration_ms, self._handled, failed=self._failed, slow_ms=slow_ms)
            sample_reason = evaluate_sampling(
                None, duration_ms,
                has_error="error" in self._fields,
                unmatched=False,
                forced=self._kept or attempt.attempt > 1,  # a success after a retry is always kept
                slow_ms=slow_ms,
            )
```

Keep everything else in `write` as it is. Leave out what wasn't selected:
- "Sample like other lines": no `GOAL_FLOWS`, no `has_goal` and no `if has_goal…` lines.
- No speed goals at all: no `FLOW_GOAL_MS` and no `slow_ms_for`; pass `slow_ms` as before.
- The sampling phase chose "none always kept", so there is no `_kept` flag: pass
  `forced=has_goal(flow)` instead (jobs: `has_goal(attempt.flow)`).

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

The thresholds in the table and in `FLOW_GOAL_MS` must match: change both together.

## Done when
- The goals test passes, and the earlier level, sampling and job tests still pass.
- With `SAMPLE_RATE` set to `0.0` for the check (put it back after): a clean request to a
  flow with a goal prints a line every time (`vital_operation_sampled`); a clean
  request to a flow without one prints nothing.
- A request slower than its flow's goal, but faster than `SLOW_MS`, prints `warn` with
  `slow_request` (set its goal to `0` for the check, then put it back).
- The verification script still reports 0 problems.
Stop. Show the diff, the Goals section and one line of each kind.

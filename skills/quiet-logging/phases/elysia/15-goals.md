# quiet · Elysia · Goals

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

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
Add to the constants file, with the selected values:

```ts
/** Speed goals: a line of this flow slower than its goal is `warn` and always kept. Other flows use SLOW_MS (jobs: JOB_SLOW_MS). */
export const FLOW_GOAL_MS: Record<string, number> = {
  create_order: 500,
}

/** Every flow with a goal (speed or success): each of its lines is kept, so quiet counts them all. "Keep every line" only. */
export const GOAL_FLOWS: string[] = ['create_order', 'pay_order']
```

## Step 4 — Goals helper
Add a goals file next to the level file:

```ts
import { FLOW_GOAL_MS, GOAL_FLOWS } from '<constants path>'

/** The flow's speed goal in ms, or `fallback` when it has none (SLOW_MS for requests, JOB_SLOW_MS for jobs). */
export function slowMsFor(flow: unknown, fallback: number): number {
  if (typeof flow !== 'string') return fallback
  const goal = FLOW_GOAL_MS[flow]
  if (goal === undefined) return fallback
  return goal
}

/** Does this flow have a goal? Its lines are always kept, so quiet can count every one. */
export function hasGoal(flow: unknown): boolean {
  if (typeof flow !== 'string') return false
  return GOAL_FLOWS.includes(flow)
}
```

Its test, next to it:

```ts
import { expect, test } from 'bun:test'
import { FLOW_GOAL_MS, GOAL_FLOWS, SLOW_MS } from '<constants path>'
import { hasGoal, slowMsFor } from '<goals path>'

const [goalFlow] = Object.keys(FLOW_GOAL_MS)

test("a flow with a speed goal uses the goal's threshold", () => {
  expect(slowMsFor(goalFlow, SLOW_MS)).toBe(FLOW_GOAL_MS[goalFlow])
})

test('any other flow, or none, uses the fallback', () => {
  expect(slowMsFor('no_goal_here', SLOW_MS)).toBe(SLOW_MS)
  expect(slowMsFor(undefined, SLOW_MS)).toBe(SLOW_MS)
})

test('only flows listed in GOAL_FLOWS have a goal', () => {
  expect(hasGoal(GOAL_FLOWS[0])).toBe(true)
  expect(hasGoal('no_goal_here')).toBe(false)
  expect(hasGoal(undefined)).toBe(false)
})
```

## Step 5 — Use it where lines are written
`levelFor` and `evaluateSampling` already take `slowMs` (the job event phase added it).
Only the start of `write` changes. In the request event file, import `SLOW_MS`,
`slowMsFor` and `hasGoal`, then:

```ts
        const duration_ms = Math.round(performance.now() - start)
        const slowMs = slowMsFor(fields.flow, SLOW_MS)
        if (hasGoal(fields.flow)) kept = true
        const level = levelFor({ status, durationMs: duration_ms, handledError: handled, slowMs })
        const unmatched = status === 404 && client.route === undefined
        const sample_reason = evaluateSampling({
          status,
          durationMs: duration_ms,
          hasError: 'error' in fields,
          unmatched,
          forced: kept,
          slowMs,
        })
```

In the job event file, the same, with the job's flow and `JOB_SLOW_MS`:

```ts
        const slowMs = slowMsFor(job.flow, JOB_SLOW_MS)
        if (hasGoal(job.flow)) kept = true
        const level = levelFor({ failed, durationMs: duration_ms, handledError: handled, slowMs })
        const sample_reason = evaluateSampling({
          durationMs: duration_ms,
          hasError: 'error' in fields,
          unmatched: false,
          forced: kept || job.attempt > 1, // a success after a retry is always kept
          slowMs,
        })
```

Keep everything else in `write` as it is. Leave out what wasn't selected:
- "Sample like other lines": no `GOAL_FLOWS`, no `hasGoal` and no `if (hasGoal…)` line.
- No speed goals at all: no `FLOW_GOAL_MS` and no `slowMsFor`; pass `slowMs` as before.
- The sampling phase chose "none always kept", so there is no `kept` flag: pass
  `forced: hasGoal(fields.flow)` instead (jobs: `hasGoal(job.flow)`).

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
- With `SAMPLE_RATE` set to `0` for the check (put it back after): a clean request to a
  flow with a goal prints a line every time (`vital_operation_sampled`); a clean
  request to a flow without one prints nothing.
- A request slower than its flow's goal, but faster than `SLOW_MS`, prints `warn` with
  `slow_request` (set its goal to `0` for the check, then put it back).
- The verification script still reports 0 problems.
Stop. Show the diff, the Goals section and one line of each kind.

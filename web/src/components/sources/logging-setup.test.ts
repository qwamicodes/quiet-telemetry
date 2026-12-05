import { describe, expect, it } from 'vitest'
import { seenOnLines } from '@/components/sources/logging-setup'
import type { DetectedField } from '@/gen'

const f = (key: string, sample: string, coverage = 1): DetectedField => ({ key, kind: 'str', coverage, sample })

describe('seenOnLines: Logging setup reads what the source writes', () => {
  it('reads the runtime from error stacks, else Go error type names', () => {
    expect(seenOnLines([f('error.stack', 'goroutine 11 [running]:\nmain.main()\n\t/app/main.go:75')]).stack?.id).toBe(
      'go',
    )
    expect(seenOnLines([f('error.name', 'errors.errorString')]).stack?.id).toBe('go')
    expect(
      seenOnLines([f('error.stack', 'Traceback (most recent call last):\n  File "/app/orders.py", line 4')]).stack?.id,
    ).toBe('python')
    expect(seenOnLines([f('error.stack', 'Error: x\n    at handler (/app/src/orders.ts:12:5)')]).stack?.id).toBe('node')
    expect(seenOnLines([f('error.name', 'TypeError')]).stack).toBeUndefined()
    expect(seenOnLines(undefined).stack).toBeUndefined()
  })

  it('reads captured bodies, not the body_capture marker', () => {
    const seen = seenOnLines([
      f('response.body.id', 'ord_1', 0.36),
      f('response.body', '[{"id":"o1"}]', 0.1),
      f('request.body_capture', 'disabled', 1),
    ])
    expect(seen.responseBody).toBe(0.36)
    expect(seen.requestBody).toBe(0)
  })
})

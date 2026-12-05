import { beforeEach, describe, expect, it } from 'vitest'
import { bootHold } from './boot'

describe('bootHold', () => {
  beforeEach(() => sessionStorage.clear())

  it('holds the first load of a session, not reloads', () => {
    expect(bootHold()).toBe(3000)
    expect(bootHold()).toBe(0)
  })
})

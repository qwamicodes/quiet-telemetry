import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { isCommonPassword, PasswordChecklist, passwordRules } from '@/components/auth/password-checklist'

describe('password checklist (soft · option 3)', () => {
  it('flags common and patterned passwords', () => {
    expect(isCommonPassword('password1234')).toBe(true)
    expect(isCommonPassword('aaaaaaaaaaaa')).toBe(true)
    expect(isCommonPassword('123456789012')).toBe(true)
    expect(isCommonPassword('river-lantern-73')).toBe(false)
  })

  it('ticks each rule as the fields fill in', () => {
    expect(passwordRules('', '', '').ready).toBe(false)
    const short = passwordRules('old-secret-pw', 'river-lan', '')
    expect(short.long).toBe('todo')
    expect(short.match).toBe('idle')
    const same = passwordRules('river-lantern-73', 'river-lantern-73', 'river-lantern-73')
    expect(same.different).toBe('fail')
    expect(same.ready).toBe(false)
    expect(passwordRules('old', 'river-lantern-73', 'river-x').match).toBe('fail')
    expect(passwordRules('old', 'river-lantern-73', 'river').match).toBe('todo')
    const ok = passwordRules('old-secret-pw', 'river-lantern-73', 'river-lantern-73')
    expect(ok.ready).toBe(true)
    expect(ok.left).toBe(0)
  })

  it('says what is left and how many characters are missing', () => {
    render(<PasswordChecklist rules={passwordRules('old-secret-pw', 'river-l', '')} length={7} />)
    const list = screen.getByRole('region', { name: 'Password rules' })
    expect(list).toHaveTextContent('2 left')
    expect(within(list).getByText(/5 more/)).toBeInTheDocument()
  })
})

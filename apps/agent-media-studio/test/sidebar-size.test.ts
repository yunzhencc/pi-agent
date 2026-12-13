import { describe, expect, it } from 'vitest'
import { clampSidebarWidth } from '../src/pages/studio/model/use-conversation-sidebar-size'

describe('conversation sidebar sizing', () => {
  it.each([
    [541, 200],
    [760, 200],
    [761, 201],
    [900, 340],
    [959, 399],
    [960, 400],
    [1440, 400],
  ])('limits the drag at viewport width %i', (viewport, maximum) => {
    expect(clampSidebarWidth(0, viewport)).toBe(200)
    expect(clampSidebarWidth(500, viewport)).toBe(maximum)
    expect(clampSidebarWidth(240, viewport)).toBe(Math.min(240, maximum))
  })

  it('rounds the pointer position to a CSS pixel', () => {
    expect(clampSidebarWidth(240.6, 960)).toBe(241)
  })
})

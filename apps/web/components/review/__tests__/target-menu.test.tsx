import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TargetMenu, TargetStatus } from '../target-menu'

it.each([
  [54.4, 600, '9:06 left'],
  [72.4, 60, '0:12 over'],
  [60.4, 60, '0:01 over'],
  [60, 60, '0:00 left'],
])('shows how a %ss clip compares with a target of %ss', (after, target, text) => {
  const { container } = render(<TargetStatus after={after} target={target} />)
  expect(container.textContent).toBe(text)
})

it('saves a typed target on Enter and ignores one it cannot read', () => {
  const onChange = vi.fn()
  render(
    <DropdownMenu.Root open>
      <DropdownMenu.Trigger />
      <DropdownMenu.Content>
        <TargetMenu after={54} target={null} onChange={onChange} />
      </DropdownMenu.Content>
    </DropdownMenu.Root>,
  )
  const input = screen.getByLabelText('Custom target length')

  fireEvent.change(input, { target: { value: 'soon' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onChange).not.toHaveBeenCalled()

  fireEvent.change(input, { target: { value: '1:05' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onChange).toHaveBeenCalledWith(65)
})

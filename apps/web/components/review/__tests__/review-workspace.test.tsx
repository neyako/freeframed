import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ReviewWorkspace } from '../review-workspace'

function swipe(target: HTMLElement, dy: number, cancel = false, dx = 0) {
  const touch = { pointerType: 'touch', pointerId: 1, isPrimary: true, clientY: 100, clientX: 100 }
  fireEvent.pointerDown(target, touch)
  const end = { ...touch, clientY: touch.clientY + dy, clientX: touch.clientX + dx }
  fireEvent.pointerMove(target, end)
  if (cancel) fireEvent.pointerCancel(target, end)
  else fireEvent.pointerUp(target, end)
}

it('swipes the discussion closed and open without losing the draft or intercepting scrolling', () => {
  render(
    <ReviewWorkspace
      count={1}
      discussion={() => (
        <>
          <h2 className="discussion-heading">Comments</h2>
          <p>First note</p>
        </>
      )}
      composer={<textarea aria-label="Comment" />}
    >
      <video />
    </ReviewWorkspace>,
  )

  const heading = screen.getByRole('heading')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this shot' } })

  swipe(screen.getByText('First note'), 80)
  swipe(heading, 12)
  swipe(heading, 80, true)
  expect(heading).toBeVisible()

  swipe(heading, 80)
  expect(heading).not.toBeVisible()
  swipe(screen.getByRole('button', { name: 'Comments (1)' }), -80)
  expect(screen.getByRole('textbox')).toHaveValue('Keep this shot')

  screen.getByRole('complementary').style.setProperty('--side', '1')
  swipe(heading, 80)
  expect(heading).toBeVisible()
  swipe(heading, 0, false, 80)
  expect(heading).not.toBeVisible()
})

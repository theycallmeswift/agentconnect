// The post that stands for a long answer.
import { describe, expect, it, vi } from 'vitest'
import { MAX_SUMMARY_CHARS, summarizeAnswer } from '../src/session/answer-summary.js'

const OPENING = '**Weekly digest**\n\nA short week.'
const ANSWER = `${OPENING}\n\nItem 1`
const LONG_TEXT = 'word '.repeat(MAX_SUMMARY_CHARS)

const passReturning = (output: string, stopReason = 'end_turn') => vi.fn(async () => ({ output, stopReason }))

describe('summarizeAnswer', () => {
  it.each([
    { given: 'a summary', runPass: passReturning(' Two items need you. '), expected: 'Two items need you.' },
    { given: 'a blank summary', runPass: passReturning(' \n'), expected: OPENING },
    { given: 'a summary too long to post', runPass: passReturning(LONG_TEXT), expected: OPENING },
    { given: 'a summary cut short', runPass: passReturning('Two items', 'cancelled'), expected: OPENING }
  ])('given $given, posts the summary or the opening', async ({ runPass, expected }) => {
    expect(await summarizeAnswer(ANSWER, runPass, () => {})).toBe(expected)
  })

  it('posts the opening and warns when the model call fails', async () => {
    const warn = vi.fn()
    const runPass = vi.fn().mockRejectedValue(new Error('no read-only mode'))

    const post = await summarizeAnswer(ANSWER, runPass, warn)

    expect(post).toBe(OPENING)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no read-only mode'))
  })

  it('cuts an opening paragraph that is itself too long', async () => {
    const post = await summarizeAnswer(LONG_TEXT, passReturning(''), () => {})

    expect(post).toHaveLength(MAX_SUMMARY_CHARS)
    expect(post.endsWith('…')).toBe(true)
  })
})

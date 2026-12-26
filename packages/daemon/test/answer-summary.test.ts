// The post that stands for a long answer.
import { describe, expect, it } from 'vitest'
import { MAX_POSTED_ANSWER_CHARS, answerPost } from '../src/session/answer-summary.js'

const OPENING = '**Weekly digest**\n\nA short week.'
const LONG_TEXT = 'word '.repeat(MAX_POSTED_ANSWER_CHARS)

describe('answerPost', () => {
  it.each([
    { given: 'a summary', summary: ' Two items need you. ', expected: 'Two items need you.' },
    { given: 'no summary', summary: undefined, expected: OPENING },
    { given: 'a blank summary', summary: ' \n', expected: OPENING },
    { given: 'a summary too long to post', summary: LONG_TEXT, expected: OPENING }
  ])('given $given, posts the summary or the opening', ({ summary, expected }) => {
    expect(answerPost(`${OPENING}\n\nItem 1`, summary)).toBe(expected)
  })

  it('cuts an opening paragraph that is itself too long', () => {
    const post = answerPost(LONG_TEXT)

    expect(post).toHaveLength(MAX_POSTED_ANSWER_CHARS)
    expect(post.endsWith('…')).toBe(true)
  })
})

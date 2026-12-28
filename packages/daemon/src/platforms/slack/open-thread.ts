// A turn in a reserved thread posts nothing until it has something to show; that post opens the thread.
import { flattenUnsafeLinks } from '../../messages/agent-links.js'
import type { WorkspaceFileLinkResolver } from '../../messages/workspace-file-links.js'
import { MAX_POSTED_ANSWER_CHARS } from '../../session/answer-summary.js'
import type { SlackConnection } from '../../slack/connection.js'
import { splitIntoSections } from '../../slack/formatter.js'
import { postSlackReply, type SlackTurn, type SlackTurnHost, type SlackTurnState } from './turn-output.js'

/** Post `answer` as the thread's root, or its summary with the whole answer under it when it is long; without one, the last text the turn wrote. */
export async function openSlackThread<TTurn extends SlackTurn>(
  host: SlackTurnHost<TTurn>,
  turn: TTurn & { resolveFileLink?: WorkspaceFileLinkResolver },
  state: SlackTurnState,
  summarize: (answer: string) => Promise<string>,
  answer?: string
): Promise<void> {
  const conn = turn.conn as SlackConnection | undefined
  if (!conn?.awaitsRoot?.(turn.plan.channel, turn.plan.thread)) return

  const flatten = (markdown: string) => flattenUnsafeLinks(markdown, { resolveFileLink: turn.resolveFileLink })
  const text = answer ? flatten(answer) : (state.heldPost ?? '')
  const summary = text.length > MAX_POSTED_ANSWER_CHARS ? [flatten(await summarize(text))] : []
  const sections = splitIntoSections(text, undefined, turn.plan.protectedAddresses).filter((section) => section.trim())
  const messages = [...summary, ...sections]

  for (const [index, message] of messages.entries()) {
    const last = index === messages.length - 1
    // Only the last message carries the footer: taking it back off the root would mark the post edited.
    await postSlackReply(host, conn, turn, state, message, last, last)
  }
}

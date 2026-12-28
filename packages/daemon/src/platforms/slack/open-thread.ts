// A turn in a reserved thread posts nothing until it has something to show; that post opens the thread.
import { flattenUnsafeLinks } from '../../messages/agent-links.js'
import type { WorkspaceFileLinkResolver } from '../../messages/workspace-file-links.js'
import type { SlackConnection } from '../../slack/connection.js'
import { splitIntoSections } from '../../slack/formatter.js'
import { postSlackReply, type SlackTurn, type SlackTurnHost, type SlackTurnState } from './turn-output.js'

/** Post `answer` as the thread's root, with any further sections under it; without one, the last text the turn wrote. */
export async function openSlackThread<TTurn extends SlackTurn>(
  host: SlackTurnHost<TTurn>,
  turn: TTurn & { resolveFileLink?: WorkspaceFileLinkResolver },
  state: SlackTurnState,
  answer?: string
): Promise<void> {
  const conn = turn.conn as SlackConnection | undefined
  if (!conn?.awaitsRoot?.(turn.plan.channel, turn.plan.thread)) return

  const text = answer ? flattenUnsafeLinks(answer, { resolveFileLink: turn.resolveFileLink }) : (state.heldPost ?? '')
  const sections = splitIntoSections(text, undefined, turn.plan.protectedAddresses).filter((section) => section.trim())

  for (const [index, section] of sections.entries()) {
    const last = index === sections.length - 1
    // Only the last section carries the footer: taking it back off the root would mark the post edited.
    await postSlackReply(host, conn, turn, state, section, last, last)
  }
}

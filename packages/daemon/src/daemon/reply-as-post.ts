// A schedule or webhook whose run posts its reply instead of an anchor: its thread is reserved, and the outcome opens it.
import type { MessageGateway } from '../mcp/ops/context.js'
import type { NormalizedMessage } from '../messages/normalized.js'
import type { TurnOutputSurface } from '../platforms/turn-output.js'
import { NO_RESPONSE_SENTINEL } from '../session/no-response.js'
import type { Pending } from './turn-types.js'

type ThreadOpener = Pick<TurnOutputSurface<Pending, never, never, never>, 'openThread'> | undefined
type RunTurn = Pick<Pending, 'entry' | 'outputSuppressed' | 'reply'>

/** The fire keyed on a reserved thread; undefined where the fire posts its anchor as usual. */
export async function reserveReplyThread(
  gateway: Pick<MessageGateway, 'reserveThread'>,
  msg: NormalizedMessage,
  channel: string,
  anchorText: string
): Promise<NormalizedMessage | undefined> {
  if (!msg.replyAsPost) return undefined
  const thread = await gateway.reserveThread?.(channel)
  if (!thread) return undefined

  // The thread has no link until its first post.
  const { threadUrl: _threadUrl, ...unlinked } = msg
  const title = anchorText.trim().split('\n', 1)[0]

  return { ...unlinked, channel, thread, reservedThread: { quietText: `${title}: nothing to report` } }
}

/** Open a finished run's thread with its answer, or with the line that says it has none. */
export async function openThreadWithOutcome(
  surface: ThreadOpener,
  turn: Pending,
  stopReason: string | undefined
): Promise<void> {
  if (!ownsReservedThread(turn)) return

  // The raw text ends in the marker when the run chose silence, even after it narrated its work.
  const rawText = turn.reply.text.trim()
  const quiet = !rawText || rawText.endsWith(NO_RESPONSE_SENTINEL)
  if (quiet && stopReason === 'cancelled') return

  const answer = quiet ? turn.entry.msg.reservedThread?.quietText : turn.reply.taskResult?.finalText()?.trim()
  await surface?.openThread?.(turn, answer)
}

/** Open a failed run's thread with its failure notice, the last text it wrote. */
export async function openThreadWithFailure(surface: ThreadOpener, turn: Pending): Promise<void> {
  if (ownsReservedThread(turn)) await surface?.openThread?.(turn)
}

function ownsReservedThread(turn: RunTurn): boolean {
  return turn.entry.msg.reservedThread !== undefined && !turn.outputSuppressed
}

/** What a code host implements to take part in hook admission; `hook-admission.ts` registers the implementations. */
import type { CodeHostProvider } from '@agentconnect.md/protocol'
import type { GithubReviewBatch, GithubReviewBatchItem, HookDispatchContext } from '../github/hook-coords.js'

/** The session dimensions a lane is scoped by; one lane never crosses them. */
export interface CodeHostHookCoordinates {
  agentId: string
  platform: string
  channel: string
  integrationId?: string
}

/** The trusted identity an admission decision may read — never model-visible text. */
export type CodeHostCoordinatedHook = Pick<
  HookDispatchContext,
  'hookId' | 'agentId' | 'event' | 'github' | 'gitlab' | 'gitea' | 'azureDevOps'
>

/** One lane's contest for the next generation; a re-run is `pinned` to its exact provider revision. */
export interface CodeHostRevisionStream {
  lane: string
  revision: string
  pinned: boolean
}

/** One code host's admission behavior behind the seam. */
export interface CodeHostHookAdmission {
  readonly provider: CodeHostProvider
  /** Stable identity of the change-request lane this delivery belongs to, or undefined. */
  reviewSubjectLane(hook: CodeHostCoordinatedHook | undefined, coords: CodeHostHookCoordinates): string | undefined
  /** The generation stream this delivery contests, or undefined when it opens none. */
  revisionStream(
    hook: CodeHostCoordinatedHook | undefined,
    coords: CodeHostHookCoordinates
  ): CodeHostRevisionStream | undefined
  /** True when this delivery re-runs the exact revision already current, so an older generation is dead work. */
  rerunsCurrentRevision(hook: Pick<HookDispatchContext, 'event'> | undefined): boolean
  /** Identity of the comment stream this delivery coalesces into, or undefined when it batches with nothing. */
  reviewBatchStream(hook: CodeHostCoordinatedHook | undefined, coords: CodeHostHookCoordinates): string | undefined
  /** This delivery's own single-item batch, or undefined when it coalesces with nothing. `text` is the console short
   *  form; `prompt` the assembled turn text, for a host whose delivery carries fetched content the short form omits. */
  openReviewBatch(
    hook: HookDispatchContext,
    coords: CodeHostHookCoordinates,
    text: string,
    now: number,
    prompt?: string
  ): GithubReviewBatch | undefined
  /** The item identity a redelivery is deduplicated on within one open batch. */
  batchItemKey(item: GithubReviewBatchItem): string
  /** The model-visible prompt for a sealed multi-item batch. */
  renderBatchPrompt(batch: GithubReviewBatch): string
  /** A sealed multi-item batch publishes each item through a provider tool, so the ordinary reply target is withdrawn. */
  readonly batchPublishesItems: boolean
}

/** The shared lane shape: one hook, one agent, one numbered subject, one session address. */
export function codeHostLane(
  hook: CodeHostCoordinatedHook,
  repoId: string,
  subjectNumber: number,
  coords: CodeHostHookCoordinates
): string {
  return JSON.stringify([
    hook.hookId,
    hook.agentId,
    repoId,
    subjectNumber,
    coords.platform,
    coords.channel,
    coords.integrationId ?? null
  ])
}

/** A session's recorded repository selection; kept apart from `repo-selection.ts`, whose question building reads the store. */
import { CODE_HOST_PROVIDERS } from '@agentconnect.md/protocol'
import { z } from 'zod'

/** One repository the selector chose for a session, as the session's snapshot records it (decision 19). */
export const SelectedRepository = z.object({
  provider: z.enum(CODE_HOST_PROVIDERS),
  repoFullName: z.string().min(1),
  repoId: z.string().min(1)
})
export type SelectedRepository = z.infer<typeof SelectedRepository>
export const SelectedRepositories = z.array(SelectedRepository)

/** A session's recorded selection, or undefined when the row has none or it is unreadable. */
export function parseSelectedRepositories(snapshot: string | null | undefined): SelectedRepository[] | undefined {
  if (!snapshot) return undefined
  try {
    const parsed = SelectedRepositories.safeParse(JSON.parse(snapshot))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** Whether two selections name the same repositories, whatever their order. */
export function sameSelection(a: readonly SelectedRepository[], b: readonly SelectedRepository[]): boolean {
  const identity = (repo: SelectedRepository): string => `${repo.provider}:${repo.repoId}`
  return a.length === b.length && a.every((repo) => b.some((other) => identity(other) === identity(repo)))
}

/** The identity a candidate, a root and a snapshot entry are compared by: the numeric id under its host. */
export function selectedRepoIdentity(repo: { provider: string; repoId: string }): string {
  return `${repo.provider}:${repo.repoId}`
}

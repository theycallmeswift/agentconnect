/** Where one host's private HOME, session directory and Git metadata sit on this disk, shared by the launch boundaries. */
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { hostKeySessionKey, type HostKey } from '../acp/host-key.js'
import { compactReadRoots } from '../runtimes/read-roots.js'
import { runtimeHomePath } from '../runtimes/runtime-home.js'
import { primaryCheckoutIn, secondaryCheckoutsIn } from '../workspace/secondary-layout.js'
import { confinedSessionDirIn, sessionGitDirsIn, sessionHomeIn } from '../workspace/session-layout.js'

/** Canonicalize the deepest existing prefix, so a path below a symlink still reads as the kernel sees it. */
export function existingRealpath(path: string): string {
  let current = resolve(path)
  const missing: string[] = []
  for (;;) {
    try {
      return resolve(realpathSync(current), ...missing.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      missing.push(basename(current))
      current = parent
    }
  }
}

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Every `.git` DIRECTORY this agent's checkouts own — where a worktree's index, refs, and objects land. */
export function gitMetadataDirsIn(agentRoot: string, primaryCheckout: string): string[] {
  return [primaryCheckout, ...secondaryCheckoutsIn(agentRoot)]
    .map((checkout) => join(checkout, '.git'))
    .filter((gitDir) => existsSync(gitDir) && lstatSync(gitDir).isDirectory())
}

/** The session directory a confined session host launches for (git-workspace-model §11) — the SAME record preparation reads, so the two tiers cannot disagree; undefined for the shared host, and for a session host with no clones (a dream, a model session). */
export function confinedSessionDirOf(agentRoot: string, hostKey: HostKey | undefined): string | undefined {
  const sessionKey = hostKey === undefined ? undefined : hostKeySessionKey(hostKey)
  return sessionKey === undefined ? undefined : confinedSessionDirIn(agentRoot, sessionKey)
}

/** The private HOME a host launches with: a confined session's under its own directory (§11), any other host's under the agent dir. */
export function privateRuntimeHomeFor(scopeDir: string, hostKey: HostKey | undefined): string {
  const sessionDir = confinedSessionDirOf(existingRealpath(scopeDir), hostKey)
  return sessionDir === undefined ? runtimeHomePath(scopeDir) : sessionHomeIn(sessionDir)
}

/** Discover canonical Git roots owned by this workspace; callers grant only those their outer boundary exposes. */
export function runtimeGitMetadataRoots(
  scopeDir: string,
  trustedPrimaryCheckout?: string,
  sessionDir?: string
): string[] {
  const agentRoot = existingRealpath(scopeDir)
  const primaryCheckout = existingRealpath(trustedPrimaryCheckout ?? primaryCheckoutIn(agentRoot))
  const gitDirs =
    sessionDir === undefined ? gitMetadataDirsIn(agentRoot, primaryCheckout) : sessionGitDirsIn(sessionDir)
  return compactReadRoots(
    gitDirs.map((gitDir) => realpathSync(gitDir)).filter((gitDir) => gitDir !== agentRoot && inside(agentRoot, gitDir))
  )
}

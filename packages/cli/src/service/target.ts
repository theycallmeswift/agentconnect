/** Which daemon a command addresses. Kept apart from `instance.ts`, which the unit scanners behind `discover.ts` reach. */
import { resolveRoot } from '../paths.js'
import { findInstanceUnit, type DiscoveryScope } from './discover.js'
import { assertInstanceName, instanceRoot, readInstancePointer } from './instance.js'

/**
 * Resolve the (root, instance) pair a command operates on:
 *
 * - an explicit `--root` always wins — an operator may point a named instance at
 *   any directory;
 * - otherwise a named instance takes the root ITS INSTALLED UNIT drives, since
 *   the unit on disk is the authority. Without this, `--instance dev restart`
 *   would restart a unit running `/srv/ac-dev` while `--instance dev chat`
 *   delegated to `~/.agentconnect-dev` — one selector, two daemons. The
 *   `~/.agentconnect-<name>` default applies only when nothing is installed yet;
 * - a bare `--root` with no `--instance` adopts the instance recorded in that root.
 */
export function resolveServiceTarget(opts: { root?: string; instance?: string } & DiscoveryScope = {}): {
  root: string
  instance?: string
} {
  const named = opts.instance === undefined ? undefined : assertInstanceName(opts.instance)
  const scope: DiscoveryScope = {
    ...(opts.home !== undefined ? { home: opts.home } : {}),
    ...(opts.platform !== undefined ? { platform: opts.platform } : {}),
    ...(opts.systemUnitDir !== undefined ? { systemUnitDir: opts.systemUnitDir } : {})
  }
  const root =
    opts.root !== undefined
      ? resolveRoot(opts.root)
      : named
        ? (findInstanceUnit(named, scope)?.root ?? instanceRoot(named))
        : resolveRoot()
  const instance = named ?? readInstancePointer(root)
  return { root, ...(instance ? { instance } : {}) }
}

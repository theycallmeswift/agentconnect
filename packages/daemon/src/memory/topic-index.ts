/** The memory directory's topic files and the `MEMORY.md` index generated from them; `store.ts` and `atomic-write.ts` both build on it. */
import { MEMORY_INDEX } from '@agentconnect.md/protocol'
import type { MemoryFs } from './fs.js'
import { memoryNameForTopic, type MemoryHeader } from './frontmatter.js'

export const MEMORY_DIRNAME = 'memory'

/** Hard cap on a single memory file. Injected/read every session, so an unbounded
 *  file would swell the prompt and the wire; writes over this are rejected. */
export const MAX_MEMORY_FILE_BYTES = 256_000

/** The marker that identifies an index this code owns (vs one an agent hand-wrote). */
const INDEX_OVERFLOW_NOTICE = '\n[…more topics than fit the index — shorten some `description` headers]\n'

const GENERATED_INDEX_MARKER = "<!-- generated from each topic's `description` header — edit that, not this file -->"

/** One topic as the index sees it. */
export interface MemoryIndexEntry {
  topic: string
  name: string
  description: string
}

/** A topic's index line from its header; none for one whose header says `index: false`. */
export function memoryIndexEntry(topic: string, header: MemoryHeader): MemoryIndexEntry | undefined {
  if (header.index === false) return undefined
  return { topic, name: header.name || memoryNameForTopic(topic), description: header.description ?? '' }
}

/**
 * Render `MEMORY.md` from the topic descriptions. Pure, so the live store and a
 * dream's STAGED store produce byte-identical indexes — a reviewer then sees exactly
 * the index adoption will install, instead of a hand-written one that gets replaced.
 * Entries are budgeted against the managed file bound and the overflow is stated
 * in-file rather than silently dropped.
 */
export function renderMemoryIndex(entries: MemoryIndexEntry[], heading = '# Memory'): string {
  const prefix = `${heading}\n\n${GENERATED_INDEX_MARKER}\n\n`
  const lines: string[] = []
  let budget = MAX_MEMORY_FILE_BYTES - Buffer.byteLength(prefix) - Buffer.byteLength(INDEX_OVERFLOW_NOTICE) - 1
  let dropped = 0
  // Tie-break on the topic filename, which is unique within a store: two entries can
  // share a display `name`, and staging feeds proposal order while live regeneration
  // feeds directory order — without this the reviewed index would not be byte-stable
  // through adoption, which is the whole point of sharing this renderer.
  const ordered = [...entries].sort((a, b) => a.name.localeCompare(b.name) || a.topic.localeCompare(b.topic))
  for (const entry of ordered) {
    const line = `- [${entry.name}](${entry.topic})${entry.description ? ` — ${entry.description}` : ''}`
    const cost = Buffer.byteLength(line) + 1
    if (cost > budget) {
      dropped++
      continue
    }
    budget -= cost
    lines.push(line)
  }
  return `${prefix}${lines.join('\n')}\n${dropped > 0 ? INDEX_OVERFLOW_NOTICE : ''}`
}

// Shared by sequential compatibility writes and atomic CP batches; preserve a hand-written index until adoption.
export function deriveMemoryIndex(
  entries: MemoryIndexEntry[],
  current: string | undefined,
  force = false
): string | undefined {
  const owned = current?.includes(GENERATED_INDEX_MARKER) === true
  if (!owned && !force && !entries.some((entry) => entry.description)) return undefined
  const heading = /^#[ \t]+.*$/m.exec(current ?? '')?.[0] ?? '# Memory'
  const next = renderMemoryIndex(entries, heading)
  return current === next ? undefined : next
}

/** One file in the memory dir. */
export interface MemoryFile {
  name: string
  size: number
  mtime: string
}

/** List the files in the memory dir (flat; index + topics), sorted with the index
 *  first. Empty when the dir does not exist. `.tmp` write artifacts are skipped. */
export async function listMemory(fs: MemoryFs): Promise<MemoryFile[]> {
  const files: MemoryFile[] = []
  for (const d of await fs.readdir(MEMORY_DIRNAME)) {
    // Skip non-files, `.tmp` write artifacts, and dotfiles (the `.history` change log
    // is a sidecar, not a topic the agent/console should see).
    if (d.kind !== 'file' || d.name.endsWith('.tmp') || d.name.startsWith('.')) continue
    if (d.size === undefined || d.mtime === undefined) continue // raced deletion
    files.push({ name: d.name, size: d.size, mtime: d.mtime })
  }
  files.sort((a, b) => (a.name === MEMORY_INDEX ? -1 : b.name === MEMORY_INDEX ? 1 : a.name.localeCompare(b.name)))
  return files
}

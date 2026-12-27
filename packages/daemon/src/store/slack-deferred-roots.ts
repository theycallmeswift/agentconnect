// The Slack post that opened each run's reserved thread, so a reply to it still finds the run's session after a restart.
import type { StoreQueryResult } from './store-database.js'

export const SLACK_DEFERRED_ROOT_SCHEMA = `
      CREATE TABLE IF NOT EXISTS slack_deferred_root (
        teamId TEXT NOT NULL,
        botUserId TEXT NOT NULL,
        channel TEXT NOT NULL,
        thread TEXT NOT NULL,
        root TEXT,
        reservedAt INTEGER NOT NULL,
        PRIMARY KEY (teamId, botUserId, channel, thread)
      );
`

export interface SlackDeferredRootDatabase {
  query(sql: string, params: unknown[]): Promise<StoreQueryResult>
}

export interface SlackDeferredRoot {
  channel: string
  /** The stand-in thread id the session is keyed on. */
  thread: string
  /** The post that opened the thread; absent while nothing is posted. */
  root?: string
}

export class SlackDeferredRoots {
  constructor(private readonly db: SlackDeferredRootDatabase) {}

  /** Every thread this bot has reserved. */
  async list(teamId: string, botUserId: string): Promise<SlackDeferredRoot[]> {
    const { rows } = await this.db.query(
      'SELECT channel, thread, root FROM slack_deferred_root WHERE teamId = ? AND botUserId = ?',
      [teamId, botUserId]
    )

    return (rows as { channel: string; thread: string; root: string | null }[]).map(({ channel, thread, root }) => ({
      channel,
      thread,
      ...(root ? { root } : {})
    }))
  }

  /** Save a reservation, or the post that opened one already saved. */
  async put(teamId: string, botUserId: string, saved: SlackDeferredRoot, now: number): Promise<void> {
    await this.db.query(
      `INSERT INTO slack_deferred_root (teamId, botUserId, channel, thread, root, reservedAt) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (teamId, botUserId, channel, thread) DO UPDATE SET root = excluded.root`,
      [teamId, botUserId, saved.channel, saved.thread, saved.root ?? null, now]
    )
  }
}

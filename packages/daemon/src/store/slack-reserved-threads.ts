// The Slack post that opened each run's reserved thread, so a reply to it still finds the run's session after a restart.
import type { ReservedThread } from '../slack/reserved-threads.js'
import type { StoreQueryResult } from './store-database.js'

export const SLACK_RESERVED_THREAD_SCHEMA = `
      CREATE TABLE IF NOT EXISTS slack_reserved_thread (
        teamId TEXT NOT NULL,
        botUserId TEXT NOT NULL,
        channel TEXT NOT NULL,
        thread TEXT NOT NULL,
        root TEXT,
        reservedAt INTEGER NOT NULL,
        PRIMARY KEY (teamId, botUserId, channel, thread)
      );
`

export interface SlackReservedThreadDatabase {
  query(sql: string, params: unknown[]): Promise<StoreQueryResult>
}

export class SlackReservedThreads {
  constructor(private readonly db: SlackReservedThreadDatabase) {}

  /** Every thread this bot has reserved. */
  async list(teamId: string, botUserId: string): Promise<ReservedThread[]> {
    const { rows } = await this.db.query(
      'SELECT channel, thread, root FROM slack_reserved_thread WHERE teamId = ? AND botUserId = ?',
      [teamId, botUserId]
    )

    return (rows as { channel: string; thread: string; root: string | null }[]).map(({ channel, thread, root }) => ({
      channel,
      thread,
      ...(root ? { root } : {})
    }))
  }

  /** Save a reservation, or the post that opened one already saved. */
  async put(teamId: string, botUserId: string, saved: ReservedThread, now: number): Promise<void> {
    await this.db.query(
      `INSERT INTO slack_reserved_thread (teamId, botUserId, channel, thread, root, reservedAt) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (teamId, botUserId, channel, thread) DO UPDATE SET root = excluded.root`,
      [teamId, botUserId, saved.channel, saved.thread, saved.root ?? null, now]
    )
  }
}

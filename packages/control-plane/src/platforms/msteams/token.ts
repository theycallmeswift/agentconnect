// Where a Teams bot's Entra token comes from (teams-integration.md §2, §8.2), shared by the provider and its clients.
import type { BotRecord } from '../../persistence/ports.js'

/** The Bot Framework audience a bot's outbound token is issued for. */
export const MSTEAMS_TOKEN_SCOPE = 'https://api.botframework.com/.default'

/** The tenant's own Entra token endpoint; a single-tenant bot has no other (§2). */
export function msTeamsTokenUrl(tenantId: string): string {
  return `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`
}

/** The tenant whose endpoint issues the bot's tokens: a deployment app's home tenant, recorded on its customer rows, else the tenant it serves (§8.2). */
export function msTeamsTokenTenant(bot: Pick<BotRecord, 'externalTenantId' | 'platformConfig'>): string | null {
  const home = bot.platformConfig?.tokenTenantId
  return typeof home === 'string' && home ? home : bot.externalTenantId
}

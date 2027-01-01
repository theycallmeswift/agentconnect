import { useTranslations } from 'next-intl'
import type { DaemonRow } from '@/lib/data'

export function DaemonApprovalBadge({ daemon }: { daemon: DaemonRow }) {
  const t = useTranslations('Daemons.approval')
  if (!daemon.approval || daemon.approval.status === 'approved') return null
  return (
    <span
      className={`badge shrink-0 ${daemon.approval.status === 'revoked' ? 'bg-(--status-error-soft) text-(--status-error)' : 'bg-(--brand-soft) text-(--brand)'}`}
    >
      {t(daemon.approval.status)}
    </span>
  )
}

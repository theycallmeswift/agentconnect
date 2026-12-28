'use client'

import { useTranslations } from 'next-intl'
import { platformHoldsThreads } from '@/components/console/platforms/registry'
import { targetInput, type Target, type TargetOption } from '@/components/console/TargetChannelField'
import { Segmented } from '@/components/ui/Segmented'

/** Whether a run aimed at `target` can post only its reply. */
export function canReplyAsPost(target: Target, options: TargetOption[]): boolean {
  return !!target.channel && platformHoldsThreads(targetInput(target, options).targetPlatform)
}

/** Where a schedule's or webhook's reply shows: in the thread of a fixed post, or as the post itself. */
export function ReplyShowsField({
  value,
  onChange,
  className
}: {
  value: boolean
  onChange: (replyAsPost: boolean) => void
  className?: string
}) {
  const t = useTranslations('Crons.dialog')

  return (
    <div className={`fld ${className ?? ''}`}>
      <span className="fldlbl">{t('replyShows')}</span>
      <Segmented
        ariaLabel={t('replyShows')}
        size="sm"
        value={value}
        onChange={onChange}
        options={[
          { value: false, label: t('replyInThread') },
          { value: true, label: t('replyAsPost') }
        ]}
        className="self-start"
      />
      <span className="mt-1 font-sans text-[11.5px] font-normal leading-normal text-(--text-tertiary)">
        {value ? t('replyAsPostHint') : t('replyInThreadHint')}
      </span>
    </div>
  )
}

// No 'use client' here: reached only from client components.

// The dialog host's context, apart from `ModalProvider`, which imports every dialog: a dialog that opens another reads it here.

import { createContext, useContext } from 'react'
import type { NativeMcpUi } from '@agentconnect.md/protocol/mcp-app'
import type { Agent, DaemonRow, IntegrationRow, MemberSetRow } from '@/lib/data'
import type { CronDto, HookDto } from '@/lib/api'
import type { FeishuRegion, Platform as IntegrationPlatform } from './modals/AddIntegrationModal'
import type { EditAgentSection } from './modals/EditAgentModal'
import type { NativeDialogReport } from './modals/native-dialog-report'
import type { RuntimeLoginTarget } from './modals/RuntimeLoginModal'

export type ModalKind =
  | 'nativeIntegration'
  | 'agent'
  | 'daemon'
  | 'computer'
  | 'addDevice'
  | 'poolComputer'
  | 'integration'
  | 'deleteIntegration'
  | 'deleteHook'
  | 'cron'
  | 'reconnectDaemon'
  | 'deleteDaemon'
  | 'upgradeDaemon'
  | 'restartDaemon'
  | 'editDaemon'
  | 'approveDaemon'
  | 'revokeDaemon'
  | 'deleteAgent'
  | 'editAgent'
  | 'editAgentDesc'
  | 'editProfile'
  | 'editOrg'
  | 'group'
  | 'deleteGroup'
  | 'runtimeLogin'

// HookDto[] = the whole GitHub group (header unplug — disconnect every repo subscription).
export type ModalTarget =
  DaemonRow | Agent | CronDto | IntegrationRow | HookDto | HookDto[] | MemberSetRow | RuntimeLoginTarget

// Per-kind extras: `platform` preselects the Add-integration pane (the GitHub group
// card's "Add repository" lands on GitHub, not the Slack default). `focusSection`
// scrolls the Edit-agent modal to the group whose Edit was clicked (Basics / Runtime
// behavior / Access), so every Configuration group edits through the same surface.
export interface ModalOpts {
  nativeUi?: NativeMcpUi
  nativeRequestId?: string
  onCompleted?: NativeDialogReport
  platform?: IntegrationPlatform
  botId?: string
  feishuRegion?: FeishuRegion
  focusSection?: EditAgentSection
  /** The daemon the Edit-agent picker opens on — the one the chained Add-daemon dialog just connected. */
  daemonId?: string
  /** Edit agent: fired once the save went through, so the opener can re-read what it shows. */
  onSaved?: () => void
  /** Add device: the new device's id once the phone signed in, so Devices can highlight its row. */
  onDeviceAdded?: (deviceId: string) => void
}

export interface ModalData {
  openNativeIntegration: (ui: NativeMcpUi, onCompleted: NativeDialogReport, requestId: string) => boolean
  closeNativeIntegration: (requestId: string) => void
  // `target` is the scoped dialog's subject (DaemonRow or Agent); ignored by the rest.
  openModal: (kind: ModalKind, target?: ModalTarget, opts?: ModalOpts) => void
}

export const ModalContext = createContext<ModalData | null>(null)

export function useModal(): ModalData {
  const ctx = useContext(ModalContext)
  if (!ctx) throw new Error('useModal must be used within <ModalProvider>')
  return ctx
}

export function useOptionalModal(): ModalData | null {
  return useContext(ModalContext)
}

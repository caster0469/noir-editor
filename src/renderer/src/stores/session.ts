import { create } from 'zustand'
import type {
  Entry,
  ErrorCode,
  LanguageServerKind,
  LspDiagnostic,
  LspStatus,
  Project
} from '../../../shared/ipc'
import { defaultSettings } from '../../../shared/constants'
import type { Settings } from '../../../shared/settings'
import type { Tab } from './tabs'

type Directory = { entries: Entry[]; loading?: boolean; error?: ErrorCode }

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error'

export interface UpdaterState {
  status: UpdateStatus
  availableVersion?: string
  downloadedBytes?: number
  totalBytes?: number
  errorMessage?: string
  autoUpdateSupported: boolean
}

interface Session {
  ready: boolean
  settings: Settings
  project: Project | null
  directories: Record<string, Directory | undefined>
  expanded: string[]
  tabs: Tab[]
  active: number | null
  cursor: { line: number; column: number }
  sidebar: boolean
  sidebarView: 'explorer' | 'search' | 'sourceControl'
  searchFocusTick: number
  terminalPanel: 'unopened' | 'visible' | 'hidden'
  outputVisible: boolean
  problemsVisible: boolean
  diagnostics: Record<string, LspDiagnostic[]>
  lspStatus: Partial<Record<LanguageServerKind, LspStatus>>
  showSettings: boolean
  settingsSection?: 'updates'
  showQuickOpen: boolean
  showUpdatePrompt: boolean
  updater: UpdaterState
  formatDiff?: {
    tabId: number
    path: string
    name: string
    before: string
    after: string
  }
  formatNotice?: {
    kind: 'info' | 'warning' | 'error'
    message: string
    installTool?: 'prettier'
  }
  error?: ErrorCode
}

export const useSession = create<Session>(() => ({
  ready: false,
  settings: defaultSettings,
  project: null,
  directories: {},
  expanded: [],
  tabs: [],
  active: null,
  cursor: { line: 1, column: 1 },
  sidebar: true,
  sidebarView: 'explorer',
  searchFocusTick: 0,
  terminalPanel: 'unopened',
  outputVisible: false,
  problemsVisible: false,
  diagnostics: {},
  lspStatus: {},
  showSettings: false,
  showQuickOpen: false,
  showUpdatePrompt: false,
  updater: { status: 'idle', autoUpdateSupported: false }
}))

export const session = useSession.getState
export const setSession = useSession.setState

export function openSettingsToUpdates() {
  setSession({ showSettings: true, settingsSection: 'updates' })
}

export function toggleTerminal() {
  setSession(({ terminalPanel }) => ({
    terminalPanel: terminalPanel === 'visible' ? 'hidden' : 'visible',
    outputVisible: false,
    problemsVisible: false
  }))
}

export function showProblems() {
  setSession((state) => ({
    problemsVisible: true,
    outputVisible: false,
    terminalPanel: state.terminalPanel === 'unopened' ? 'unopened' : 'hidden'
  }))
}

export function toggleProblems() {
  setSession((state) => ({
    problemsVisible: !state.problemsVisible,
    outputVisible: false,
    terminalPanel: state.terminalPanel === 'unopened' ? 'unopened' : 'hidden'
  }))
}

export function patchTab(id: number, update: (tab: Tab) => Tab) {
  setSession(({ tabs }) => ({
    tabs: tabs.map((tab) => (tab.id === id ? update(tab) : tab))
  }))
}

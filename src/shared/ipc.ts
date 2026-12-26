import { z } from 'zod'
import { preferencesPatchSchema } from './settings'
import type { Settings } from './settings'

import { maxFileBytes } from './constants'
const path = z
  .string()
  .min(1)
  .max(32768)
  .refine((value) => !value.includes('\0'))
const revision = z.string().regex(/^[a-f0-9]{64}$/)

export const textSchema = z.strictObject({
  text: z.string().max(maxFileBytes),
  encoding: z.enum(['utf8', 'utf8-bom']),
  eol: z.enum(['lf', 'crlf', 'cr', 'mixed', 'none']),
  lineEndings: z
    .array(z.enum(['lf', 'crlf', 'cr']))
    .max(maxFileBytes)
    .optional()
})

const terminalShell = z.enum([
  'sh',
  'bash',
  'zsh',
  'fish',
  'cmd',
  'powerShell',
  'pwsh'
])
const terminalId = z.number().int().positive()
const terminalSize = z.strictObject({
  cols: z.number().int().min(2).max(500),
  rows: z.number().int().min(1).max(300)
})

export const schemas = {
  bootstrap: z.undefined(),
  project: z.undefined(),
  detectProject: z.undefined(),
  terminalShells: z.undefined(),
  terminalOpen: z.strictObject({
    shell: terminalShell.nullable(),
    size: terminalSize
  }),
  terminalRead: terminalId,
  terminalWrite: z.strictObject({
    id: terminalId,
    bytes: z.array(z.number().int().min(0).max(255)).min(1).max(8192)
  }),
  terminalResize: z.strictObject({ id: terminalId, size: terminalSize }),
  terminalClose: terminalId,
  openFolder: z.undefined(),
  openRecent: path,
  openFile: z.undefined(),
  list: path,
  workspaceFiles: z.undefined(),
  searchWorkspace: z.strictObject({
    query: z.string().min(1).max(1000),
    caseSensitive: z.boolean()
  }),
  read: path,
  save: z.strictObject({ path, content: textSchema, revision }),
  saveAs: z.strictObject({
    path,
    content: textSchema,
    openPaths: z.array(path).max(1000)
  }),
  create: z.strictObject({
    parent: path,
    name: z.string().min(1).max(255),
    kind: z.enum(['file', 'directory'])
  }),
  rename: z.strictObject({ path, name: z.string().min(1).max(255) }),
  trash: path,
  watch: z.strictObject({
    directories: z.array(path).max(1024),
    files: z.array(path).max(1000)
  }),
  settings: preferencesPatchSchema,
  newWindow: z.undefined(),
  closeDecision: z.strictObject({
    id: z.number().int().positive(),
    close: z.boolean()
  }),
  confirmUnsaved: z.string().max(512)
}

export type Input<K extends keyof typeof schemas> = z.input<(typeof schemas)[K]>
export type Parsed<K extends keyof typeof schemas> = z.output<
  (typeof schemas)[K]
>
export type TextContent = z.infer<typeof textSchema>
export type Entry = {
  path: string
  name: string
  kind: 'file' | 'directory' | 'link'
}
export type Project = { path: string; name: string }
export type ProjectFramework =
  | 'static'
  | 'react'
  | 'vite'
  | 'next'
  | 'vue'
  | 'svelte'
  | 'astro'
  | 'electron'
  | 'tauri'
  | 'node'
  | 'express'
  | 'cloudflareWorkers'
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'
export type RequiredTool = 'node' | PackageManager | 'rust' | 'cargo'
export type EnvironmentDetection = {
  tool: RequiredTool
  installed: boolean
  path: string | null
  version: string | null
  error: 'timeout' | 'execution' | 'invalidOutput' | null
  canInstall: boolean
}
export type ProjectDetection = {
  frameworks: ProjectFramework[]
  packageManager: PackageManager | null
  requiredTools: RequiredTool[]
  dependenciesInstalled: boolean
  commands: {
    kind: 'run' | 'build' | 'test'
    program: PackageManager
    args: string[]
  }[]
}

export type Document = TextContent & {
  path: string
  name: string
  revision: string
}
export type ErrorCode =
  | 'invalid'
  | 'outside'
  | 'link'
  | 'missing'
  | 'exists'
  | 'access'
  | 'unsupported'
  | 'tooLarge'
  | 'conflict'
  | 'openTarget'
  | 'io'
export type Result<T> = { ok: true; value: T } | { ok: false; error: ErrorCode }
export type Command =
  | 'openFile'
  | 'openFolder'
  | 'newWindow'
  | 'save'
  | 'saveAll'
  | 'saveAs'
  | 'closeTab'
  | 'find'
  | 'replace'
  | 'undo'
  | 'redo'
  | 'toggleSidebar'
  | 'preferences'
  | 'quickOpen'
  | 'searchWorkspace'

export type SearchHit = {
  path: string
  line: number
  column: number
  preview: string
}
export type SearchResult = {
  hits: SearchHit[]
  truncated: boolean
}

export type TerminalShell = z.infer<typeof terminalShell>
export type TerminalSession = { id: number; shell: TerminalShell }
export type TerminalOutput = {
  bytes: number[]
  dropped: boolean
  ended: boolean
}

export interface Responses {
  bootstrap: Settings
  project: Project | null
  detectProject: ProjectDetection
  terminalShells: TerminalShell[]
  terminalOpen: TerminalSession
  terminalRead: TerminalOutput
  terminalWrite: void
  terminalResize: void
  terminalClose: void
  openFolder: Project | null
  openRecent: Project
  openFile: Document | null
  list: Entry[]
  workspaceFiles: string[]
  searchWorkspace: SearchResult
  read: Document
  save: Document
  saveAs: Document | null
  create: Entry
  rename: Entry
  trash: boolean
  watch: void
  settings: Settings
  newWindow: void
  closeDecision: void
  confirmUnsaved: 'save' | 'discard' | 'cancel'
}

export interface Events {
  settingsChanged: Settings
  filesChanged: string[]
  watchFailed: ErrorCode
  command: Command
  previewClosed: number
  closeRequested: number
  lspDiagnostics: LspDiagnosticsEvent
  lspStatus: LspStatus
}
export type EventName = keyof Events
export type Notification = {
  [K in EventName]: { type: K; payload: Events[K] }
}[EventName]
export type Operation = keyof Responses
export type NoirAPI = {
  [K in Operation]: (input: Input<K>) => Promise<Result<Responses[K]>>
} & {
  on<K extends EventName>(
    name: K,
    listener: (payload: Events[K]) => void
  ): Promise<() => void>
}

// The native runner IPC derives the workspace from the invoking WebView.
const processId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const processPort = z.number().int().min(1).max(65535)
export const projectProcessRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('run'),
    script: z.enum(['tauri', 'dev', 'start']).optional(),
    port: processPort.optional()
  }),
  z.strictObject({ operation: z.literal('build') }),
  z.strictObject({ operation: z.literal('test') }),
  z.strictObject({ operation: z.literal('install') }),
  z.strictObject({ operation: z.literal('stop'), id: processId }),
  z.strictObject({ operation: z.literal('restart'), id: processId }),
  z.strictObject({ operation: z.literal('status'), id: processId }),
  z.strictObject({
    operation: z.literal('output'),
    id: processId,
    cursor: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
  })
])

export type PreviewRequest =
  | { operation: 'show'; id: number; url: string }
  | { operation: 'showEmbedded'; id: number; url: string; width: number }
  | { operation: 'resize'; token: number; width: number }
  | { operation: 'resizeWindow'; token: number; width: number; height: number }
  | { operation: 'hide' | 'reload' | 'destroy'; token: number }

export type ProjectProcessRequest = z.infer<typeof projectProcessRequestSchema>
export type PortProcessInfo = {
  pid: number
  name: string
}
export type ProjectProcessStatus = {
  id: number
  pid: number
  action: 'run' | 'build' | 'test' | 'install'
  state: 'running' | 'stopping' | 'exited' | 'stopped' | 'failed'
  exitCode: number | null
  elapsedMs: number
}
export type ProjectProcessResponse =
  | { type: 'status'; value: ProjectProcessStatus }
  | {
      type: 'output'
      value: {
        status: ProjectProcessStatus
        chunks: { stream: 'stdout' | 'stderr'; bytes: number[] }[]
        nextCursor: number
        truncated: boolean
        hasMore: boolean
      }
    }

export type InstallToolResponse =
  | { type: 'started'; value: ProjectProcessStatus }
  | { type: 'openedUrl'; value: { url: string } }

export type GitHubUser = {
  login: string
  avatarUrl: string
  name: string | null
}

export type GitHubAuthStatus = {
  authenticated: boolean
  user: GitHubUser | null
}

export type GitHubDeviceFlowStart = {
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export type GitHubDevicePollResult =
  | { status: 'pending' }
  | { status: 'slowDown'; interval: number }
  | { status: 'authorized'; user: GitHubUser }
  | { status: 'expired' }
  | { status: 'denied' }

export type GitHubAuthError =
  | { code: 'missingClientId' }
  | { code: 'noPendingFlow' }
  | { code: 'notAuthenticated' }
  | { code: 'invalidUrl' }
  | { code: 'keychain'; message: string }
  | { code: 'network'; message: string }
  | { code: 'api'; message: string }

export type GitHubAuthRequest =
  | { operation: 'status' }
  | { operation: 'startDeviceFlow' }
  | { operation: 'pollDeviceFlow' }
  | { operation: 'cancelDeviceFlow' }
  | { operation: 'logout' }
  | { operation: 'openVerification'; url: string }

export type GitHubAuthResponse =
  | { type: 'status'; value: GitHubAuthStatus }
  | { type: 'deviceFlow'; value: GitHubDeviceFlowStart }
  | { type: 'poll'; value: GitHubDevicePollResult }
  | { type: 'ack' }

export type GitHubResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: GitHubAuthError }

export type GitHubPrRepoState =
  | 'ready'
  | 'notAuthenticated'
  | 'noWorkspace'
  | 'notARepository'
  | 'notGitHubRemote'

export type GitHubPrRepoInfo = {
  state: GitHubPrRepoState
  owner: string | null
  repo: string | null
  defaultBranch: string | null
  branches: string[]
}

export type GitHubPullRequest = {
  number: number
  title: string
  headRef: string
  baseRef: string
  author: string
  draft: boolean
  htmlUrl: string
  updatedAt: string
}

export type GitHubPrListResult = {
  state: GitHubPrRepoState
  owner: string | null
  repo: string | null
  pullRequests: GitHubPullRequest[]
}

export type GitHubPrRequest =
  | { operation: 'repoInfo' }
  | { operation: 'list' }
  | {
      operation: 'create'
      title: string
      body: string
      base: string
      draft: boolean
    }
  | { operation: 'checkout'; headRef: string }
  | { operation: 'openUrl'; url: string }

export type GitHubPrResponse =
  | { type: 'repoInfo'; value: GitHubPrRepoInfo }
  | { type: 'list'; value: GitHubPrListResult }
  | { type: 'created'; value: GitHubPullRequest }
  | { type: 'ack' }

export type GitRepoState =
  | 'ready'
  | 'noWorkspace'
  | 'gitNotInstalled'
  | 'notARepository'

export type GitChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'unmerged'
  | 'untracked'

export type GitChange = {
  path: string
  fullPath: string
  staged: boolean
  status: GitChangeStatus
}

export type GitStatus = {
  state: GitRepoState
  branch: string | null
  changes: GitChange[]
}

export type GitBranch = {
  name: string
  current: boolean
}

export type GitError =
  | { code: 'noWorkspace' }
  | { code: 'gitNotInstalled' }
  | { code: 'notARepository' }
  | { code: 'invalidInput'; message: string }
  | { code: 'commandFailed'; message: string }
  | { code: 'io'; message: string }

export type GitRequest =
  | { operation: 'status' }
  | { operation: 'branches' }
  | { operation: 'checkout'; branch: string; create: boolean }
  | { operation: 'stage'; path: string | null }
  | { operation: 'unstage'; path: string | null }
  | { operation: 'commit'; message: string }
  | { operation: 'push' }
  | { operation: 'pull' }

export type GitResponse =
  | { type: 'status'; value: GitStatus }
  | { type: 'branches'; value: GitBranch[] }
  | { type: 'ack' }

export type GitResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: GitError }

export type GitHubRepository = {
  fullName: string
  name: string
  private: boolean
  cloneUrl: string
  description: string | null
  updatedAt: string
}

export type GitHubCloneRequest =
  | { operation: 'pickDestination' }
  | {
      operation: 'clone'
      cloneUrl: string
      name: string
      parentDir: string
    }

export type GitHubCloneResponse =
  | { type: 'destination'; value: string | null }
  | { type: 'cloned'; value: Project }

export type LanguageServerKind =
  | 'typeScript'
  | 'python'
  | 'rust'
  | 'html'
  | 'css'
  | 'json'
  | 'java'
  | 'go'

export type LspState =
  | 'notInstalled'
  | 'starting'
  | 'running'
  | 'stopped'
  | 'error'

export type LspStatus = {
  language: LanguageServerKind
  state: LspState
  executable: string | null
  message: string | null
}

export type LspPosition = {
  line: number
  character: number
}

export type LspRange = {
  start: LspPosition
  end: LspPosition
}

export type DiagnosticSeverity = 'error' | 'warning' | 'information' | 'hint'

export type LspDiagnostic = {
  range: LspRange
  severity: DiagnosticSeverity
  message: string
  source: string | null
  code: string | null
}

export type LspDiagnosticsEvent = {
  language: LanguageServerKind
  path: string
  diagnostics: LspDiagnostic[]
}

export type LspCompletionItem = {
  label: string
  kind: number | null
  detail: string | null
  documentation: string | null
  insertText: string | null
}

export type LspHover = {
  contents: string
  range: LspRange | null
}

export type LspLocation = {
  path: string
  line: number
  column: number
}

export type ManagedServerId =
  | 'typescript'
  | 'web'
  | 'python'
  | 'rust'
  | 'go'
  | 'java'

export type ServerInstallSource = 'not_installed' | 'managed' | 'system'

export type LspServerInfo = {
  id: ManagedServerId
  languages: LanguageServerKind[]
  source: ServerInstallSource
  manageable: boolean
  autoInstallable: boolean
  canUninstall: boolean
  executable: string | null
  running: boolean
  guideUrl: string
  guideCommand: string | null
}

export type LspInstallResult =
  | { outcome: 'installed'; server: LspServerInfo }
  | {
      outcome: 'manual'
      server: LspServerInfo
      url: string
      command: string | null
      message: string
    }
  | { outcome: 'failed'; server: LspServerInfo; message: string }

export type LspRequest =
  | { operation: 'ensure'; language: LanguageServerKind }
  | { operation: 'status'; language: LanguageServerKind }
  | { operation: 'listServers' }
  | { operation: 'installServer'; id: ManagedServerId }
  | { operation: 'uninstallServer'; id: ManagedServerId }
  | { operation: 'didOpen'; path: string; languageId: string; text: string }
  | { operation: 'didChange'; path: string; languageId: string; text: string }
  | { operation: 'didSave'; path: string; text: string | null }
  | { operation: 'didClose'; path: string }
  | { operation: 'completion'; path: string; line: number; character: number }
  | { operation: 'hover'; path: string; line: number; character: number }
  | { operation: 'definition'; path: string; line: number; character: number }
  | { operation: 'shutdown' }

export type LspResponse =
  | { type: 'status'; value: LspStatus }
  | { type: 'servers'; value: LspServerInfo[] }
  | { type: 'install'; value: LspInstallResult }
  | { type: 'completion'; value: LspCompletionItem[] }
  | { type: 'hover'; value: LspHover | null }
  | { type: 'definition'; value: LspLocation | null }
  | { type: 'ack' }

export type FormatRequest = {
  path: string
  text: string
}

export type FormatResponse =
  | { status: 'formatted'; text: string }
  | { status: 'unsupported' }
  | { status: 'notInstalled'; tool: string }
  | { status: 'syntaxError'; message: string }

export type PrettierSource = 'not_installed' | 'workspace' | 'managed' | 'system'

export type PrettierStatus = {
  source: PrettierSource
  executable: string | null
  canInstall: boolean
}

export type PrettierInstallResult =
  | { outcome: 'installed'; status: PrettierStatus }
  | { outcome: 'npmNotFound'; status: PrettierStatus }
  | { outcome: 'failed'; status: PrettierStatus; message: string }

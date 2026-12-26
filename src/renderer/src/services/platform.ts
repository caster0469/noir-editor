import { Channel, invoke } from '@tauri-apps/api/core'
import { projectProcessRequestSchema, schemas } from '../../../shared/ipc'
import type {
  EnvironmentDetection,
  InstallToolResponse,
  RequiredTool,
  PreviewRequest,
  PortProcessInfo,
  ProjectProcessRequest,
  ProjectProcessResponse,
  GitHubAuthError,
  GitHubAuthRequest,
  GitHubAuthResponse,
  GitHubAuthStatus,
  GitHubDeviceFlowStart,
  GitHubDevicePollResult,
  GitHubPrListResult,
  GitHubPrRepoInfo,
  GitHubPrRequest,
  GitHubPrResponse,
  GitHubPullRequest,
  GitHubRepository,
  GitHubCloneResponse,
  GitHubResult,
  GitBranch,
  GitError,
  GitRequest,
  GitResponse,
  GitResult,
  GitStatus,
  Project,
  ErrorCode,
  EventName,
  Events,
  Input,
  NoirAPI,
  Notification,
  Operation,
  Responses,
  Result,
  LanguageServerKind,
  LspCompletionItem,
  LspHover,
  LspInstallResult,
  LspLocation,
  LspRequest,
  LspResponse,
  LspServerInfo,
  LspStatus,
  ManagedServerId,
  FormatRequest,
  FormatResponse,
  PrettierInstallResult,
  PrettierStatus
} from '../../../shared/ipc'

const call =
  <K extends Operation>(operation: K) =>
  (input: Input<K>): Promise<Result<Responses[K]>> => {
    const validated = schemas[operation].safeParse(input)
    if (!validated.success)
      return Promise.resolve({ ok: false, error: 'invalid' })
    return invoke('noir', { request: { operation, input: validated.data } })
  }

const listeners = new Set<(notification: Notification) => void>()
let connection: Promise<void> | undefined

export const noir: NoirAPI = {
  bootstrap: call('bootstrap'),
  project: call('project'),
  detectProject: call('detectProject'),
  terminalShells: call('terminalShells'),
  terminalOpen: call('terminalOpen'),
  terminalRead: call('terminalRead'),
  terminalWrite: call('terminalWrite'),
  terminalResize: call('terminalResize'),
  terminalClose: call('terminalClose'),
  openFolder: call('openFolder'),
  openRecent: call('openRecent'),
  openFile: call('openFile'),
  list: call('list'),
  workspaceFiles: call('workspaceFiles'),
  searchWorkspace: call('searchWorkspace'),
  read: call('read'),
  save: call('save'),
  saveAs: call('saveAs'),
  create: call('create'),
  rename: call('rename'),
  trash: call('trash'),
  watch: call('watch'),
  settings: call('settings'),
  newWindow: call('newWindow'),
  closeDecision: call('closeDecision'),
  confirmUnsaved: call('confirmUnsaved'),
  async on<K extends EventName>(
    name: K,
    listener: (payload: Events[K]) => void
  ) {
    const receive = (notification: Notification) => {
      if (notification.type === name)
        listener(notification.payload as Events[K])
    }
    listeners.add(receive)
    if (!connection) {
      const channel = new Channel<Notification>((notification) => {
        for (const receive of listeners) receive(notification)
      })
      connection = invoke('subscribe', { events: channel })
    }
    try {
      await connection
    } catch (error) {
      listeners.delete(receive)
      connection = undefined
      throw error
    }
    return () => {
      listeners.delete(receive)
    }
  }
}

// These native commands return typed errors as rejected IPC calls.
async function runnerCall<T>(
  command: string,
  args: Record<string, unknown>
): Promise<Result<T>> {
  try {
    return { ok: true, value: await invoke<T>(command, args) }
  } catch (error) {
    const codes: readonly ErrorCode[] = [
      'invalid',
      'outside',
      'link',
      'missing',
      'exists',
      'access',
      'unsupported',
      'tooLarge',
      'conflict',
      'openTarget',
      'io'
    ]
    return { ok: false, error: codes.find((code) => code === error) ?? 'io' }
  }
}

export function detectEnvironment(tool: RequiredTool, refresh: boolean) {
  return runnerCall<EnvironmentDetection>('detect_environment', {
    tool,
    refresh
  })
}

export function installTool(
  tool: RequiredTool
): Promise<Result<InstallToolResponse>> {
  return runnerCall<InstallToolResponse>('install_tool', { tool })
}

export function projectProcess(
  request: ProjectProcessRequest
): Promise<Result<ProjectProcessResponse>> {
  const parsed = projectProcessRequestSchema.safeParse(request)
  if (!parsed.success) return Promise.resolve({ ok: false, error: 'invalid' })
  return runnerCall('project_process', { request: parsed.data })
}

export function checkPortInUse(
  port: number
): Promise<Result<PortProcessInfo | null>> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.resolve({ ok: false, error: 'invalid' })
  }
  return runnerCall<PortProcessInfo | null>('check_port_in_use', { port })
}

export function killPortProcess(pid: number): Promise<Result<void>> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return Promise.resolve({ ok: false, error: 'invalid' })
  }
  return runnerCall<void>('kill_port_process', { pid })
}

export function openLocalUrl(id: number, url: string): Promise<Result<void>> {
  return runnerCall('open_local_url', { id, url })
}

export function livePreview(
  request: PreviewRequest
): Promise<Result<number | null>> {
  return runnerCall('live_preview', { request })
}

function parseGitHubError(error: unknown): GitHubAuthError {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return error as GitHubAuthError
  }
  return {
    code: 'api',
    message: typeof error === 'string' ? error : 'Unknown error'
  }
}

type GitHubValueResponse = Exclude<GitHubAuthResponse, { type: 'ack' }>

async function callGitHubAuth<TValue>(
  request: GitHubAuthRequest,
  expected: GitHubValueResponse['type']
): Promise<GitHubResult<TValue>> {
  try {
    const response = await invoke<GitHubAuthResponse>('github_auth', {
      request
    })
    if (response.type !== expected) {
      return {
        ok: false,
        error: { code: 'api', message: 'Unexpected response from GitHub auth' }
      }
    }
    return {
      ok: true,
      value: response.value as TValue
    }
  } catch (error) {
    return { ok: false, error: parseGitHubError(error) }
  }
}

export function githubAuthStatus(): Promise<GitHubResult<GitHubAuthStatus>> {
  return callGitHubAuth<GitHubAuthStatus>({ operation: 'status' }, 'status')
}

export function githubStartDeviceFlow(): Promise<
  GitHubResult<GitHubDeviceFlowStart>
> {
  return callGitHubAuth<GitHubDeviceFlowStart>(
    { operation: 'startDeviceFlow' },
    'deviceFlow'
  )
}

export function githubPollDeviceFlow(): Promise<
  GitHubResult<GitHubDevicePollResult>
> {
  return callGitHubAuth<GitHubDevicePollResult>(
    { operation: 'pollDeviceFlow' },
    'poll'
  )
}

export async function githubCancelDeviceFlow(): Promise<void> {
  try {
    await invoke<GitHubAuthResponse>('github_auth', {
      request: { operation: 'cancelDeviceFlow' }
    })
  } catch {
    // Ignore cancellation failures on cleanup.
  }
}

export function githubLogout(): Promise<GitHubResult<GitHubAuthStatus>> {
  return callGitHubAuth<GitHubAuthStatus>({ operation: 'logout' }, 'status')
}

export async function githubOpenVerification(
  url: string
): Promise<GitHubResult<void>> {
  try {
    await invoke<GitHubAuthResponse>('github_auth', {
      request: { operation: 'openVerification', url }
    })
    return { ok: true, value: undefined }
  } catch (error) {
    return { ok: false, error: parseGitHubError(error) }
  }
}

type GitHubPrValueResponse = Exclude<GitHubPrResponse, { type: 'ack' }>

async function callGitHubPr<TValue>(
  request: GitHubPrRequest,
  expected: GitHubPrValueResponse['type']
): Promise<GitHubResult<TValue>> {
  try {
    const response = await invoke<GitHubPrResponse>('github_pr', { request })
    if (response.type !== expected) {
      return {
        ok: false,
        error: { code: 'api', message: 'Unexpected response from GitHub PR API' }
      }
    }
    return {
      ok: true,
      value: response.value as TValue
    }
  } catch (error) {
    return { ok: false, error: parseGitHubError(error) }
  }
}

const PR_CACHE_TTL_MS = 60_000

const prRepoInfoCache = new Map<
  string,
  { value: GitHubPrRepoInfo; expiresAt: number }
>()
const inFlightPrRepoInfo = new Map<
  string,
  Promise<GitHubResult<GitHubPrRepoInfo>>
>()

const prListCache = new Map<
  string,
  { value: GitHubPrListResult; expiresAt: number }
>()
const inFlightPrList = new Map<
  string,
  Promise<GitHubResult<GitHubPrListResult>>
>()

export function githubPrRepoInfo(options?: {
  cacheKey?: string
  force?: boolean
}): Promise<GitHubResult<GitHubPrRepoInfo>> {
  const key = options?.cacheKey ?? 'default'

  if (!options?.force) {
    const cached = prRepoInfoCache.get(key)
    if (cached && Date.now() < cached.expiresAt) {
      return Promise.resolve({ ok: true, value: cached.value })
    }
  }

  const inFlight = inFlightPrRepoInfo.get(key)
  if (inFlight) {
    return inFlight
  }

  const request = callGitHubPr<GitHubPrRepoInfo>(
    { operation: 'repoInfo' },
    'repoInfo'
  )
    .then((result) => {
      if (result.ok && result.value.state === 'ready') {
        prRepoInfoCache.set(key, {
          value: result.value,
          expiresAt: Date.now() + PR_CACHE_TTL_MS
        })
      }
      return result
    })
    .finally(() => {
      inFlightPrRepoInfo.delete(key)
    })

  inFlightPrRepoInfo.set(key, request)
  return request
}

export function githubListPullRequests(options?: {
  cacheKey?: string
  force?: boolean
}): Promise<GitHubResult<GitHubPrListResult>> {
  const key = options?.cacheKey ?? 'default'

  if (!options?.force) {
    const cached = prListCache.get(key)
    if (cached && Date.now() < cached.expiresAt) {
      return Promise.resolve({ ok: true, value: cached.value })
    }
  }

  const inFlight = inFlightPrList.get(key)
  if (inFlight) {
    return inFlight
  }

  const request = callGitHubPr<GitHubPrListResult>(
    { operation: 'list' },
    'list'
  )
    .then((result) => {
      if (result.ok && result.value.state === 'ready') {
        prListCache.set(key, {
          value: result.value,
          expiresAt: Date.now() + PR_CACHE_TTL_MS
        })
      }
      return result
    })
    .finally(() => {
      inFlightPrList.delete(key)
    })

  inFlightPrList.set(key, request)
  return request
}

export async function githubCreatePullRequest(input: {
  title: string
  body: string
  base: string
  draft: boolean
}): Promise<GitHubResult<GitHubPullRequest>> {
  const result = await callGitHubPr<GitHubPullRequest>(
    { operation: 'create', ...input },
    'created'
  )
  if (result.ok) {
    prListCache.clear()
    prRepoInfoCache.clear()
  }
  return result
}

export async function githubCheckoutPullRequest(
  headRef: string
): Promise<GitHubResult<void>> {
  try {
    await invoke<GitHubPrResponse>('github_pr', {
      request: { operation: 'checkout', headRef }
    })
    return { ok: true, value: undefined }
  } catch (error) {
    return { ok: false, error: parseGitHubError(error) }
  }
}

export async function githubOpenPullRequestUrl(
  url: string
): Promise<GitHubResult<void>> {
  try {
    await invoke<GitHubPrResponse>('github_pr', {
      request: { operation: 'openUrl', url }
    })
    return { ok: true, value: undefined }
  } catch (error) {
    return { ok: false, error: parseGitHubError(error) }
  }
}

function parseGitError(error: unknown): GitError {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return error as GitError
  }
  return {
    code: 'io',
    message: typeof error === 'string' ? error : 'Unknown error'
  }
}

type GitValueResponse = Exclude<GitResponse, { type: 'ack' }>

async function callGitValue<TValue>(
  request: GitRequest,
  expected: GitValueResponse['type']
): Promise<GitResult<TValue>> {
  try {
    const response = await invoke<GitResponse>('git', { request })
    if (response.type !== expected) {
      return {
        ok: false,
        error: { code: 'io', message: 'Unexpected response from Git command' }
      }
    }
    return {
      ok: true,
      value: response.value as TValue
    }
  } catch (error) {
    return { ok: false, error: parseGitError(error) }
  }
}

async function callGitAck(request: GitRequest): Promise<GitResult<void>> {
  try {
    await invoke<GitResponse>('git', { request })
    return { ok: true, value: undefined }
  } catch (error) {
    return { ok: false, error: parseGitError(error) }
  }
}

export function gitStatus(): Promise<GitResult<GitStatus>> {
  return callGitValue<GitStatus>({ operation: 'status' }, 'status')
}

export function gitBranches(): Promise<GitResult<GitBranch[]>> {
  return callGitValue<GitBranch[]>({ operation: 'branches' }, 'branches')
}

export function gitCheckout(
  branch: string,
  create = false
): Promise<GitResult<void>> {
  return callGitAck({ operation: 'checkout', branch, create })
}

export function gitStage(path: string | null = null): Promise<GitResult<void>> {
  return callGitAck({ operation: 'stage', path })
}

export function gitUnstage(
  path: string | null = null
): Promise<GitResult<void>> {
  return callGitAck({ operation: 'unstage', path })
}

export function gitCommit(message: string): Promise<GitResult<void>> {
  return callGitAck({ operation: 'commit', message })
}

export function gitPush(): Promise<GitResult<void>> {
  return callGitAck({ operation: 'push' })
}

export function gitPull(): Promise<GitResult<void>> {
  return callGitAck({ operation: 'pull' })
}

export async function githubListRepositories(): Promise<
  GitHubResult<GitHubRepository[]>
> {
  try {
    const value = await invoke<GitHubRepository[]>('github_repos')
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: parseGitHubError(error) }
  }
}

export async function githubPickCloneDestination(): Promise<
  GitResult<string | null>
> {
  try {
    const response = await invoke<GitHubCloneResponse>('github_clone', {
      request: { operation: 'pickDestination' }
    })
    if (response.type !== 'destination') {
      return {
        ok: false,
        error: { code: 'io', message: 'Unexpected response from clone picker' }
      }
    }
    return { ok: true, value: response.value }
  } catch (error) {
    return { ok: false, error: parseGitError(error) }
  }
}

export async function githubCloneRepository(input: {
  cloneUrl: string
  name: string
  parentDir: string
}): Promise<GitResult<Project>> {
  try {
    const response = await invoke<GitHubCloneResponse>('github_clone', {
      request: { operation: 'clone', ...input }
    })
    if (response.type !== 'cloned') {
      return {
        ok: false,
        error: { code: 'io', message: 'Unexpected response from git clone' }
      }
    }
    return { ok: true, value: response.value }
  } catch (error) {
    return { ok: false, error: parseGitError(error) }
  }
}

async function lspCall(request: LspRequest): Promise<Result<LspResponse>> {
  return runnerCall<LspResponse>('lsp', { request })
}

export async function lspEnsure(
  language: LanguageServerKind
): Promise<Result<LspStatus>> {
  const result = await lspCall({ operation: 'ensure', language })
  if (!result.ok) return result
  if (result.value.type !== 'status') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspStatus(
  language: LanguageServerKind
): Promise<Result<LspStatus>> {
  const result = await lspCall({ operation: 'status', language })
  if (!result.ok) return result
  if (result.value.type !== 'status') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspListServers(): Promise<Result<LspServerInfo[]>> {
  const result = await lspCall({ operation: 'listServers' })
  if (!result.ok) return result
  if (result.value.type !== 'servers') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspInstallServer(
  id: ManagedServerId
): Promise<Result<LspInstallResult>> {
  const result = await lspCall({ operation: 'installServer', id })
  if (!result.ok) return result
  if (result.value.type !== 'install') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspUninstallServer(
  id: ManagedServerId
): Promise<Result<LspServerInfo | null>> {
  const result = await lspCall({ operation: 'uninstallServer', id })
  if (!result.ok) return result
  if (result.value.type !== 'servers') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value[0] ?? null }
}

export async function lspDidOpen(
  path: string,
  languageId: string,
  text: string
): Promise<Result<void>> {
  const result = await lspCall({ operation: 'didOpen', path, languageId, text })
  return result.ok ? { ok: true, value: undefined } : result
}

export async function lspDidChange(
  path: string,
  languageId: string,
  text: string
): Promise<Result<void>> {
  const result = await lspCall({
    operation: 'didChange',
    path,
    languageId,
    text
  })
  return result.ok ? { ok: true, value: undefined } : result
}

export async function lspDidSave(
  path: string,
  text: string | null
): Promise<Result<void>> {
  const result = await lspCall({ operation: 'didSave', path, text })
  return result.ok ? { ok: true, value: undefined } : result
}

export async function lspDidClose(path: string): Promise<Result<void>> {
  const result = await lspCall({ operation: 'didClose', path })
  return result.ok ? { ok: true, value: undefined } : result
}

export async function lspCompletion(
  path: string,
  line: number,
  character: number
): Promise<Result<LspCompletionItem[]>> {
  const result = await lspCall({
    operation: 'completion',
    path,
    line,
    character
  })
  if (!result.ok) return result
  if (result.value.type !== 'completion') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspHover(
  path: string,
  line: number,
  character: number
): Promise<Result<LspHover | null>> {
  const result = await lspCall({
    operation: 'hover',
    path,
    line,
    character
  })
  if (!result.ok) return result
  if (result.value.type !== 'hover') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspDefinition(
  path: string,
  line: number,
  character: number
): Promise<Result<LspLocation | null>> {
  const result = await lspCall({
    operation: 'definition',
    path,
    line,
    character
  })
  if (!result.ok) return result
  if (result.value.type !== 'definition') return { ok: false, error: 'io' }
  return { ok: true, value: result.value.value }
}

export async function lspShutdown(): Promise<Result<void>> {
  const result = await lspCall({ operation: 'shutdown' })
  return result.ok ? { ok: true, value: undefined } : result
}

export function formatCode(
  request: FormatRequest
): Promise<Result<FormatResponse>> {
  return runnerCall<FormatResponse>('format_code', { request })
}

export function getPrettierStatus(): Promise<Result<PrettierStatus>> {
  return runnerCall<PrettierStatus>('prettier_status', {})
}

export function installPrettier(): Promise<Result<PrettierInstallResult>> {
  return runnerCall<PrettierInstallResult>('install_prettier', {})
}

export async function isAutoUpdateSupported(): Promise<boolean> {
  try {
    return await invoke<boolean>('is_auto_update_supported')
  } catch {
    return false
  }
}

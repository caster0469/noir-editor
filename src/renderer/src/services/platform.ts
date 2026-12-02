import { Channel, invoke } from '@tauri-apps/api/core'
import { projectProcessRequestSchema, schemas } from '../../../shared/ipc'
import type {
  EnvironmentDetection,
  RequiredTool,
  PreviewRequest,
  ProjectProcessRequest,
  ProjectProcessResponse,
  ErrorCode,
  EventName,
  Events,
  Input,
  NoirAPI,
  Notification,
  Operation,
  Responses,
  Result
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

export function projectProcess(
  request: ProjectProcessRequest
): Promise<Result<ProjectProcessResponse>> {
  const parsed = projectProcessRequestSchema.safeParse(request)
  if (!parsed.success) return Promise.resolve({ ok: false, error: 'invalid' })
  return runnerCall('project_process', { request: parsed.data })
}

export function openLocalUrl(id: number, url: string): Promise<Result<void>> {
  return runnerCall('open_local_url', { id, url })
}

export function livePreview(
  request: PreviewRequest
): Promise<Result<number | null>> {
  return runnerCall('live_preview', { request })
}

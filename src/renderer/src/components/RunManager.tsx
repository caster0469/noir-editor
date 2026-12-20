import {
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  Hammer,
  Monitor,
  Play,
  RefreshCw,
  RotateCw,
  Smartphone,
  Square,
  Tablet
} from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  EnvironmentDetection,
  ErrorCode,
  PreviewRequest,
  Project,
  ProjectDetection,
  ProjectProcessRequest,
  ProjectProcessResponse,
  ProjectProcessStatus,
  RequiredTool
} from '../../../shared/ipc'
import { clientError, unwrap } from '../features/client'
import { LocalUrls } from '../features/localUrls'
import { locale } from '../locales'
import {
  detectEnvironment,
  installTool,
  livePreview,
  noir,
  openLocalUrl,
  projectProcess
} from '../services/platform'
import { IconButton } from './IconButton'

type Log = Extract<ProjectProcessResponse, { type: 'output' }>['value']
type Stream = Log['chunks'][number]['stream']
type LogChunk = { id: number; stream: Stream; text: string }
type Job = {
  status: ProjectProcessStatus
  updated: number
  desktopApp?: boolean
}
type RunScript = Extract<ProjectProcessRequest, { operation: 'run' }>['script']
type Inspection = {
  project: ProjectDetection
  tools: {
    tool: RequiredTool
    result?: EnvironmentDetection
    error?: ErrorCode
  }[]
}

const logLimit = 64
const previewPresets = [
  { id: 'desktop', width: 1280, height: 800, Icon: Monitor },
  { id: 'tablet', width: 768, height: 1024, Icon: Tablet },
  { id: 'mobile', width: 390, height: 844, Icon: Smartphone }
] as const
type PreviewPreset = (typeof previewPresets)[number]['id']
const active = (status?: ProjectProcessStatus) =>
  status?.state === 'running' || status?.state === 'stopping'
const commandLabel = (command: ProjectDetection['commands'][number]) =>
  [command.program, ...command.args].join(' ')
const isTauriCommand = (command: ProjectDetection['commands'][number]) =>
  command.kind === 'run' &&
  ((command.program === 'npm' &&
    command.args[0] === 'run' &&
    command.args[1] === 'tauri' &&
    command.args[2] === 'dev') ||
    (command.program !== 'npm' &&
      command.args[0] === 'tauri' &&
      command.args[1] === 'dev'))
const commandScript = (
  command: ProjectDetection['commands'][number]
): NonNullable<RunScript> | undefined => {
  if (isTauriCommand(command)) return 'tauri'
  if (command.args[0] === 'run') {
    const name = command.args[1]
    if (name === 'dev' || name === 'start') return name
  }
  return undefined
}
const parsePort = (
  value: string
): { valid: true; port?: number } | { valid: false } => {
  const trimmed = value.trim()
  if (!trimmed) return { valid: true }
  if (!/^\d+$/.test(trimmed)) return { valid: false }
  const port = Number(trimmed)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { valid: false }
  }
  return { valid: true, port }
}

function Elapsed({ job }: { job: Job }) {
  const [now, setNow] = useState(() => performance.now())
  const running = active(job.status)
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(performance.now()), 250)
    return () => window.clearInterval(timer)
  }, [running])
  const elapsed =
    job.status.elapsedMs + (running ? Math.max(0, now - job.updated) : 0)
  return (
    <>
      {(elapsed / 1000).toLocaleString(locale.language, {
        maximumFractionDigits: 1
      })}{' '}
      s
    </>
  )
}

function Output({
  log,
  truncated,
  error,
  retry
}: {
  log: LogChunk[]
  truncated: boolean
  error?: ErrorCode
  retry: () => void
}) {
  const t = locale.t.bind(locale)
  const [stream, setStream] = useState<Stream>('stdout')
  const scroll = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (scroll.current && follow.current)
      scroll.current.scrollTop = scroll.current.scrollHeight
  }, [log, stream])

  return (
    <section className="run-output" aria-label={t('runner.output')}>
      <div className="run-controls">
        {(['stdout', 'stderr'] as const).map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={stream === item}
            onClick={() => {
              follow.current = true
              setStream(item)
            }}
          >
            {item}
          </button>
        ))}
        {truncated && <span>{t('runner.truncated')}</span>}
        {error && (
          <>
            <span role="alert">{t(`error.${error}`)}</span>
            <button type="button" onClick={retry}>
              {t('runner.retryOutput')}
            </button>
          </>
        )}
      </div>
      <pre
        ref={scroll}
        tabIndex={0}
        aria-label={stream}
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
          follow.current = scrollHeight - scrollTop - clientHeight < 8
        }}
      >
        {log.map(
          (chunk) =>
            chunk.stream === stream && <span key={chunk.id}>{chunk.text}</span>
        )}
      </pre>
    </section>
  )
}

export default function RunManager({
  project,
  visible,
  outputHost,
  outputVisible,
  showOutput
}: {
  project: Project | null
  visible: boolean
  outputHost: HTMLDivElement | null
  outputVisible: boolean
  showOutput: () => void
}) {
  const t = locale.t.bind(locale)
  const [inspection, setInspection] = useState<Inspection>()
  const [refresh, setRefresh] = useState(0)
  const [inspectionError, setInspectionError] = useState<ErrorCode>()
  const [selection, setSelection] = useState('')
  const [portInput, setPortInput] = useState('')
  const [portError, setPortError] = useState(false)
  const portId = useId()
  const [job, setJob] = useState<Job>()
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState<ErrorCode>()
  const [outputError, setOutputError] = useState<ErrorCode>()
  const [log, setLog] = useState<LogChunk[]>([])
  const [truncated, setTruncated] = useState(false)
  const [retry, setRetry] = useState(0)
  const [urls, setUrls] = useState<string[]>([])
  const [selectedUrl, setSelectedUrl] = useState('')
  const [urlError, setUrlError] = useState<ErrorCode | 'clipboard'>()
  const localUrlId = useId()
  const [previewToken, setPreviewToken] = useState<number | null>(null)
  const [previewVisible, setPreviewVisible] = useState(false)
  const [previewPreset, setPreviewPreset] = useState<PreviewPreset | null>(null)
  const [embeddedRequested, setEmbeddedRequested] = useState(false)
  const [externalPreview, setExternalPreview] = useState(false)
  const lastClosed = useRef(0)
  useEffect(() => {
    const subscription = noir.on('previewClosed', (token) => {
      lastClosed.current = Math.max(lastClosed.current, token)
      setPreviewToken((current) => {
        if (current !== token) return current
        setPreviewVisible(false)
        setPreviewPreset(null)
        return null
      })
    })
    return () => {
      void subscription.then((unsubscribe) => unsubscribe())
    }
  }, [])
  const refreshPending = useRef(false)
  const jobId = job?.status.id

  useEffect(() => {
    if (!visible || !project) return
    let cancelled = false
    void (async () => {
      try {
        const detection = await unwrap(noir.detectProject(undefined))
        if (cancelled) return
        const tools = await Promise.all(
          detection.requiredTools.map(async (tool) => {
            const result = await detectEnvironment(tool, refreshPending.current)
            return result.ok
              ? { tool, result: result.value }
              : { tool, error: result.error }
          })
        )
        if (!cancelled) {
          setInspection({ project: detection, tools })
          setInspectionError(undefined)
          refreshPending.current = false
        }
      } catch (error) {
        if (!cancelled) setInspectionError(clientError(error))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [project, visible, refresh])

  const desktopJob = Boolean(job?.desktopApp)

  useEffect(() => {
    if (jobId === undefined) return
    let disposed = false
    const detector = new LocalUrls()
    const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() }
    // A retry replays the native bounded buffer from its beginning.
    let cursor = 0
    let chunks: LogChunk[] = []
    void (async () => {
      try {
        while (!disposed) {
          const response = await unwrap(
            projectProcess({ operation: 'output', id: jobId, cursor })
          )
          if (disposed) return
          if (response.type !== 'output')
            throw new Error('Invalid output response')
          const output = response.value
          const complete = !active(output.status) && !output.hasMore
          if (output.truncated) {
            decoders.stdout.decode()
            decoders.stderr.decode()
            detector.resetStream('stdout')
            detector.resetStream('stderr')
          }
          const first = output.nextCursor - output.chunks.length
          const next = output.chunks.map(({ stream, bytes }, index) => ({
            stream,
            id: first + index,
            text: decoders[stream].decode(Uint8Array.from(bytes), {
              stream: true
            })
          }))
          if (complete) {
            for (const stream of ['stdout', 'stderr'] as const) {
              const text = decoders[stream].decode()
              if (text)
                next.push({ stream, text, id: output.nextCursor + next.length })
            }
          }
          if (!desktopJob) {
            for (const chunk of next) detector.push(chunk.stream, chunk.text)
            if (complete) {
              detector.push('stdout', '\n')
              detector.push('stderr', '\n')
            }
            setUrls(detector.push('stdout', ''))
          }
          if (chunks.length + next.length > logLimit || output.truncated)
            setTruncated(true)
          if (next.length) {
            chunks = [...chunks, ...next].slice(-logLimit)
            setLog(chunks)
          }
          cursor = output.nextCursor
          const updated = performance.now()
          setJob((current) => {
            if (current?.status.id !== jobId) return current
            // A reply issued before Stop can arrive after its terminal status.
            if (!active(current.status) && active(output.status)) return current
            return { ...current, status: output.status, updated }
          })
          if (complete) return
        }
      } catch (error) {
        if (!disposed) setOutputError(clientError(error))
      }
    })()
    return () => {
      disposed = true
    }
  }, [jobId, retry, desktopJob])

  const commands = inspection?.project.commands ?? []
  const runCommands = commands.filter(
    (command) => command.kind === 'run' && commandScript(command) !== undefined
  )
  const selected =
    runCommands.find((command) => commandScript(command) === selection) ??
    runCommands[0]
  const script = selected ? commandScript(selected) : undefined
  const isDesktopApp = selected ? isTauriCommand(selected) : false
  const status = job?.status
  const running = active(status)
  const currentUrl = urls.includes(selectedUrl) ? selectedUrl : urls[0]

  async function preview(request: PreviewRequest): Promise<boolean> {
    if (pending) return false
    setPending(true)
    setUrlError(undefined)
    setExternalPreview(false)
    try {
      const result = await livePreview(request)
      if (
        (request.operation === 'show' ||
          request.operation === 'showEmbedded') &&
        !result.ok &&
        result.error === 'unsupported'
      ) {
        await unwrap(openLocalUrl(request.id, request.url))
        setPreviewToken(null)
        setPreviewVisible(false)
        setPreviewPreset(null)
        setExternalPreview(true)
      } else if (result.ok) {
        if (
          request.operation === 'show' ||
          request.operation === 'showEmbedded'
        ) {
          setEmbeddedRequested(request.operation === 'showEmbedded')
        }
        const nextToken =
          result.value !== null && result.value > lastClosed.current
            ? result.value
            : null
        if (nextToken === null || nextToken !== previewToken) {
          setPreviewPreset(null)
        }
        setPreviewToken(nextToken)
        setPreviewVisible(nextToken !== null && request.operation !== 'hide')
        return true
      } else {
        if (result.error === 'missing') {
          setPreviewToken(null)
          setPreviewVisible(false)
          setPreviewPreset(null)
        }
        setUrlError(result.error)
      }
    } catch (error) {
      setUrlError(clientError(error))
    } finally {
      setPending(false)
    }
    return false
  }

  function startJob(nextStatus: ProjectProcessStatus, desktopApp = false) {
    setExternalPreview(false)
    setUrls([])
    setSelectedUrl('')
    setUrlError(undefined)
    setLog([])
    setTruncated(false)
    setOutputError(undefined)
    setJob({ status: nextStatus, updated: performance.now(), desktopApp })
    showOutput()
  }

  async function handleInstallTool(tool: RequiredTool) {
    if (pending) return
    setPending(true)
    setActionError(undefined)
    try {
      const response = await unwrap(installTool(tool))
      if (response.type === 'started') startJob(response.value)
    } catch (error) {
      setActionError(clientError(error))
    } finally {
      setPending(false)
    }
  }

  async function control(request: ProjectProcessRequest) {
    if (pending) return
    setPending(true)
    setActionError(undefined)
    try {
      const response = await unwrap(projectProcess(request))
      if (response.type !== 'status') throw new Error('Invalid status response')
      if (request.operation !== 'stop') {
        const desktopApp =
          request.operation === 'run'
            ? request.script === 'tauri'
            : request.operation === 'restart'
              ? Boolean(job?.desktopApp)
              : false
        startJob(response.value, desktopApp)
      } else {
        // The output reader receives the final status and drains the remaining chunks.
        setJob((current) => ({
          ...current,
          status: response.value,
          updated: performance.now()
        }))
      }
    } catch (error) {
      setActionError(clientError(error))
    } finally {
      setPending(false)
    }
  }

  const disabled = pending || running || !inspection || Boolean(inspectionError)
  return (
    <>
      {visible && (
        <aside className="run-manager" aria-label={t('runner.title')}>
          <header className="run-heading">
            <h2>{t('runner.title')}</h2>
            <div className="explorer-tools">
              <IconButton
                label={t('runner.refresh')}
                disabled={!project || pending}
                onClick={() => {
                  setInspection(undefined)
                  setInspectionError(undefined)
                  refreshPending.current = true
                  setRefresh((value) => value + 1)
                }}
              >
                <RefreshCw />
              </IconButton>
            </div>
          </header>
          {!project ? (
            <div className="explorer-empty">
              <p>{t('runner.openProject')}</p>
            </div>
          ) : (
            <div className="run-body">
              {!inspection && !inspectionError && (
                <p role="status">{t('runner.detecting')}</p>
              )}
              {inspectionError && (
                <p role="alert">{t(`error.${inspectionError}`)}</p>
              )}
              {inspection && (
            <>
              <dl>
                <dt>{t('runner.projectType')}</dt>
                <dd>
                  {inspection.project.frameworks
                    .map((name) => t(`runner.frameworks.${name}`))
                    .join(', ') || t('runner.unknown')}
                </dd>
                <dt>{t('runner.packageManager')}</dt>
                <dd>{inspection.project.packageManager ?? '—'}</dd>
              </dl>
              <h3>{t('runner.environment')}</h3>
              {inspection.tools.length ? (
                <ul>
                  {inspection.tools.map(({ tool, result, error }) => (
                    <li
                      key={tool}
                      title={result?.path ?? undefined}
                      className="run-tool-item"
                    >
                      <span className="run-tool-info">
                        <strong>{tool}</strong>{' '}
                        {error
                          ? t(`error.${error}`)
                          : !result?.installed
                            ? t('runner.missing')
                            : result.error
                              ? t(`runner.detectionErrors.${result.error}`)
                              : (result.version ?? t('runner.installed'))}
                      </span>
                      {!error && result && !result.installed && (
                        <button
                          type="button"
                          className="run-tool-install"
                          disabled={pending || running}
                          onClick={() => void handleInstallTool(tool)}
                        >
                          {result.canInstall
                            ? t('runner.installTool')
                            : t('runner.getTool')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t('runner.noTools')}</p>
              )}
              {!inspection.project.dependenciesInstalled &&
                inspection.project.packageManager && (
                  <div className="run-deps-notice">
                    <p>{t('runner.dependenciesMissing')}</p>
                    <button
                      type="button"
                      className="run-control-primary"
                      disabled={disabled}
                      onClick={() => void control({ operation: 'install' })}
                    >
                      <Download aria-hidden="true" />
                      <span>
                        {t('runner.installDependencies', {
                          command: `${inspection.project.packageManager} install`
                        })}
                      </span>
                    </button>
                  </div>
                )}
              <label className="run-command">
                {t('runner.command')}
                <select
                  value={script ?? ''}
                  disabled={!selected || pending}
                  onChange={(event) => {
                    setSelection(event.target.value)
                    setPortError(false)
                  }}
                >
                  {!selected && (
                    <option value="">{t('runner.noCommand')}</option>
                  )}
                  {runCommands.map((command) => {
                    const value = commandScript(command)
                    return (
                      <option key={value} value={value}>
                        {commandLabel(command)}
                      </option>
                    )
                  })}
                </select>
              </label>
              <div className="run-port">
                <label htmlFor={portId}>{t('runner.port')}</label>
                <input
                  id={portId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={65535}
                  step={1}
                  value={portInput}
                  placeholder={t('runner.portPlaceholder')}
                  disabled={!selected || isDesktopApp || pending || running}
                  aria-invalid={portError || undefined}
                  onChange={(event) => {
                    setPortInput(event.target.value)
                    setPortError(false)
                  }}
                />
                {portError && (
                  <p className="run-port-error" role="alert">
                    {t('runner.invalidPort')}
                  </p>
                )}
              </div>
            </>
          )}
          <div className="run-controls">
            <button
              type="button"
              className="run-control-primary"
              disabled={disabled || !script}
              onClick={() => {
                if (!script) return
                if (isDesktopApp) {
                  setPortError(false)
                  void control({ operation: 'run', script })
                  return
                }
                const parsed = parsePort(portInput)
                if (!parsed.valid) {
                  setPortError(true)
                  return
                }
                setPortError(false)
                void control({
                  operation: 'run',
                  script,
                  ...(parsed.port !== undefined ? { port: parsed.port } : {})
                })
              }}
            >
              <Play aria-hidden="true" />
              <span>{t('runner.run')}</span>
            </button>
            <div className="run-control-secondary">
              <button
                type="button"
                disabled={pending || status?.state !== 'running'}
                onClick={() => {
                  if (status) void control({ operation: 'stop', id: status.id })
                }}
              >
                <Square aria-hidden="true" />
                <span>{t('runner.stop')}</span>
              </button>
              <button
                type="button"
                disabled={
                  pending ||
                  !status ||
                  status.state === 'stopping' ||
                  status.action === 'install'
                }
                onClick={() => {
                  if (status)
                    void control({ operation: 'restart', id: status.id })
                }}
              >
                <RotateCw aria-hidden="true" />
                <span>{t('runner.restart')}</span>
              </button>
            </div>
            <div className="run-control-tasks">
              {(['build', 'test'] as const).map((operation) => {
                const command = commands.find(({ kind }) => kind === operation)
                const Icon = operation === 'build' ? Hammer : FlaskConical
                return (
                  <button
                    key={operation}
                    type="button"
                    disabled={disabled || !command}
                    title={command && commandLabel(command)}
                    onClick={() => void control({ operation })}
                  >
                    <Icon aria-hidden="true" />
                    <span>{t(`runner.${operation}`)}</span>
                  </button>
                )
              })}
            </div>
          </div>
          {status?.action === 'run' && !job?.desktopApp && currentUrl && (
            <>
              <div className="run-command">
                <label htmlFor={localUrlId}>{t('runner.localUrl')}</label>
                <div className="run-url-row">
                  <select
                    id={localUrlId}
                    value={currentUrl}
                    onChange={(event) => setSelectedUrl(event.target.value)}
                  >
                    {urls.map((url) => (
                      <option key={url} value={url}>
                        {url}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    label={t('runner.copyUrl')}
                    disabled={pending || status.state !== 'running'}
                    onClick={() => {
                      setUrlError(undefined)
                      void navigator.clipboard
                        .writeText(currentUrl)
                        .catch(() => setUrlError('clipboard'))
                    }}
                  >
                    <Copy />
                  </IconButton>
                  <IconButton
                    label={t('runner.openBrowser')}
                    disabled={pending || status.state !== 'running'}
                    onClick={() => {
                      setUrlError(undefined)
                      void unwrap(openLocalUrl(status.id, currentUrl)).catch(
                        (error) => setUrlError(clientError(error))
                      )
                    }}
                  >
                    <ExternalLink />
                  </IconButton>
                </div>
              </div>
              <div className="run-preview-controls">
                {previewToken !== null && previewVisible ? (
                  <button
                    type="button"
                    className="run-preview-primary"
                    disabled={pending}
                    onClick={() =>
                      void preview({ operation: 'hide', token: previewToken })
                    }
                  >
                    <EyeOff aria-hidden="true" />
                    <span>{t('runner.previewActions.hide')}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="run-preview-primary"
                    disabled={pending || status.state !== 'running'}
                    title={t('runner.previewFallback')}
                    onClick={() =>
                      void preview({
                        operation: 'show',
                        id: status.id,
                        url: currentUrl
                      })
                    }
                  >
                    <Eye aria-hidden="true" />
                    <span>{t('runner.showPreview')}</span>
                  </button>
                )}
                {previewToken !== null && previewVisible && (
                  <>
                    <div className="run-preview-secondary">
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          void preview({
                            operation: 'reload',
                            token: previewToken
                          })
                        }
                      >
                        {t('runner.previewActions.reload')}
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          void preview({
                            operation: 'destroy',
                            token: previewToken
                          })
                        }
                      >
                        {t('runner.previewActions.destroy')}
                      </button>
                    </div>
                    <div
                      className="run-preview-presets"
                      role="group"
                      aria-label={t('runner.previewPresets.label')}
                    >
                      {previewPresets.map(({ id, width, height, Icon }) => {
                        const label = t(`runner.previewPresets.${id}`)
                        const title = `${label} (${width} × ${height})`
                        const isActive = previewPreset === id
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={isActive}
                            aria-label={title}
                            title={title}
                            disabled={pending}
                            onClick={() => {
                              void preview({
                                operation: 'resizeWindow',
                                token: previewToken,
                                width,
                                height
                              }).then((ok) => {
                                if (ok) setPreviewPreset(id)
                              })
                            }}
                          >
                            <Icon aria-hidden="true" />
                            <span>{label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </>
                )}
              </div>
              {import.meta.env.DEV && (
                <div className="run-preview-test">
                  <button
                    type="button"
                    disabled={pending || status.state !== 'running'}
                    onClick={() =>
                      void preview({
                        operation: 'showEmbedded',
                        id: status.id,
                        url: currentUrl,
                        width: 33
                      })
                    }
                  >
                    {t('runner.showEmbeddedPreview')}
                  </button>
                  {embeddedRequested &&
                    previewToken !== null &&
                    previewVisible && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() =>
                          void preview({
                            operation: 'resize',
                            token: previewToken,
                            width: 45
                          })
                        }
                      >
                        {t('runner.resizeEmbeddedPreview')}
                      </button>
                    )}
                </div>
              )}
              {externalPreview && status.state === 'running' && (
                <p role="status">{t('runner.externalPreview')}</p>
              )}
              {urlError && (
                <p role="alert">
                  {urlError === 'clipboard'
                    ? t('terminal.clipboard')
                    : t(`error.${urlError}`)}
                </p>
              )}
            </>
          )}
          {inspection?.project.commands.length ? (
            <p>{t('runner.approval')}</p>
          ) : null}
          {actionError && <p role="alert">{t(`error.${actionError}`)}</p>}
          <dl>
            <dt>{t('runner.status')}</dt>
            <dd role="status">
              {status ? t(`runner.states.${status.state}`) : t('runner.idle')}
            </dd>
            <dt>PID</dt>
            <dd>{status?.pid ?? '—'}</dd>
            <dt>{t('runner.elapsed')}</dt>
            <dd>{job ? <Elapsed key={jobId} job={job} /> : '—'}</dd>
            <dt>{t('runner.exitCode')}</dt>
            <dd>{status?.exitCode ?? '—'}</dd>
          </dl>
            </div>
          )}
        </aside>
      )}
      {outputHost &&
        outputVisible &&
        createPortal(
          <Output
            key={jobId}
            log={log}
            truncated={truncated}
            error={outputError}
            retry={() => {
              setOutputError(undefined)
              setRetry((value) => value + 1)
            }}
          />,
          outputHost
        )}
    </>
  )
}

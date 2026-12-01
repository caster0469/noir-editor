import { ClipboardPaste, Copy, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type {
  ErrorCode,
  Project,
  TerminalSession,
  TerminalShell
} from '../../../shared/ipc'
import type { Preferences } from '../../../shared/settings'
import { clientError, unwrap } from '../features/client'
import { terminalLimit } from '../features/terminal'
import { locale } from '../locales'
import { noir } from '../services/platform'
import { setSession } from '../stores/session'
import { IconButton } from './IconButton'
import { TerminalScreen, type Screen } from './TerminalScreen'

const minimumHeight = 116
const maximumHeight = (parent: number) =>
  Math.max(minimumHeight, Math.floor(parent * 0.7))

export default function TerminalPanel({
  visible,
  project,
  preferences
}: {
  visible: boolean
  project: Project | null
  preferences: Preferences
}) {
  const t = locale.t.bind(locale)
  const panel = useRef<HTMLElement>(null)
  const [screens] = useState(() => new Map<number, Screen>())
  const [height, setHeight] = useState(240)
  const [parentHeight, setParentHeight] = useState(400)
  const [sessions, setSessions] = useState<TerminalSession[]>([])
  const [active, setActive] = useState<number>()
  const [focus, setFocus] = useState(true)
  const [shells, setShells] = useState<TerminalShell[]>([])
  const [selected, setSelected] = useState<TerminalShell>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ErrorCode>()
  const root = project?.path

  useEffect(() => {
    if (!visible || !root) return
    let cancelled = false
    void unwrap(noir.terminalShells(undefined)).then(
      (shells) => {
        if (!cancelled) setShells(shells)
      },
      (error: unknown) => {
        if (!cancelled) setError(clientError(error))
      }
    )
    return () => {
      cancelled = true
    }
  }, [visible, root])

  useEffect(() => {
    const parent = panel.current?.parentElement
    if (!parent || !visible) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setParentHeight(entry.contentRect.height)
    })
    observer.observe(parent)
    return () => observer.disconnect()
  }, [visible])

  const maxHeight = maximumHeight(parentHeight)
  const panelHeight = Math.min(height, maxHeight)
  const resize = (value: number) =>
    setHeight(Math.min(maxHeight, Math.max(minimumHeight, value)))
  const shell = selected && shells.includes(selected) ? selected : shells[0]
  const create = async () => {
    if (!root || !shell || pending || sessions.length >= terminalLimit) return
    setPending(true)
    setError(undefined)
    try {
      const terminal = await unwrap(
        noir.terminalOpen({ shell, size: { cols: 80, rows: 24 } })
      )
      setSessions((sessions) => [...sessions, terminal])
      setFocus(true)
      setActive(terminal.id)
    } catch (error) {
      setError(clientError(error))
    } finally {
      setPending(false)
    }
  }

  const close = async (id: number) => {
    setPending(true)
    setError(undefined)
    try {
      await unwrap(noir.terminalClose(id))
      const remaining = sessions.filter((session) => session.id !== id)
      const next =
        remaining[
          Math.min(
            sessions.findIndex((session) => session.id === id),
            remaining.length - 1
          )
        ]
      setSessions(remaining)
      setFocus(true)
      setActive(next?.id)
    } catch (error) {
      setError(clientError(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <section
      ref={panel}
      className="terminal-panel"
      aria-label={t('terminal.title')}
      hidden={!visible}
      style={{ height: panelHeight }}
    >
      <div
        role="separator"
        aria-label={t('terminal.resize')}
        aria-orientation="horizontal"
        aria-valuemin={minimumHeight}
        aria-valuemax={maxHeight}
        aria-valuenow={panelHeight}
        tabIndex={0}
        className="terminal-divider"
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp') resize(panelHeight + 16)
          else if (event.key === 'ArrowDown') resize(panelHeight - 16)
          else if (event.key === 'Home') resize(minimumHeight)
          else if (event.key === 'End') resize(maxHeight)
          else return
          event.preventDefault()
        }}
        onPointerDown={(event) => {
          if (event.button === 0)
            event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (
            event.currentTarget.hasPointerCapture(event.pointerId) &&
            panel.current
          )
            resize(
              Math.round(
                panel.current.getBoundingClientRect().bottom - event.clientY
              )
            )
        }}
        onLostPointerCapture={() =>
          panel.current
            ?.querySelector<HTMLElement>('.terminal-divider')
            ?.focus()
        }
      />
      <div className="terminal-toolbar">
        <div
          className="terminal-tabs"
          role="tablist"
          aria-label={t('terminal.title')}
        >
          {sessions.map((session, index) => (
            <button
              key={session.id}
              type="button"
              role="tab"
              id={`terminal-tab-${session.id}`}
              aria-controls={`terminal-screen-${session.id}`}
              aria-selected={active === session.id}
              tabIndex={active === session.id ? 0 : -1}
              onClick={(event) => {
                setFocus(event.detail > 0)
                setActive(session.id)
              }}
              onKeyDown={(event) => {
                let next: number
                if (event.key === 'ArrowLeft')
                  next = (index + sessions.length - 1) % sessions.length
                else if (event.key === 'ArrowRight')
                  next = (index + 1) % sessions.length
                else if (event.key === 'Home') next = 0
                else if (event.key === 'End') next = sessions.length - 1
                else return
                event.preventDefault()
                setFocus(false)
                setActive(sessions[next]?.id)
                const tabs =
                  event.currentTarget.parentElement?.querySelectorAll('button')
                tabs?.item(next)?.focus()
              }}
            >
              {t(`terminal.shells.${session.shell}`)} {session.id}
            </button>
          ))}
        </div>
        <select
          aria-label={t('terminal.shell')}
          value={shell ?? ''}
          disabled={!root || !shells.length || pending}
          onChange={(event) =>
            setSelected(shells.find((shell) => shell === event.target.value))
          }
        >
          {!shells.length && <option value="">{t('terminal.shell')}</option>}
          {shells.map((shell, index) => (
            <option key={shell} value={shell}>
              {index === 0
                ? t('terminal.defaultShell', {
                    shell: t(`terminal.shells.${shell}`)
                  })
                : t(`terminal.shells.${shell}`)}
            </option>
          ))}
        </select>
        <IconButton
          label={t('terminal.add')}
          disabled={
            !root || !shell || pending || sessions.length >= terminalLimit
          }
          onClick={() => void create()}
        >
          <Plus size={15} />
        </IconButton>
        <IconButton
          label={t('terminal.copy')}
          disabled={active === undefined}
          onClick={() => active !== undefined && screens.get(active)?.copy()}
        >
          <Copy size={14} />
        </IconButton>
        <IconButton
          label={t('terminal.paste')}
          disabled={active === undefined}
          onClick={() => active !== undefined && screens.get(active)?.paste()}
        >
          <ClipboardPaste size={14} />
        </IconButton>
        <IconButton
          label={t('terminal.close')}
          disabled={active === undefined || pending}
          onClick={() => active !== undefined && void close(active)}
        >
          <Trash2 size={14} />
        </IconButton>
        <IconButton
          label={t('terminal.hide')}
          onClick={() => setSession({ terminalPanel: 'hidden' })}
        >
          <X size={15} />
        </IconButton>
      </div>
      {error && (
        <div className="terminal-notice" role="alert">
          {t(`error.${error}`)}
        </div>
      )}
      {sessions.length === 0 && (
        <p className="terminal-empty">
          {t(!root ? 'terminal.openProject' : 'terminal.empty')}
        </p>
      )}
      {sessions.map((session) => (
        <TerminalScreen
          key={session.id}
          session={session}
          visible={visible && active === session.id}
          focus={focus}
          preferences={preferences}
          screens={screens}
        />
      ))}
    </section>
  )
}

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { TerminalSession } from '../../../shared/ipc'
import type { Preferences } from '../../../shared/settings'
import { useEffect, useRef, useState } from 'react'
import { unwrap } from '../features/client'
import {
  terminalChunk,
  terminalInputLimit,
  terminalOptions
} from '../features/terminal'
import { locale } from '../locales'
import { noir } from '../services/platform'
import { isMac } from './Welcome'
import '@xterm/xterm/css/xterm.css'

export type Screen = {
  copy: () => void
  paste: () => void
}

export function TerminalScreen({
  session,
  visible,
  focus,
  preferences,
  screens
}: {
  session: TerminalSession
  visible: boolean
  focus: boolean
  preferences: Preferences
  screens: Map<number, Screen>
}) {
  const element = useRef<HTMLDivElement>(null)
  const view = useRef<{ terminal: Terminal; fit: FitAddon } | null>(null)
  const [notice, setNotice] = useState<
    'ended' | 'io' | 'clipboard' | 'inputLimit' | 'dropped'
  >()
  const { id } = session

  useEffect(() => {
    const host = element.current
    if (!host) return
    const terminal = new Terminal({
      scrollback: 2000,
      cursorBlink: true,
      linkHandler: { activate: () => {} }
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(host)
    view.current = { terminal, fit }
    // Program output cannot request clipboard access or navigate the editor.
    terminal.parser.registerOscHandler(52, () => true)

    let disposed = false
    let ended = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const encoder = new TextEncoder()
    const queue: Uint8Array[] = []
    let pending = 0
    let sending = false

    const drain = async () => {
      sending = true
      while (queue.length && !disposed && !ended) {
        const bytes = queue[0]
        if (!bytes) break
        try {
          const result = await noir.terminalWrite({
            id,
            bytes: Array.from(bytes)
          })
          if (!result.ok && result.error === 'tooLarge') {
            await new Promise((resolve) => setTimeout(resolve, 20))
            continue
          }
          if (!result.ok) throw new Error(result.error)
          pending -= bytes.length
          queue.shift()
        } catch {
          if (!disposed && !ended) setNotice('io')
          queue.length = 0
          pending = 0
        }
      }
      sending = false
    }
    const send = (bytes: Uint8Array) => {
      if (disposed || ended || !bytes.length) return
      if (bytes.length + pending > terminalInputLimit) {
        setNotice('inputLimit')
        return
      }
      pending += bytes.length
      for (let offset = 0; offset < bytes.length; offset += terminalChunk)
        queue.push(bytes.subarray(offset, offset + terminalChunk))
      if (!sending) void drain()
    }
    terminal.onData((text) => {
      if (text.length > terminalInputLimit) setNotice('inputLimit')
      else send(encoder.encode(text))
    })
    terminal.onBinary((data) =>
      send(Uint8Array.from(data, (byte) => byte.charCodeAt(0)))
    )
    terminal.onResize(({ cols, rows }) => {
      if (ended) return
      void unwrap(noir.terminalResize({ id, size: { cols, rows } })).catch(
        () => {
          if (!disposed && !ended) setNotice('io')
        }
      )
    })

    const copy = async () => {
      if (!terminal.hasSelection()) return
      try {
        await navigator.clipboard.writeText(terminal.getSelection())
      } catch {
        if (!disposed) setNotice('clipboard')
      }
    }
    const paste = async () => {
      if (ended) return
      try {
        const text = await navigator.clipboard.readText()
        if (!disposed && !ended) terminal.paste(text)
      } catch {
        if (!disposed) setNotice('clipboard')
      }
    }
    screens.set(id, { copy: () => void copy(), paste: () => void paste() })
    terminal.attachCustomKeyEventHandler((event) => {
      if (
        event.type !== 'keydown' ||
        event.isComposing ||
        event.keyCode === 229
      )
        return true
      const modifier = isMac
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey && event.shiftKey
      if (!modifier || event.altKey) return true
      const key = event.key.toLowerCase()
      if (key === 'c' || key === 'v') {
        event.preventDefault()
        if (!event.repeat) void (key === 'c' ? copy() : paste())
        return false
      }
      return true
    })

    const poll = async () => {
      try {
        const output = await unwrap(noir.terminalRead(id))
        if (disposed) return
        if (output.dropped) {
          terminal.reset()
          setNotice('dropped')
        }
        const next = () => {
          if (disposed) return
          if (output.ended) {
            ended = true
            terminal.options.disableStdin = true
            queue.length = 0
            setNotice('ended')
          } else {
            const delay = output.bytes.length
              ? 0
              : host.getClientRects().length
                ? 35
                : 160
            timer = setTimeout(() => void poll(), delay)
          }
        }
        if (output.bytes.length)
          terminal.write(Uint8Array.from(output.bytes), next)
        else next()
      } catch {
        if (!disposed) setNotice('io')
      }
    }
    void poll()
    return () => {
      disposed = true
      clearTimeout(timer)
      screens.delete(id)
      view.current = null
      terminal.dispose()
    }
  }, [id, screens])

  useEffect(() => {
    const instance = view.current
    if (instance) {
      instance.terminal.options = terminalOptions(preferences)
      instance.terminal.textarea?.setAttribute(
        'aria-label',
        locale.t('terminal.input')
      )
    }
  }, [preferences])

  useEffect(() => {
    const host = element.current
    const instance = view.current
    if (!visible || !host || !instance) return
    const resize = () => {
      const size = instance.fit.proposeDimensions()
      if (size)
        instance.terminal.resize(
          Math.min(size.cols, 500),
          Math.min(size.rows, 300)
        )
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()
    return () => observer.disconnect()
  }, [visible, preferences])

  useEffect(() => {
    if (visible && focus) view.current?.terminal.focus()
  }, [visible, focus])

  return (
    <div
      id={`terminal-screen-${id}`}
      className="terminal-screen"
      role="tabpanel"
      aria-labelledby={`terminal-tab-${id}`}
      hidden={!visible}
    >
      <div ref={element} className="terminal-emulator" />
      {notice && (
        <div className="terminal-notice" role="status">
          {locale.t(`terminal.${notice}`)}
        </div>
      )}
    </div>
  )
}

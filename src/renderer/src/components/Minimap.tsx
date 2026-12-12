import type { Text } from '@codemirror/state'
import { useCallback, useEffect, useRef } from 'react'
import type { LspDiagnostic } from '../../../shared/ipc'
import { currentView, subscribeEditorView } from '../features/editors'
import { locale } from '../locales'

const MAX_LINE_PITCH = 3
const MIN_SLIDER_HEIGHT = 14
const PAD_X = 6
const RIGHT_GUTTER = 6
const MARKER_WIDTH = 5
const MIN_MARKER_HEIGHT = 3
const MAX_SAMPLE_CHARS = 100

type MinimapProps = {
  tabId: number
  diagnostics?: LspDiagnostic[]
  theme: 'dark' | 'light'
  tabSize: number
}

type LayoutMetrics = {
  contentHeight: number
  sliderTop: number
  sliderHeight: number
  maxScroll: number
}

type DiagnosticSpan = {
  y: number
  height: number
}

function mergeSpans(spans: DiagnosticSpan[]): DiagnosticSpan[] {
  if (spans.length <= 1) return spans
  const sorted = [...spans].sort((a, b) => a.y - b.y)
  const merged: DiagnosticSpan[] = []
  for (const current of sorted) {
    const last = merged[merged.length - 1]
    if (last && current.y <= last.y + last.height) {
      last.height =
        Math.max(last.y + last.height, current.y + current.height) - last.y
    } else {
      merged.push({ y: current.y, height: current.height })
    }
  }
  return merged
}

function measureLineSpan(
  doc: Text,
  lineNumber: number,
  tabSize: number
): { startCol: number; endCol: number } | null {
  const line = doc.line(lineNumber)
  if (line.from === line.to) return null
  const snippet = doc.sliceString(
    line.from,
    Math.min(line.to, line.from + MAX_SAMPLE_CHARS)
  )
  let col = 0
  let startCol = -1
  let endCol = 0

  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i]
    if (ch === ' ') {
      col += 1
    } else if (ch === '\t') {
      col += tabSize - (col % tabSize)
    } else {
      if (startCol === -1) startCol = col
      col += 1
      endCol = col
    }
    if (col >= MAX_SAMPLE_CHARS) break
  }

  if (startCol === -1 || endCol <= startCol) return null
  return { startCol, endCol: Math.min(endCol, MAX_SAMPLE_CHARS) }
}

export function Minimap({ tabId, diagnostics, theme, tabSize }: MinimapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rafRef = useRef<number | null>(null)
  const draggingRef = useRef(false)
  const hoveredRef = useRef(false)
  const dragOffsetRef = useRef(0)
  const metricsRef = useRef<LayoutMetrics>({
    contentHeight: 0,
    sliderTop: 0,
    sliderHeight: MIN_SLIDER_HEIGHT,
    maxScroll: 0
  })

  const draw = useCallback(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    const view = currentView()
    if (!container || !canvas) return

    const width = container.clientWidth
    const height = container.clientHeight
    if (width <= 0 || height <= 0) return

    const dpr = window.devicePixelRatio || 1
    const pixelWidth = Math.round(width * dpr)
    const pixelHeight = Math.round(height * dpr)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    if (!view) return

    const styles = getComputedStyle(container)
    const textColor =
      styles.getPropertyValue('--text').trim() ||
      (theme === 'light' ? '#1f2328' : '#d4d4d4')
    const errorColor =
      styles.getPropertyValue('--minimap-error').trim() ||
      (theme === 'light' ? '#d32f2f' : '#f14c4c')
    const warningColor =
      styles.getPropertyValue('--minimap-warning').trim() ||
      (theme === 'light' ? '#c27803' : '#e5b54c')

    const doc = view.state.doc
    const totalLines = Math.max(1, doc.lines)
    const pitch = Math.min(MAX_LINE_PITCH, height / totalLines)
    const contentHeight = totalLines * pitch
    const codeWidth = Math.max(8, width - PAD_X - RIGHT_GUTTER)
    const barHeight = Math.max(1, Math.min(1.6, pitch * 0.65))

    ctx.fillStyle = textColor
    ctx.globalAlpha = theme === 'light' ? 0.42 : 0.38

    if (totalLines <= height) {
      for (let i = 0; i < totalLines; i++) {
        const span = measureLineSpan(doc, i + 1, tabSize)
        if (!span) continue
        const x = PAD_X + (span.startCol / MAX_SAMPLE_CHARS) * codeWidth
        const w = Math.max(
          2,
          ((span.endCol - span.startCol) / MAX_SAMPLE_CHARS) * codeWidth
        )
        ctx.fillRect(x, i * pitch, w, barHeight)
      }
    } else {
      const rows = Math.floor(height)
      for (let py = 0; py < rows; py++) {
        const lineNum = Math.min(
          totalLines,
          Math.floor((py / height) * totalLines) + 1
        )
        const span = measureLineSpan(doc, lineNum, tabSize)
        if (!span) continue
        const x = PAD_X + (span.startCol / MAX_SAMPLE_CHARS) * codeWidth
        const w = Math.max(
          2,
          ((span.endCol - span.startCol) / MAX_SAMPLE_CHARS) * codeWidth
        )
        ctx.fillRect(x, py, w, 1)
      }
    }

    if (diagnostics?.length) {
      const warningSpans: DiagnosticSpan[] = []
      const errorSpans: DiagnosticSpan[] = []

      for (const diag of diagnostics) {
        if (diag.severity !== 'error' && diag.severity !== 'warning') continue
        const startLine = Math.max(
          0,
          Math.min(totalLines - 1, diag.range.start.line)
        )
        const rawEndLine =
          diag.range.end.line > diag.range.start.line &&
          diag.range.end.character === 0
            ? diag.range.end.line - 1
            : diag.range.end.line
        const endLine = Math.max(
          startLine,
          Math.min(totalLines - 1, rawEndLine)
        )

        const rawStartY = (startLine / totalLines) * contentHeight
        const rawEndY = ((endLine + 1) / totalLines) * contentHeight
        const markerHeight = Math.max(MIN_MARKER_HEIGHT, rawEndY - rawStartY)
        const y = Math.min(rawStartY, Math.max(0, height - markerHeight))

        const span = { y, height: markerHeight }
        if (diag.severity === 'error') {
          errorSpans.push(span)
        } else {
          warningSpans.push(span)
        }
      }

      const mergedWarnings = mergeSpans(warningSpans)
      const mergedErrors = mergeSpans(errorSpans)

      const bandAlpha = theme === 'light' ? 0.16 : 0.22
      const markerAlpha = 0.95
      const markerX = Math.max(0, width - MARKER_WIDTH)

      ctx.fillStyle = warningColor
      ctx.globalAlpha = bandAlpha
      for (const span of mergedWarnings) {
        ctx.fillRect(0, span.y, width, span.height)
      }

      ctx.fillStyle = errorColor
      ctx.globalAlpha = bandAlpha
      for (const span of mergedErrors) {
        ctx.fillRect(0, span.y, width, span.height)
      }

      ctx.fillStyle = warningColor
      ctx.globalAlpha = markerAlpha
      for (const span of mergedWarnings) {
        ctx.fillRect(markerX, span.y, MARKER_WIDTH, span.height)
      }

      ctx.fillStyle = errorColor
      ctx.globalAlpha = markerAlpha
      for (const span of mergedErrors) {
        ctx.fillRect(markerX, span.y, MARKER_WIDTH, span.height)
      }
    }

    const scroller = view.scrollDOM
    const scrollHeight = Math.max(1, scroller.scrollHeight)
    const clientHeight = Math.max(1, scroller.clientHeight)
    const scrollTop = Math.max(0, scroller.scrollTop)
    const maxScroll = Math.max(0, scrollHeight - clientHeight)
    const rawSliderHeight = (clientHeight / scrollHeight) * contentHeight
    const sliderHeight = Math.min(
      contentHeight,
      Math.max(MIN_SLIDER_HEIGHT, rawSliderHeight)
    )
    const scrollRatio = maxScroll > 0 ? Math.min(1, scrollTop / maxScroll) : 0
    const sliderTop = scrollRatio * Math.max(0, contentHeight - sliderHeight)

    metricsRef.current = {
      contentHeight,
      sliderTop,
      sliderHeight,
      maxScroll
    }

    const active = draggingRef.current || hoveredRef.current
    ctx.fillStyle = textColor
    ctx.globalAlpha = active
      ? theme === 'light'
        ? 0.22
        : 0.2
      : theme === 'light'
        ? 0.14
        : 0.12
    ctx.fillRect(0, sliderTop, width, sliderHeight)

    ctx.strokeStyle = textColor
    ctx.globalAlpha = active
      ? theme === 'light'
        ? 0.52
        : 0.48
      : theme === 'light'
        ? 0.36
        : 0.32
    ctx.lineWidth = 1
    ctx.strokeRect(0.5, sliderTop + 0.5, width - 1, Math.max(1, sliderHeight - 1))
    ctx.globalAlpha = 1
  }, [diagnostics, theme, tabSize])

  const scheduleDraw = useCallback(() => {
    if (rafRef.current !== null) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      draw()
    })
  }, [draw])

  useEffect(() => {
    scheduleDraw()
  }, [tabId, diagnostics, theme, tabSize, scheduleDraw])

  useEffect(() => {
    let scroller: HTMLElement | undefined
    let content: HTMLElement | undefined
    const onScroll = () => scheduleDraw()
    const resizeObserver = new ResizeObserver(() => scheduleDraw())
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current)
    }

    const attachScroller = () => {
      const view = currentView()
      const nextScroller = view?.scrollDOM
      const nextContent = view?.contentDOM
      if (nextScroller !== scroller) {
        if (scroller) {
          scroller.removeEventListener('scroll', onScroll)
          resizeObserver.unobserve(scroller)
        }
        scroller = nextScroller
        if (scroller) {
          scroller.addEventListener('scroll', onScroll, { passive: true })
          resizeObserver.observe(scroller)
        }
      }
      if (nextContent !== content) {
        if (content) resizeObserver.unobserve(content)
        content = nextContent
        if (content) resizeObserver.observe(content)
      }
    }

    attachScroller()
    const unsubscribe = subscribeEditorView(() => {
      attachScroller()
      scheduleDraw()
    })

    return () => {
      unsubscribe()
      scroller?.removeEventListener('scroll', onScroll)
      resizeObserver.disconnect()
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [scheduleDraw])

  const scrollToSliderTop = (
    targetSliderTop: number,
    behavior: ScrollBehavior
  ) => {
    const view = currentView()
    if (!view) return
    const { contentHeight, sliderHeight, maxScroll } = metricsRef.current
    const range = Math.max(0, contentHeight - sliderHeight)
    const clampedTop = Math.max(0, Math.min(range, targetSliderTop))
    const ratio = range > 0 ? clampedTop / range : 0
    const targetScrollTop = ratio * maxScroll
    view.scrollDOM.scrollTo({ top: targetScrollTop, behavior })
  }

  return (
    <div
      ref={containerRef}
      className="editor-minimap"
      role="presentation"
      aria-label={locale.t('minimapLabel')}
      onPointerEnter={() => {
        hoveredRef.current = true
        scheduleDraw()
      }}
      onPointerLeave={() => {
        hoveredRef.current = false
        scheduleDraw()
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const container = containerRef.current
        if (!container) return
        event.preventDefault()
        container.setPointerCapture(event.pointerId)
        draggingRef.current = true

        const rect = container.getBoundingClientRect()
        const y = event.clientY - rect.top
        const { sliderTop, sliderHeight } = metricsRef.current

        if (y >= sliderTop && y <= sliderTop + sliderHeight) {
          dragOffsetRef.current = y - sliderTop
        } else {
          dragOffsetRef.current = sliderHeight / 2
          scrollToSliderTop(y - dragOffsetRef.current, 'smooth')
        }
        scheduleDraw()
      }}
      onPointerMove={(event) => {
        if (!draggingRef.current) return
        const container = containerRef.current
        if (!container) return
        const rect = container.getBoundingClientRect()
        const y = event.clientY - rect.top
        scrollToSliderTop(y - dragOffsetRef.current, 'instant')
      }}
      onPointerUp={(event) => {
        if (!draggingRef.current) return
        draggingRef.current = false
        if (containerRef.current?.hasPointerCapture(event.pointerId)) {
          containerRef.current.releasePointerCapture(event.pointerId)
        }
        scheduleDraw()
      }}
      onPointerCancel={(event) => {
        if (!draggingRef.current) return
        draggingRef.current = false
        if (containerRef.current?.hasPointerCapture(event.pointerId)) {
          containerRef.current.releasePointerCapture(event.pointerId)
        }
        scheduleDraw()
      }}
      onWheel={(event) => {
        const view = currentView()
        if (!view) return
        view.scrollDOM.scrollTop += event.deltaY
      }}
    >
      <canvas ref={canvasRef} className="editor-minimap-canvas" />
    </div>
  )
}

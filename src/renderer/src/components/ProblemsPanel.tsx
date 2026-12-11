import { AlertTriangle, CircleX, Info } from 'lucide-react'
import { useMemo } from 'react'
import type { LspDiagnostic } from '../../../shared/ipc'
import { openPathAt, run } from '../features/actions'
import { within } from '../features/client'
import { locale } from '../locales'
import { useSession } from '../stores/session'

type ProblemEntry = {
  path: string
  label: string
  diagnostic: LspDiagnostic
}

export default function ProblemsPanel() {
  const diagnostics = useSession((state) => state.diagnostics)
  const project = useSession((state) => state.project)
  const tsStatus = useSession((state) => state.lspStatus.typeScript)
  const t = locale.t.bind(locale)

  const items = useMemo<ProblemEntry[]>(() => {
    const entries: ProblemEntry[] = []
    for (const [path, list] of Object.entries(diagnostics)) {
      if (!list.length) continue
      const label =
        project && within(project.path, path)
          ? path.slice(project.path.length).replace(/^[\\/]/, '')
          : (path.split(/[\\/]/).at(-1) ?? path)
      const sorted = [...list].sort(
        (a, b) =>
          a.range.start.line - b.range.start.line ||
          a.range.start.character - b.range.start.character
      )
      for (const diagnostic of sorted) {
        entries.push({ path, label, diagnostic })
      }
    }
    entries.sort((a, b) => a.label.localeCompare(b.label))
    return entries
  }, [diagnostics, project])

  return (
    <section
      className="problems-panel"
      aria-label={t('problems.title')}
    >
      {tsStatus?.state === 'notInstalled' && (
        <div className="problems-notice" role="status">
          <Info size={14} />
          <span>{t('problems.notInstalled')}</span>
        </div>
      )}
      {items.length === 0 ? (
        <div className="problems-empty">{t('problems.empty')}</div>
      ) : (
        <ul className="problems-list">
          {items.map((item, index) => {
            const line = item.diagnostic.range.start.line + 1
            const column = item.diagnostic.range.start.character + 1
            const severity = item.diagnostic.severity
            return (
              <li key={`${item.path}:${line}:${column}:${index}`}>
                <button
                  type="button"
                  className={`problem-item is-${severity}`}
                  onClick={() =>
                    void run(() => openPathAt(item.path, line, column))
                  }
                >
                  <span className="problem-icon" aria-hidden="true">
                    {severity === 'error' ? (
                      <CircleX size={14} />
                    ) : severity === 'warning' ? (
                      <AlertTriangle size={14} />
                    ) : (
                      <Info size={14} />
                    )}
                  </span>
                  <span className="problem-message">
                    {item.diagnostic.message}
                  </span>
                  {item.diagnostic.source && (
                    <span className="problem-source">
                      {item.diagnostic.source}
                      {item.diagnostic.code
                        ? `(${item.diagnostic.code})`
                        : ''}
                    </span>
                  )}
                  <span className="problem-location">
                    {item.label} [{line}, {column}]
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

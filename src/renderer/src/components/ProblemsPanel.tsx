import { AlertTriangle, CircleAlert, Info } from 'lucide-react'
import { useMemo } from 'react'
import type { LspDiagnostic } from '../../../shared/ipc'
import { openPathAt, run } from '../features/actions'
import { locale } from '../locales'
import { useSession } from '../stores/session'

type ProblemEntry = {
  path: string
  displayPath: string
  diagnostic: LspDiagnostic
}

function relativeDisplayPath(path: string, root: string | undefined): string {
  if (!root) return path
  const normalizedRoot = root.endsWith('/') || root.endsWith('\\') ? root : `${root}/`
  if (path.startsWith(normalizedRoot)) return path.slice(normalizedRoot.length)
  const normalizedWinRoot = root.endsWith('\\') ? root : `${root}\\`
  if (path.startsWith(normalizedWinRoot)) return path.slice(normalizedWinRoot.length)
  return path
}

export function ProblemsPanel() {
  const diagnostics = useSession((state) => state.diagnostics)
  const project = useSession((state) => state.project)
  const tsStatus = useSession((state) => state.lspStatus.typescript)
  const t = locale.t.bind(locale)

  const items = useMemo<ProblemEntry[]>(() => {
    const list: ProblemEntry[] = []
    for (const [path, entries] of Object.entries(diagnostics)) {
      if (!entries.length) continue
      const displayPath = relativeDisplayPath(path, project?.path)
      for (const diagnostic of entries) {
        list.push({ path, displayPath, diagnostic })
      }
    }
    list.sort((a, b) => {
      if (a.path !== b.path) return a.path.localeCompare(b.path)
      if (a.diagnostic.startLine !== b.diagnostic.startLine)
        return a.diagnostic.startLine - b.diagnostic.startLine
      return a.diagnostic.startCharacter - b.diagnostic.startCharacter
    })
    return list
  }, [diagnostics, project?.path])

  return (
    <section className="problems-panel" aria-label={t('problems.title')}>
      {tsStatus?.state === 'notInstalled' && (
        <div className="problems-notice">{t('problems.notInstalled')}</div>
      )}
      {items.length === 0 ? (
        <p className="problems-empty">{t('problems.empty')}</p>
      ) : (
        <div className="problems-list" role="list">
          {items.map((item, index) => {
            const { severity, message, startLine, startCharacter, source, code } =
              item.diagnostic
            const line = startLine + 1
            const column = startCharacter + 1
            return (
              <button
                key={`${item.path}:${line}:${column}:${index}`}
                type="button"
                role="listitem"
                className={`problem-item is-${severity}`}
                onClick={() =>
                  void run(() => openPathAt(item.path, line, column))
                }
              >
                <span className="problem-icon" aria-hidden="true">
                  {severity === 'error' ? (
                    <CircleAlert size={13} />
                  ) : severity === 'warning' ? (
                    <AlertTriangle size={13} />
                  ) : (
                    <Info size={13} />
                  )}
                </span>
                <span className="problem-message">{message}</span>
                {(source || code) && (
                  <span className="problem-source">
                    {[source, code].filter(Boolean).join(' ')}
                  </span>
                )}
                <span className="problem-location">
                  {item.displayPath}:{line}:{column}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}

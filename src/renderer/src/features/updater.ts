import { relaunch } from '@tauri-apps/plugin-process'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { locale } from '../locales'
import {
  githubOpenPullRequestUrl,
  isAutoUpdateSupported
} from '../services/platform'
import { session, setSession } from '../stores/session'

export const RELEASES_LATEST_URL =
  'https://github.com/caster0469/noir-editor/releases/latest'

let pendingUpdate: Update | null = null
let startupCheckStarted = false
let startupPromptShown = false
let inFlightCheck: Promise<void> | null = null
let manualCheckRequested = false

function formatUpdaterError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  const t = locale.t.bind(locale)

  if (
    lower.includes('latest.json') ||
    lower.includes('404') ||
    lower.includes('not found') ||
    lower.includes('valid release json')
  ) {
    return t('updates.errors.notPublished')
  }

  if (
    lower.includes('signature') ||
    lower.includes('pubkey') ||
    lower.includes('minisign') ||
    lower.includes('verify')
  ) {
    return t('updates.errors.signature')
  }

  if (
    lower.includes('network') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('dns') ||
    lower.includes('connect') ||
    lower.includes('error sending request') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return t('updates.errors.network')
  }

  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? ''
  const summary =
    firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine
  return summary
    ? t('updates.errors.generic', { message: summary })
    : t('updates.errors.unknown')
}

export async function checkForUpdates(options?: {
  silent?: boolean
}): Promise<void> {
  const silent = options?.silent ?? false
  const current = session().updater

  if (current.status === 'downloading' || current.status === 'installing') {
    return
  }

  if (silent) {
    if (startupCheckStarted || inFlightCheck) return
    startupCheckStarted = true
  } else {
    manualCheckRequested = true
    if (inFlightCheck) {
      setSession((state) => ({
        updater: {
          ...state.updater,
          status: 'checking',
          errorMessage: undefined
        }
      }))
      return inFlightCheck
    }
    setSession((state) => ({
      updater: {
        ...state.updater,
        status: 'checking',
        errorMessage: undefined
      }
    }))
  }

  const isStartupCheck = silent && !manualCheckRequested

  inFlightCheck = (async () => {
    let autoUpdateSupported = session().updater.autoUpdateSupported
    try {
      autoUpdateSupported = await isAutoUpdateSupported()
      const update = await check()
      if (update) {
        pendingUpdate = update
        const shouldPrompt = isStartupCheck && !startupPromptShown
        if (shouldPrompt) {
          startupPromptShown = true
        }
        setSession({
          updater: {
            status: 'available',
            availableVersion: update.version,
            autoUpdateSupported
          },
          ...(shouldPrompt ? { showUpdatePrompt: true } : {})
        })
      } else {
        pendingUpdate = null
        setSession({
          updater: {
            status: manualCheckRequested ? 'upToDate' : 'idle',
            autoUpdateSupported
          }
        })
      }
    } catch (error) {
      if (!manualCheckRequested) {
        setSession((state) => ({
          updater: {
            ...state.updater,
            autoUpdateSupported
          }
        }))
        return
      }
      setSession({
        updater: {
          status: 'error',
          errorMessage: formatUpdaterError(error),
          autoUpdateSupported
        }
      })
    }
  })().finally(() => {
    inFlightCheck = null
    manualCheckRequested = false
  })

  return inFlightCheck
}

export async function downloadAndInstallUpdate(): Promise<void> {
  const current = session().updater
  if (
    !pendingUpdate ||
    !current.autoUpdateSupported ||
    current.status === 'downloading' ||
    current.status === 'installing'
  ) {
    return
  }

  let downloaded = 0
  let total: number | undefined

  setSession({
    updater: {
      ...current,
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: undefined,
      errorMessage: undefined
    }
  })

  try {
    await pendingUpdate.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data.contentLength ?? undefined
        downloaded = 0
        setSession((state) => ({
          updater: {
            ...state.updater,
            status: 'downloading',
            downloadedBytes: 0,
            totalBytes: total
          }
        }))
      } else if (event.event === 'Progress') {
        downloaded += event.data.chunkLength
        setSession((state) => ({
          updater: {
            ...state.updater,
            status: 'downloading',
            downloadedBytes: downloaded,
            totalBytes: total
          }
        }))
      } else if (event.event === 'Finished') {
        setSession((state) => ({
          updater: {
            ...state.updater,
            status: 'installing'
          }
        }))
      }
    })
    setSession((state) => ({
      updater: {
        ...state.updater,
        status: 'installing'
      }
    }))
    await relaunch()
  } catch (error) {
    setSession((state) => ({
      updater: {
        ...state.updater,
        status: 'error',
        errorMessage: formatUpdaterError(error)
      }
    }))
  }
}

export function openReleaseDownloadPage(): void {
  void githubOpenPullRequestUrl(RELEASES_LATEST_URL)
}

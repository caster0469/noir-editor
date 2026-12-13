import { relaunch } from '@tauri-apps/plugin-process'
import { check, type Update } from '@tauri-apps/plugin-updater'
import {
  getUpdaterEnvironment,
  githubOpenPullRequestUrl
} from '../services/platform'
import { session, setSession } from '../stores/session'

export const RELEASES_LATEST_URL =
  'https://github.com/caster0469/noir-editor/releases/latest'

let pendingUpdate: Update | null = null
let startupChecked = false

export async function checkForUpdates(options?: {
  silent?: boolean
}): Promise<void> {
  const silent = options?.silent ?? false
  if (silent && startupChecked) return
  if (silent) startupChecked = true

  if (!silent) {
    setSession((state) => ({
      updater: {
        ...state.updater,
        status: 'checking',
        errorMessage: undefined
      }
    }))
  }

  let isLinuxDeb = session().updater.isLinuxDeb
  try {
    const env = await getUpdaterEnvironment()
    isLinuxDeb = env.os === 'linux' && !env.isAppImage

    const update = await check()
    if (update) {
      pendingUpdate = update
      setSession({
        updater: {
          status: 'available',
          availableVersion: update.version,
          isLinuxDeb
        }
      })
    } else {
      pendingUpdate = null
      setSession({
        updater: {
          status: silent ? 'idle' : 'upToDate',
          isLinuxDeb
        }
      })
    }
  } catch (error) {
    if (silent) {
      setSession((state) => ({
        updater: {
          ...state.updater,
          isLinuxDeb
        }
      }))
      return
    }
    const message = error instanceof Error ? error.message : String(error)
    setSession({
      updater: {
        status: 'error',
        errorMessage: message,
        isLinuxDeb
      }
    })
  }
}

export async function downloadAndInstallUpdate(): Promise<void> {
  const current = session().updater
  if (!pendingUpdate || current.isLinuxDeb) return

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
            status: 'ready'
          }
        }))
      }
    })
    await relaunch()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    setSession((state) => ({
      updater: {
        ...state.updater,
        status: 'error',
        errorMessage: message
      }
    }))
  }
}

export function openReleaseDownloadPage(): void {
  void githubOpenPullRequestUrl(RELEASES_LATEST_URL)
}

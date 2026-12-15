import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Project } from '../../../shared/ipc'
import type { Tab } from '../stores/tabs'

const STORAGE_KEY = 'noir.session.v1'
const MAX_STORED_PROJECTS = 24

export interface ProjectSession {
  tabs: string[]
  active: string | null
}

export interface StoredSession {
  lastProject: string | null
  projects: Record<string, ProjectSession>
}

export function isInitialWindow(): boolean {
  try {
    return getCurrentWindow().label === 'editor-1'
  } catch {
    return true
  }
}

export function readStoredSession(): StoredSession {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { lastProject: null, projects: {} }
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') {
      return { lastProject: null, projects: {} }
    }
    const record = parsed as Record<string, unknown>
    const lastProject =
      typeof record.lastProject === 'string' && record.lastProject.length > 0
        ? record.lastProject
        : null
    const projects: Record<string, ProjectSession> = {}
    if (record.projects && typeof record.projects === 'object') {
      for (const [key, value] of Object.entries(
        record.projects as Record<string, unknown>
      )) {
        if (!key || !value || typeof value !== 'object') continue
        const entry = value as Record<string, unknown>
        const tabs = Array.isArray(entry.tabs)
          ? entry.tabs.filter(
              (item): item is string =>
                typeof item === 'string' && item.length > 0
            )
          : []
        const active =
          typeof entry.active === 'string' && entry.active.length > 0
            ? entry.active
            : null
        projects[key] = { tabs, active }
      }
    }
    return { lastProject, projects }
  } catch {
    return { lastProject: null, projects: {} }
  }
}

export function saveSessionSnapshot(
  project: Project | null,
  tabs: Tab[],
  activeId: number | null
) {
  try {
    const initialWindow = isInitialWindow()
    if (!project && !initialWindow) return

    const current = readStoredSession()
    const nextProjects: Record<string, ProjectSession> = {
      ...current.projects
    }

    if (project) {
      const tabPaths = tabs
        .map((tab) => tab.file.path)
        .filter((path) => path.length > 0)
      const activePath =
        tabs.find((tab) => tab.id === activeId)?.file.path ?? null
      delete nextProjects[project.path]
      nextProjects[project.path] = {
        tabs: tabPaths,
        active: activePath
      }
      const keys = Object.keys(nextProjects)
      if (keys.length > MAX_STORED_PROJECTS) {
        for (const oldKey of keys.slice(
          0,
          keys.length - MAX_STORED_PROJECTS
        )) {
          delete nextProjects[oldKey]
        }
      }
    }

    const next: StoredSession = {
      lastProject: project ? project.path : null,
      projects: nextProjects
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage errors when localStorage is unavailable or full.
  }
}

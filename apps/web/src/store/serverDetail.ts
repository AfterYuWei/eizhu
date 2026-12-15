import { workspaceGeneration } from '@/lib/workspaceScope'
import { create } from 'zustand'
import { serverDetailApi } from '@/api/serverDetail'
import { editApi } from '@/api/edit'
import { openEditorFile } from '@/lib/editorWindow'
import { useProfileStore } from '@/store/profile'
import type { ServerInfo } from '@/api/serverDetail'
import { DesktopError, normalizeCommandError } from '@eizhu/contracts'

// --- File tree node (supports lazy-loaded children) ---

export interface FileTreeNode {
  name: string
  path: string
  isDir: boolean
  size: number
  modTime: string
  mode?: string
  children: FileTreeNode[] | null // null = not loaded yet
  loading: boolean
  error: string | null
}

// --- Per-terminal detail state ---

interface ServerDetailState {
  sessionId: string | null
  status: 'idle' | 'connecting' | 'connected' | 'disconnected'
  error: string | null
  info: ServerInfo
  files: FileTreeNode[]
  requestId: number
  homeDir: string
  currentPath: string
  showHidden: boolean
  selected: Set<string>
  loading: boolean
  profileId: string
  terminalId: string
}

// --- Store ---

interface ServerDetailStore {
  /** Per-terminal detail state, keyed by tabId. */
  details: Record<string, ServerDetailState>

  // Actions
  connect: (tabId: string, profileId: string, terminalId: string) => Promise<void>
  disconnect: (tabId: string) => void
  ensureConnected: (tabId: string) => Promise<void>
  getInfo: (tabId: string) => Promise<void>
  listFiles: (tabId: string, path: string) => Promise<void>
  navigateToParent: (tabId: string) => void
  openEditor: (tabId: string, path: string) => void
  markDisconnected: (tabId: string, error?: string) => void
  getStatus: (tabId: string) => ServerDetailState
  // Selection
  select: (tabId: string, path: string, opts?: { additive?: boolean }) => void
  clearSelection: (tabId: string) => void
  getSelectedNodes: (tabId: string) => FileTreeNode[]
  // File operations
  mkdir: (tabId: string, path: string) => Promise<void>
  createFile: (tabId: string, filePath: string) => Promise<void>
  rename: (tabId: string, oldPath: string, newPath: string) => Promise<void>
  deleteSelected: (tabId: string, paths: string[]) => Promise<void>
  toggleShowHidden: (tabId: string) => void
  refresh: (tabId: string) => Promise<void>
}

const emptyInfo = (): ServerInfo => ({
  hostname: '',
  os: '',
  icon: '',
  kernel: '',
  arch: '',
  uptime: '',
  load_avg: '',
  load_avg_detail: '',
  cpus: 0,
  cpu_mhz: 0,
})

const defaultState = (): ServerDetailState => ({
  sessionId: null,
  status: 'idle',
  error: null,
  info: emptyInfo(),
  files: [],
  requestId: 0,
  homeDir: '/',
  currentPath: '/',
  showHidden: false,
  selected: new Set(),
  loading: false,
  profileId: '',
  terminalId: '',
})

function mapEntriesToNodes(entries: Awaited<ReturnType<typeof serverDetailApi.listFiles>>['entries']): FileTreeNode[] {
  return entries
    .sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    .map((e) => ({
      name: e.name,
      path: e.path,
      isDir: e.is_dir,
      size: e.size,
      modTime: e.mod_time,
      mode: e.mode,
      children: null,
      loading: false,
      error: null,
    }))
}

let nextRequestId = 0
const connectionLossCodes = new Set([
  'SSH_NOT_CONNECTED', 'SFTP_NOT_CONNECTED', 'NOT_FOUND', 'CANCELLED', 'SSH_EXEC_TIMEOUT',
  'CONNECTION_LOST', 'SFTP_TIMEOUT',
])

export const useServerDetailStore = create<ServerDetailStore>((set, get) => ({
  details: {},

  connect: async (tabId, profileId, terminalId) => {
    const current = get().details[tabId]
    if (current?.terminalId === terminalId && current.profileId === profileId) return
    if (current) get().disconnect(tabId)
    set((state) => ({
      details: { ...state.details, [tabId]: { ...defaultState(), profileId, terminalId, currentPath: '' } },
    }))
    await get().ensureConnected(tabId)
  },

  disconnect: (tabId) => {
    const detail = get().details[tabId]
    if (!detail) return
    if (detail.sessionId) void serverDetailApi.closeSession(detail.sessionId).catch(console.error)

    set((s) => {
      const details = { ...s.details }
      delete details[tabId]
      return { details }
    })
  },

  ensureConnected: async (tabId: string) => {
    const generation = workspaceGeneration()
    const requestId = ++nextRequestId
    const detail = get().details[tabId]
    if (!detail) return
    if (detail.status === 'connecting' || detail.status === 'connected') return

    set((s) => ({
      details: {
        ...s.details,
        [tabId]: {
          ...s.details[tabId],
          status: 'connecting',
          requestId,
          error: null,
        },
      },
    }))

    try {
      if (detail.sessionId) {
        serverDetailApi.closeSession(detail.sessionId).catch(console.error)
      }

      const res = await serverDetailApi.createSession(detail.profileId, detail.terminalId)
      if (generation !== workspaceGeneration() || get().details[tabId]?.requestId !== requestId) {
        void serverDetailApi.closeSession(res.session_id).catch(console.error)
        return
      }
      const homeDir = res.home_dir || '/'

      set((s) => {
        const current = s.details[tabId]
        if (!current) return s
        return {
          details: {
            ...s.details,
            [tabId]: {
              ...current,
              sessionId: res.session_id,
              status: 'connected',
              homeDir,
              currentPath: current.currentPath || homeDir,
            },
          },
        }
      })

      void get().getInfo(tabId)
      const next = get().details[tabId]
      if (next?.sessionId === res.session_id) {
        void get().listFiles(tabId, next.currentPath || next.homeDir)
      }
    } catch (err) {
      if (generation !== workspaceGeneration() || get().details[tabId]?.requestId !== requestId) return
      const msg = err instanceof Error ? err.message : '连接失败'
      set((s) => {
        const current = s.details[tabId]
        if (!current) return s
        return {
          details: {
            ...s.details,
            [tabId]: {
              ...current,
              sessionId: null,
              status: 'disconnected',
              error: msg,
            },
          },
        }
      })
    }
  },

  getInfo: async (tabId: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId) return
    const sessionId = detail.sessionId
    const requestId = detail.requestId

    try {
      const info = await serverDetailApi.getInfo(sessionId)
      set((s) => {
        const current = s.details[tabId]
        if (!current || current.sessionId !== sessionId || current.requestId !== requestId) return s
        return {
          details: {
            ...s.details,
            [tabId]: { ...current, info },
          },
        }
      })
      if (info.icon && get().details[tabId]?.sessionId === sessionId && get().details[tabId]?.requestId === requestId) {
        void useProfileStore.getState().updateDetectedIcon(detail.profileId, info.icon)
      }
    } catch (err) {
      console.error('Failed to fetch server info:', err)
    }
  },

  listFiles: async (tabId: string, path: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId || detail.status !== 'connected') return
    const sessionId = detail.sessionId
    const requestId = detail.requestId
    const showHidden = detail.showHidden

    set((s) => {
      const current = s.details[tabId]
      if (!current || current.sessionId !== sessionId) return s
      return {
        details: {
          ...s.details,
          [tabId]: {
            ...current,
            currentPath: path,
            error: null,
            selected: current.currentPath === path ? current.selected : new Set(),
            loading: true,
          },
        },
      }
    })

    try {
      const res = await serverDetailApi.listFiles(sessionId, path, showHidden)
      const files = mapEntriesToNodes(res.entries)

      set((s) => {
        const current = s.details[tabId]
        // A newer shell CWD or manual navigation owns the displayed directory.
        if (!current || current.sessionId !== sessionId || current.requestId !== requestId || current.currentPath !== path) return s
        return {
          details: {
            ...s.details,
            [tabId]: {
              ...current,
              currentPath: path,
              files,
              selected: new Set(files.filter((file) => current.selected.has(file.path)).map((file) => file.path)),
              loading: false,
            },
          },
        }
      })
    } catch (err) {
      const error = normalizeCommandError(err)
      const disconnected = connectionLossCodes.has(error.error.code)
      set((s) => {
        const current = s.details[tabId]
        if (!current || current.sessionId !== sessionId || current.requestId !== requestId || current.currentPath !== path) return s
        return {
          details: {
            ...s.details,
            [tabId]: {
              ...current,
              files: [],
              error: error.message,
              loading: false,
              ...(disconnected ? { status: 'disconnected', currentPath: detail.currentPath, requestId: ++nextRequestId } : {}),
            },
          },
        }
      })
    }
  },

  navigateToParent: (tabId: string) => {
    const detail = get().details[tabId]
    if (!detail) return

    const currentPath = detail.currentPath
    if (currentPath === '/' || currentPath === '') return

    const parentPath = currentPath.substring(0, currentPath.lastIndexOf('/')) || '/'
    void get().listFiles(tabId, parentPath)
  },

  openEditor: (tabId: string, path: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId) return
    void openEditorFile(detail.sessionId, 'serverDetail', path)
  },

  markDisconnected: (tabId: string, error?: string) => {
    set((s) => {
      const detail = s.details[tabId]
      if (!detail || detail.status === 'disconnected') return s
      return {
        details: {
          ...s.details,
          [tabId]: {
            ...detail,
            status: 'disconnected',
            requestId: ++nextRequestId,
            loading: false,
            selected: new Set(),
            error: error ?? '文件连接已断开',
          },
        },
      }
    })
  },

  getStatus: (tabId: string) => get().details[tabId] ?? defaultState(),

  select: (tabId: string, path: string, opts?: { additive?: boolean }) => {
    set((s) => {
      const detail = s.details[tabId]
      if (!detail) return s

      let newSelected: Set<string>
      if (opts?.additive) {
        newSelected = new Set(detail.selected)
        if (newSelected.has(path)) {
          newSelected.delete(path)
        } else {
          newSelected.add(path)
        }
      } else {
        newSelected = new Set([path])
      }

      return {
        details: {
          ...s.details,
          [tabId]: { ...detail, selected: newSelected },
        },
      }
    })
  },

  clearSelection: (tabId: string) => {
    set((s) => {
      const detail = s.details[tabId]
      if (!detail) return s
      return {
        details: {
          ...s.details,
          [tabId]: { ...detail, selected: new Set() },
        },
      }
    })
  },

  getSelectedNodes: (tabId: string) => {
    const detail = get().details[tabId]
    if (!detail) return []
    return detail.files.filter((node) => detail.selected.has(node.path))
  },

  mkdir: async (tabId: string, path: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId || detail.status !== 'connected')
      throw new DesktopError({ code: 'SFTP_NOT_CONNECTED', message: '文件连接尚未就绪，请稍后重试' })
    try {
      await serverDetailApi.mkdir(detail.sessionId, path)
    } catch (err) {
      const error = normalizeCommandError(err)
      if (!connectionLossCodes.has(error.error.code)) throw error
      if (get().details[tabId]?.requestId === detail.requestId) get().markDisconnected(tabId)
      throw new DesktopError({ code: error.error.code, message: '文件连接已断开，请确认目录是否已创建后再试' })
    }
    if (get().details[tabId]?.requestId !== detail.requestId) return
    const parentPath = path.substring(0, path.lastIndexOf('/')) || '/'
    await get().listFiles(tabId, parentPath)
  },

  createFile: async (tabId: string, filePath: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId) return
    try {
      await editApi.writeFile(detail.sessionId, filePath, { content: '', expected_mod_time: '' })
      const parentPath = filePath.substring(0, filePath.lastIndexOf('/')) || '/'
      await get().listFiles(tabId, parentPath)
    } catch (err) {
      console.error('createFile failed', err)
      throw err
    }
  },

  rename: async (tabId: string, oldPath: string, newPath: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId) return
    try {
      await serverDetailApi.rename(detail.sessionId, oldPath, newPath)
      const parentPath = oldPath.substring(0, oldPath.lastIndexOf('/')) || '/'
      await get().listFiles(tabId, parentPath)
    } catch (err) {
      console.error('rename failed', err)
      throw err
    }
  },

  deleteSelected: async (tabId: string, paths: string[]) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId || paths.length === 0) return
    try {
      await serverDetailApi.delete(detail.sessionId, paths)
      const parentPath = paths[0].substring(0, paths[0].lastIndexOf('/')) || '/'
      await get().listFiles(tabId, parentPath)
    } catch (err) {
      console.error('delete failed', err)
      throw err
    }
  },

  toggleShowHidden: (tabId: string) => {
    const detail = get().details[tabId]
    if (!detail) return
    const newShowHidden = !detail.showHidden
    set((s) => ({
      details: {
        ...s.details,
        [tabId]: { ...s.details[tabId], showHidden: newShowHidden },
      },
    }))
    void get().listFiles(tabId, detail.currentPath || detail.homeDir)
  },

  refresh: async (tabId: string) => {
    const detail = get().details[tabId]
    if (!detail?.sessionId) return
    await get().listFiles(tabId, detail.currentPath || detail.homeDir)
  },
}))

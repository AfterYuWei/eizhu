import { createStore,type StoreApi } from 'zustand'
import { sftpApi } from '@/api/sftp'
import { profileApi } from '@/api/profile'
import { openEditorFile } from '@/lib/editorWindow'
import type {
SftpEntry,
SftpServer,
SftpTreeNode,
TransferTask,
TransferDirection,
ConflictResolution,
SftpConflictInfo,
DirectoryTransferMode,
} from '@/types/sftp'
import { workspaceGeneration } from '@/lib/workspaceScope'
import { mergeTransferTasks } from '@/lib/transferTasks'
import { toast } from 'sonner'
import { DesktopError, normalizeCommandError } from '@eizhu/contracts'

/* ────────────────────────────────────────────────────────────────
 * The local machine, modelled as a server so both panes are symmetric.
 * ──────────────────────────────────────────────────────────────── */

export const LOCAL_SERVER: SftpServer = {
  id: 'local',
  name: '本机',
  host: 'localhost',
  port: 0,
  username: 'me',
}

/* ────────────────────────────────────────────────────────────────
 * Path & tree helpers (exported for components — pure functions)
 * ──────────────────────────────────────────────────────────────── */

/** Parent directory of an absolute path. `/a/b` → `/a`, `/a` → `/`, `/` → `/`. */
export function parentPath(path: string): string {
  const directory = path.replace(/\/+$/, '')
  const idx = directory.lastIndexOf('/')
  return idx <= 0 ? '/' : directory.slice(0, idx)
}

export interface TreeNode {
  entry: SftpEntry
  children: TreeNode[]
}

/** Build a TreeNode tree from the backend's SftpTreeNode response. */
function buildTreeNode(node: SftpTreeNode): TreeNode {
  const children = (node.children ?? []).map(buildTreeNode)
  return {
    entry: {
      name: node.name,
      path: node.path,
      is_dir: node.is_dir,
      size: node.size,
      mod_time: node.mod_time,
      mode: node.mode,
    },
    children,
  }
}

/** Flatten a tree into a flat list of all entries. */
export function flattenEntries(root: TreeNode): SftpEntry[] {
  const out: SftpEntry[] = []
  const walk = (n: TreeNode) => {
    out.push(n.entry)
    n.children.forEach(walk)
  }
  root.children.forEach(walk)
  return out
}

/** Folders that must be expanded to reveal `path` (all ancestor prefixes
 *  excluding the path itself). */
export function ancestorsOf(path: string): string[] {
  if (path === '/' || path === '') return []
  const parts = path.split('/').filter(Boolean)
  const res: string[] = []
  let acc = ''
  for (const p of parts) {
    acc += '/' + p
    res.push(acc)
  }
  return res.slice(0, -1)
}

/* ────────────────────────────────────────────────────────────────
 * Store — symmetric dual-pane, each pane holds multi-server tabs.
 * Each tab carries its OWN session, path, view mode, cached entries,
 * and selection so state is fully per-tab.
 * ──────────────────────────────────────────────────────────────── */

export type SftpViewMode = 'list' | 'tree'
export type PaneSide = 'left' | 'right'

export interface SftpDragSession {
  sourcePane: PaneSide
  sourceTabId: string
  sourceSessionId: string
  entries: SftpEntry[]
}

export interface SftpDropTarget {
  pane: PaneSide
  tabId: string
  sessionId: string
  destDir: string
  serverName: string
  kind: 'current' | 'folder' | 'breadcrumb' | 'tab' | 'tree'
  copyModifier?: boolean
}

/** A path can appear in several drop surfaces at once (for example `..` and
 *  the matching breadcrumb). Match the whole surface identity so only the
 *  element currently under the pointer is highlighted. */
export function matchesDropTarget(
  target: SftpDropTarget | null,
  pane: PaneSide,
  tabId: string,
  kind: SftpDropTarget['kind'],
  destDir?: string,
): boolean {
  return target?.pane === pane
    && target.tabId === tabId
    && target.kind === kind
    && (destDir === undefined || target.destDir === destDir)
}

export interface PendingDirectoryDrop {
  drag: SftpDragSession
  target: SftpDropTarget
}

export function normalizeDraggedEntries(entries: SftpEntry[]): SftpEntry[] {
  const unique = Array.from(new Map(entries.map((entry) => [entry.path, entry])).values())
  return unique.filter((entry) => !unique.some((candidate) =>
    candidate.is_dir && candidate.path !== entry.path && pathWithin(entry.path, candidate.path)
  ))
}

export function pathWithin(candidate: string, root: string): boolean {
  const cleanRoot = root === '/' ? '/' : root.replace(/\/$/, '')
  return candidate === cleanRoot || (cleanRoot !== '/' && candidate.startsWith(`${cleanRoot}/`))
}

export function dropAction(drag: SftpDragSession, target: SftpDropTarget, copyModifier: boolean): 'copy' | 'move' {
  return drag.sourceSessionId === target.sessionId && !copyModifier ? 'move' : 'copy'
}

export function validateDrop(drag: SftpDragSession, target: SftpDropTarget, copyModifier: boolean): string | null {
  if (!target.sessionId) return '目标标签页尚未连接'
  if (drag.sourceSessionId !== target.sessionId) return null
  for (const entry of drag.entries) {
    if (entry.is_dir && pathWithin(target.destDir, entry.path)) return '不能将文件夹放入自身或其子目录'
    if (!copyModifier && parentPath(entry.path) === target.destDir) return '文件已位于目标目录'
  }
  return null
}

/** Dragover fires many times per second. Avoid publishing an unchanged target
 *  because every publication makes both file panes render again. */
function sameDropTarget(a: SftpDropTarget | null, b: SftpDropTarget | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.pane === b.pane
    && a.tabId === b.tabId
    && a.sessionId === b.sessionId
    && a.destDir === b.destDir
    && a.serverName === b.serverName
    && a.kind === b.kind
    && Boolean(a.copyModifier) === Boolean(b.copyModifier)
}

/** Stored when a transfer is blocked by destination conflicts. The UI renders
 *  a conflict dialog from `conflicts`; the user's choice is fed back via
 *  resolveConflict(), which retries the transfer with the chosen strategy. */
interface LegacyPendingConflict {
  conflicts: SftpConflictInfo[]
  operation: 'transfer' | 'move'
  // Original request context used to retry after resolution
  sourceSessionId: string
  targetSessionId: string
  paths: string[]
  destDir: string
  targetPane: PaneSide
  targetTabId: string
  direction: TransferDirection
  directoryMode?: DirectoryTransferMode
}
export type PendingConflict = LegacyPendingConflict | { taskId: string; operation: 'transfer'; conflicts: SftpConflictInfo[]; directoryMode?: DirectoryTransferMode }

/** Dialog state types for file operations */
export interface NewFileDialogState {
  pane: PaneSide
}

export interface NewFolderDialogState {
  pane: PaneSide
}

export interface RenameDialogState {
  pane: PaneSide
  path: string
  currentName: string
}

export interface DeleteConfirmState {
  pane: PaneSide
  entries: SftpEntry[]
}

export interface PendingSftpHostKey {
  sessionId: string
  pane: PaneSide
  tabId: string
  serverName: string
  fingerprint: string
  knownFingerprint?: string
}

/** One open connection (a server) inside a pane. Owns its session, path,
 *  view mode, cached entries, and selection. */
export interface SftpTab {
  id: string
  server: SftpServer
  sessionId: string | null
  path: string
  view: SftpViewMode
  showHidden: boolean    // whether to show hidden files (starting with .)
  selected: Set<string>
  entries: SftpEntry[]    // cached list-view entries
  tree: TreeNode | null   // cached tree-view root
  connecting: boolean
  connectionLost: boolean
  connectionErrorCode?: string
  loading: boolean
  error: string | null
  // Monotonic counter to dedupe in-flight list requests: only the latest
  // request's result is applied, preventing stale responses from overwriting
  // newer data (e.g. rapid double-click navigation).
  fetchSeq: number
}

export interface SftpStore {
  pendingAuth:(import('@/types/sessionMessage').AuthenticationRequestPayload&{sessionId:string})|null
  dispose:()=>Promise<void>
  leftTabs: SftpTab[]
  activeLeftTabId: string
  rightTabs: SftpTab[]
  activeRightTabId: string

  transfers: TransferTask[]
  servers: SftpServer[]
  serversLoading: boolean
  dragSession: SftpDragSession | null
  dropTarget: SftpDropTarget | null
  pendingDirectoryDrop: PendingDirectoryDrop | null
  /** 桌面外部文件拖入的悬停目标。 */
  externalHover: { target: SftpDropTarget; count: number } | null
  pendingHostKey: PendingSftpHostKey | null

  // Per-pane actions
  navigate: (pane: PaneSide, path: string) => Promise<void>
  refresh: (pane: PaneSide) => Promise<void>
  acceptSessionStatus: (sessionId: string, status: string) => void
  select: (pane: PaneSide, path: string, opts?: { additive?: boolean }) => void
  clearSelection: (pane: PaneSide) => void
  selectAll: (pane: PaneSide) => void
  toggleView: (pane: PaneSide) => Promise<void>
  setView: (pane: PaneSide, v: SftpViewMode) => Promise<void>
  toggleShowHidden: (pane: PaneSide) => Promise<void>
  closeTab: (pane: PaneSide, tabId: string) => void
  setActiveTab: (pane: PaneSide, tabId: string) => void
  connectServer: (pane: PaneSide, server: SftpServer) => Promise<void>
  loadServers: () => Promise<void>
  decideHostKey: (decision: 'trust_once' | 'trust_permanently' | 'reject') => Promise<void>

  // File operations
  mkdir: (pane: PaneSide, path: string) => Promise<void>
  createFile: (pane: PaneSide, filePath: string) => Promise<void>
  rename: (pane: PaneSide, oldPath: string, newPath: string) => Promise<void>
  deleteSelected: (pane: PaneSide) => Promise<void>

  // Transfers
  beginDrag: (drag: SftpDragSession) => void
  setDropTarget: (target: SftpDropTarget | null) => void
  cancelDrag: () => void
  commitDrop: (copyModifier: boolean) => Promise<boolean>
  importExternalPaths: (
    paths: string[],
    target: Pick<SftpDropTarget, 'sessionId' | 'destDir'>,
    owner?: Pick<SftpDropTarget, 'pane' | 'tabId'>,
  ) => Promise<TransferTask[]>
  downloadToLocal: (sessionId: string, paths: string[]) => Promise<boolean>
  uploadExternalFiles: (files: File[], target: SftpDropTarget) => Promise<void>
  setExternalHover: (target: SftpDropTarget | null, count: number) => void
  resolveDirectoryDrop: (mode: DirectoryTransferMode | null) => Promise<void>
  moveEntries: (pane: PaneSide, paths: string[], destDir: string) => Promise<void>
  transferEntries: (
    sourcePane: PaneSide,
    paths: string[],
    targetPane: PaneSide,
    targetTabId: string,
    destDir: string,
  ) => Promise<void>
  reloadTransfers: () => Promise<void>
  acceptTransferTasks: (tasks: TransferTask[], target?: { pane: PaneSide; tabId: string }) => void
  openTransferConflict: (id: string) => Promise<void>
  pauseTransfer: (id: string) => Promise<void>
  connectTransferEndpoints: (id: string) => Promise<void>
  resumeTransfer: (id: string, restart?: boolean, file?: File) => Promise<void>
  cancelTransfer: (id: string) => Promise<void>
  clearCompleted: () => Promise<void>

  /** Pending conflict info (non-null when the conflict dialog should be
   *  shown). Stores the original request context so resolveConflict can retry
   *  with the chosen strategy. */
  pendingConflict: PendingConflict | null
  /** Dismiss the conflict dialog without resolving (cancels the transfer). */
  dismissConflict: () => void
  /** Resolve a pending conflict with the chosen strategy and resume the
   *  transfer. */
  resolveConflict: (resolution: ConflictResolution) => Promise<void>

  // Dialog states
  newFileDialog: NewFileDialogState | null
  newFolderDialog: NewFolderDialogState | null
  renameDialog: RenameDialogState | null
  deleteConfirm: DeleteConfirmState | null

  // Dialog actions
  openNewFileDialog: (pane: PaneSide) => void
  openNewFolderDialog: (pane: PaneSide) => void
  openRenameDialog: (pane: PaneSide, entry: SftpEntry) => void
  openDeleteConfirm: (pane: PaneSide, entries?: SftpEntry[]) => void
  closeDialogs: () => void

  // 领域事件 progress callbacks (called by useSftpTransfer hook)
  updateTransferProgress: (taskId: string, transferred: number, size: number, speed: number, status: string) => void
  completeTransfer: (taskId: string, status: string, finishedAt: number) => void
  failTransfer: (taskId: string, status: string, errorMessage: string) => void

  // --- Built-in editor (deprecated: use editor store instead) ---
  /** @deprecated Use useEditorStore.openFile() instead */
  openEditor: (pane: PaneSide, path: string) => Promise<void>
}

function makeTabId(): string {
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

function makeTab(server: SftpServer): SftpTab {
  return {
    id: makeTabId(),
    server,
    sessionId: null,
    path: '/',
    view: 'list',
    showHidden: false,
    selected: new Set(),
    entries: [],
    tree: null,
    connecting: false,
    connectionLost: false,
    loading: false,
    error: null,
    fetchSeq: 0,
  }
}

/** The zustand store API type for an SFTP instance. */
export type SftpStoreApi = StoreApi<SftpStore>

export interface SftpStoreOptions {
  /** The desktop file manager starts with the local filesystem. */
  includeLocalTab?: boolean
}

/**
 * 创建当前工作空间的 SFTP 状态；由工作空间页面控制器持有并显式释放。
 */
export function createSftpStore(options: SftpStoreOptions = {}): SftpStoreApi {
  let disposed=false
  let disposal: Promise<void> | undefined
  const connections = new Map<string, Promise<void>>()
  const transferTargets = new Map<string, { pane: PaneSide; tabId: string }>()
  const conflictRequests = new Set<string>()
  let transferTimer: ReturnType<typeof setTimeout> | undefined
  let transferPoll: Promise<void> | undefined
  const pollTransfers = () => {
    if (disposed || generation !== workspaceGeneration() || transferTimer || transferPoll) return
    if (!api.getState().transfers.some((task) => ['queued', 'transferring'].includes(task.status))) return
    transferTimer = setTimeout(() => {
      transferTimer = undefined
      if (disposed || generation !== workspaceGeneration()) return
      if (!api.getState().transfers.some((task) => ['queued', 'transferring'].includes(task.status))) return
      transferPoll = sftpApi.listTransfers().then((tasks) => {
        if (!disposed && generation === workspaceGeneration()) api.getState().acceptTransferTasks(tasks)
      }).catch(() => undefined).finally(() => {
        transferPoll = undefined
        pollTransfers()
      })
    }, 800)
  }
  const connect = (get: GetState, set: SetState, pane: PaneSide, id: string, server: SftpServer, restorePath?: string) => {
    if (disposed || generation !== workspaceGeneration()) return Promise.resolve()
    const pending = connections.get(id)
    if (pending) return pending
    const task = connectAndNavigate(get, set, pane, id, server, restorePath).finally(() => connections.delete(id))
    connections.set(id, task)
    return task
  }
  const generation = workspaceGeneration()
  const includeLocalTab = options.includeLocalTab ?? true
  const initialLocalTab = includeLocalTab ? makeTab(LOCAL_SERVER) : null
  const ensureLocalSession = async () => {
    const localTab = () => {
      const state = api.getState()
      for (const pane of ['left', 'right'] as const) {
        const tab = tabsOf(state, pane).tabs.find((tab) => tab.server.id === LOCAL_SERVER.id && tab.sessionId && !tab.connectionLost)
        if (tab?.sessionId) return { sessionId: tab.sessionId, pane, tabId: tab.id }
      }
    }
    if (disposed || generation !== workspaceGeneration()) return
    if (!localTab()) await api.getState().connectServer('left', LOCAL_SERVER)
    if (disposed || generation !== workspaceGeneration()) return
    const local = localTab()
    if (!local) throw new Error('本机文件会话连接失败')
    return local
  }

  const api = createStore<SftpStore>((set, get) => ({
    dispose: () => {
      if (disposal) return disposal
      disposed = true
      clearTimeout(transferTimer)
      transferTimer = undefined
      transferTargets.clear()
      const sessions = new Set([...get().leftTabs, ...get().rightTabs].flatMap((tab) => tab.sessionId ? [tab.sessionId] : []))
      set({ leftTabs: [], rightTabs: [], activeLeftTabId: '', activeRightTabId: '', pendingAuth: null, pendingHostKey: null, externalHover: null })
      disposal = Promise.allSettled([
        ...[...sessions].map((id) => sftpApi.closeSession(id).catch((cause: unknown) => {
          const error = cause as { code?: string; error?: { code?: string } }
          // 切换通知到达时，业务进程可能已经释放了整个旧空间。
          if (!['NOT_FOUND', 'WORKSPACE_CHANGED'].includes(error?.code ?? error?.error?.code ?? '')) throw cause
        })),
        ...connections.values(),
        ...(transferPoll ? [transferPoll] : []),
      ]).then((results) => {
        const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
        if (errors.length) throw new AggregateError(errors, 'SFTP 资源释放失败')
      })
      return disposal
    },
    leftTabs: initialLocalTab ? [initialLocalTab] : [],
    activeLeftTabId: initialLocalTab?.id ?? '',
    rightTabs: [],
    activeRightTabId: '',

    transfers: [],
    servers: [],
    serversLoading: false,
    pendingConflict: null,
    dragSession: null,
    dropTarget: null,
    externalHover: null,
    pendingDirectoryDrop: null,
    pendingHostKey: null,
    pendingAuth:null,

    // Dialog states
    newFileDialog: null,
    newFolderDialog: null,
    renameDialog: null,
    deleteConfirm: null,

    loadServers: async () => {
      set({ serversLoading: true })
      try {
        const profiles = await profileApi.list()
        const servers: SftpServer[] = profiles.map((p) => ({
          id: p.id,
          name: p.name,
          host: p.host,
          port: p.port,
          username: p.username,
          groupId: p.group_id,
          icon: p.icon,
        }))
        set({ servers, serversLoading: false })
      } catch {
        set({ serversLoading: false })
      }
    },

    decideHostKey: async (decision) => {
      const pending = get().pendingHostKey
      if (!pending) return
      await sftpApi.decideHostKey(pending.sessionId, pending.fingerprint, decision)
      set({ pendingHostKey: null })
    },

    connectServer: async (pane, server) => {
      if(disposed||generation!==workspaceGeneration())return
      const { tabs } = tabsOf(get(), pane)
      const existing = tabs.find((t) => t.server.id === server.id)
      if (existing) {
        set(setTabs(pane, tabs, existing.id))
        // If not yet connected, connect now
        if (!existing.sessionId) {
          await connect(get, set, pane, existing.id, server, existing.connectionLost ? existing.path : undefined)
        }else if(!existing.loading)await get().refresh(pane)
        return
      }
      const tab = makeTab(server)
      set(setTabs(pane, [...tabs, tab], tab.id))
      await connect(get, set, pane, tab.id, server)
    },

    navigate: async (pane, path) => {
      // Skip if already on this path and not in an error state — avoids
      // duplicate requests on rapid double-click.
      const tab = activeTabOf(get(), pane)
      if (tab && tab.path === path && !tab.error) return
      await fetchEntries(get, set, pane, path)
    },

    refresh: async (pane) => {
      if (disposed || generation !== workspaceGeneration()) return
      const { tabs, activeId } = tabsOf(get(), pane)
      const tab = tabs.find((t) => t.id === activeId)
      if (!tab || tab.loading) return
      const ownsSession = () => !disposed && generation === workspaceGeneration()
        && tabsOf(get(), pane).tabs.some((current) => current.id === tab.id && current.sessionId === tab.sessionId)
      set(updateTabById(get(), pane, tab.id, (t) => ({ ...t, loading: true })))
      try {
        const info = tab.sessionId ? await sftpApi.getSession(tab.sessionId).catch((cause) => {
          if (normalizeCommandError(cause).error.code !== 'NOT_FOUND') throw cause
          return undefined
        }) : undefined
        if (!ownsSession()) return
        if (!info || tab.connectionLost || ['error', 'disconnected'].includes(info.status)) {
          if (tab.sessionId) await sftpApi.closeSession(tab.sessionId).catch((cause) => {
            if (normalizeCommandError(cause).error.code !== 'NOT_FOUND') throw cause
          })
          if (!ownsSession()) return
          set(updateTabById(get(), pane, tab.id, (t) => ({ ...t, sessionId: null, error: null, connectionLost: true })))
          await connect(get, set, pane, tab.id, tab.server, tab.path)
        } else await fetchEntries(get, set, pane, tab.path, tab.id)
      } catch (cause) {
        if (!ownsSession()) return
        set(updateTabById(get(), pane, tab.id, (t) => ({ ...t, loading: false, error: normalizeCommandError(cause).message })))
      }
    },

    acceptSessionStatus: (sessionId, status) => {
      if (disposed || generation !== workspaceGeneration() || !['disconnected', 'error'].includes(status)) return
      const update = (tab: SftpTab): SftpTab => tab.sessionId === sessionId && !tab.connecting && !tab.connectionLost
        ? { ...tab, connectionLost: true, loading: false, error: '文件连接已失效，请重新连接', selected: new Set(), fetchSeq: tab.fetchSeq + 1 }
        : tab
      set((state) => ({ leftTabs: state.leftTabs.map(update), rightTabs: state.rightTabs.map(update) }))
    },

    select: (pane, path, opts) =>
      set(
        updateActiveTab(get(), pane, (t) => {
          if (opts?.additive) {
            const next = new Set(t.selected)
            if (next.has(path)) next.delete(path)
            else next.add(path)
            return { ...t, selected: next }
          }
          return { ...t, selected: new Set([path]) }
        })
      ),

    clearSelection: (pane) =>
      set(updateActiveTab(get(), pane, (t) => ({ ...t, selected: new Set() }))),

    selectAll: (pane) =>
      set(updateActiveTab(get(), pane, (t) => ({
        ...t,
        selected: new Set(t.entries.map((entry) => entry.path)),
      }))),

    toggleView: async (pane) => {
      const { tabs, activeId } = tabsOf(get(), pane)
      const tab = tabs.find((t) => t.id === activeId)
      if (!tab) return
      const newView = tab.view === 'list' ? 'tree' : 'list'
      await setViewAndFetch(get, set, pane, newView)
    },

    setView: async (pane, v) => {
      await setViewAndFetch(get, set, pane, v)
    },

    toggleShowHidden: async (pane) => {
      const { tabs, activeId } = tabsOf(get(), pane)
      const tab = tabs.find((t) => t.id === activeId)
      if (!tab) return
      const newShowHidden = !tab.showHidden
      set(updateActiveTab(get(), pane, (t) => ({ ...t, showHidden: newShowHidden })))
      await fetchEntries(get, set, pane, tab.path)
    },

    closeTab: (pane, tabId) => {
      const { tabs, activeId } = tabsOf(get(), pane)
      // Close SFTP session on backend
      const tab = tabs.find((t) => t.id === tabId)
      if (tab?.sessionId) {
        sftpApi.closeSession(tab.sessionId).catch(() => {})
      }
      const next = tabs.filter((t) => t.id !== tabId)
      const newActive =
        activeId === tabId ? (next.length > 0 ? next[next.length - 1].id : '') : activeId
      set(setTabs(pane, next, newActive))
    },

    setActiveTab: (pane, tabId) => set(setTabs(pane, tabsOf(get(), pane).tabs, tabId)),

    mkdir: async (pane, path) => {
      const tab = activeTabOf(get(), pane)
      if (!tab?.sessionId) return
      try {
        await sftpApi.mkdir(tab.sessionId, path)
        await fetchEntries(get, set, pane, tab.path)
      } catch (err) {
        console.error('mkdir failed', err)
        throw err
      }
    },

    createFile: async (pane, filePath) => {
      const tab = activeTabOf(get(), pane)
      if (!tab?.sessionId) return
      try {
        await sftpApi.writeFile(tab.sessionId, filePath, { content: '', expected_mod_time: '',create_new:true })
        await fetchEntries(get, set, pane, tab.path)
      } catch (err) {
        console.error('createFile failed', err)
        throw err
      }
    },

    rename: async (pane, oldPath, newPath) => {
      const tab = activeTabOf(get(), pane)
      if (!tab?.sessionId) return
      try {
        await sftpApi.rename(tab.sessionId, oldPath, newPath)
        await fetchEntries(get, set, pane, tab.path)
      } catch (err) {
        console.error('rename failed', err)
        throw err
      }
    },

    deleteSelected: async (pane) => {
      const tab = activeTabOf(get(), pane)
      if (!tab?.sessionId || tab.selected.size === 0) return
      const paths = Array.from(tab.selected)
      try {
        await sftpApi.delete(tab.sessionId, paths)
        set(updateActiveTab(get(), pane, (t) => ({ ...t, selected: new Set() })))
        await fetchEntries(get, set, pane, tab.path)
      } catch (err) {
        console.error('delete failed', err)
        throw err
      }
    },

    beginDrag: (drag) => set({
      dragSession: { ...drag, entries: normalizeDraggedEntries(drag.entries) },
      dropTarget: null,
    }),

    setDropTarget: (target) => set((state) =>
      sameDropTarget(state.dropTarget, target) ? state : { dropTarget: target }
    ),

    cancelDrag: () => set({ dragSession: null, dropTarget: null }),

    setExternalHover: (target, count) => set((state) => {
      const next = target ? { target, count } : null
      const current = state.externalHover
      if (!next && !current) return state
      if (next && current
        && sameDropTarget(current.target, next.target)
        && current.count === next.count) return state
      return { externalHover: next }
    }),

    commitDrop: async (copyModifier) => {
      const { dragSession: drag, dropTarget: target } = get()
      if (!drag || !target) {
        get().cancelDrag()
        return false
      }
      const invalid = validateDrop(drag, target, copyModifier)
      if (invalid) {
        toast.warning(invalid)
        get().cancelDrag()
        return false
      }

      const action = dropAction(drag, target, copyModifier)
      // A tab itself is a valid destination even when it was not activated by
      // the spring-load timer. Activate it so refreshes target the right tab.
      set({ ...setTabs(target.pane, tabsOf(get(), target.pane).tabs, target.tabId), dragSession: null, dropTarget: null })

      if (action === 'move') {
        await runMove(get, set, {
          sessionId: drag.sourceSessionId,
          paths: drag.entries.map((entry) => entry.path),
          destDir: target.destDir,
          targetPane: target.pane,
          targetTabId: target.tabId,
        })
        return true
      }

      if (drag.entries.some((entry) => entry.is_dir)) {
        set({ pendingDirectoryDrop: { drag, target } })
        return true
      }

      await startExplicitTransfer(get, set, drag, target, 'preserve')
      return true
    },

    importExternalPaths: async (paths, target, owner) => {
      const local = await ensureLocalSession()
      if (!local) return []
      const { tasks } = await sftpApi.transfer(local.sessionId, target.sessionId, paths, target.destDir, 'ask', 'preserve', true)
      if (disposed || generation !== workspaceGeneration()) return []
      if (!tasks?.length) throw new Error('未能创建上传任务')
      get().acceptTransferTasks(tasks, owner)
      return tasks
    },

    downloadToLocal: async (sessionId, paths) => {
      try {
        const local = await ensureLocalSession()
        if (!local) return false
        const { tasks } = await sftpApi.downloadToLocal(sessionId, local.sessionId, paths)
        if (disposed || generation !== workspaceGeneration()) return false
        get().acceptTransferTasks(tasks, local)
        return tasks.length > 0
      } catch (cause) {
        if (!disposed && generation === workspaceGeneration()) toast.error(normalizeCommandError(cause).message)
        return false
      }
    },

    uploadExternalFiles: async (files, target) => {
      try {
        const res = await sftpApi.upload(
          target.sessionId,
          files,
          target.destDir,
          false,
          get().acceptTransferTasks,
        )
        if (res.tasks.length === 0) return
        get().acceptTransferTasks(res.tasks, { pane: target.pane, tabId: target.tabId })
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '上传失败')
      }
    },

    resolveDirectoryDrop: async (mode) => {
      const pending = get().pendingDirectoryDrop
      set({ pendingDirectoryDrop: null })
      if (!pending || !mode) return
      await startExplicitTransfer(get, set, pending.drag, pending.target, mode)
    },

    moveEntries: async (pane, paths, destDir) => {
      const tab = activeTabOf(get(), pane)
      if (!tab?.sessionId || paths.length === 0) return
      await runMove(get, set, {
        sessionId: tab.sessionId,
        paths,
        destDir,
        targetPane: pane,
        targetTabId: tab.id,
      })
    },

    transferEntries: async (sourcePane, paths, targetPane, targetTabId, destDir) => {
      const source = activeTabOf(get(), sourcePane)
      const target = tabsOf(get(), targetPane).tabs.find((tab) => tab.id === targetTabId)
      if (!source?.sessionId || !target?.sessionId || paths.length === 0) return
      await runTransfer(get, set, {
        sourceSessionId: source.sessionId,
        targetSessionId: target.sessionId,
        paths,
        destDir,
        targetPane,
        targetTabId,
        direction: transferDirection(sourcePane, targetPane),
        directoryMode: 'preserve',
      })
    },

    dismissConflict: () => {
      const pending = get().pendingConflict
      set({ pendingConflict: null })
      if (pending && 'taskId' in pending) void get().cancelTransfer(pending.taskId).catch(() => toast.error('取消任务失败，请从队列重试'))
    },

    // Dialog actions
    openNewFileDialog: (pane) => set({ newFileDialog: { pane }, newFolderDialog: null, renameDialog: null, deleteConfirm: null }),

    openNewFolderDialog: (pane) => set({ newFolderDialog: { pane }, newFileDialog: null, renameDialog: null, deleteConfirm: null }),

    openRenameDialog: (pane, entry) => set({
      renameDialog: { pane, path: entry.path, currentName: entry.name },
      newFileDialog: null,
      newFolderDialog: null,
      deleteConfirm: null,
    }),

    openDeleteConfirm: (pane, entries) => {
      const tab = activeTabOf(get(), pane)
      if (!tab) return
      const candidates = tab.view === 'tree' && tab.tree ? flattenEntries(tab.tree) : tab.entries
      const entriesToDelete = entries ?? candidates.filter((entry) => tab.selected.has(entry.path))
      if (entriesToDelete.length === 0) return
      set({
        deleteConfirm: { pane, entries: entriesToDelete },
        newFileDialog: null,
        newFolderDialog: null,
        renameDialog: null,
      })
    },

    closeDialogs: () => set({
      newFileDialog: null,
      newFolderDialog: null,
      renameDialog: null,
      deleteConfirm: null,
    }),

    resolveConflict: async (resolution) => {
      const pending = get().pendingConflict
      if (!pending) return
      set({ pendingConflict: null })
      if ('taskId' in pending) {
        if (resolution === 'ask') return
        try { get().acceptTransferTasks([await sftpApi.resolveTransferConflicts(pending.taskId, resolution)]) }
        catch (cause) { toast.error(cause instanceof Error ? cause.message : '冲突处理失败，请从队列重新选择') }
        return
      }
      if (pending.operation === 'move') {
        await runMove(get, set, {
          sessionId: pending.sourceSessionId,
          paths: pending.paths,
          destDir: pending.destDir,
          targetPane: pending.targetPane,
          targetTabId: pending.targetTabId,
          resolution,
        })
      } else {
        await runTransfer(get, set, {
          sourceSessionId: pending.sourceSessionId,
          targetSessionId: pending.targetSessionId,
          paths: pending.paths,
          destDir: pending.destDir,
          targetPane: pending.targetPane,
          targetTabId: pending.targetTabId,
          direction: pending.direction,
          directoryMode: pending.directoryMode ?? 'preserve',
          resolution,
        })
      }
    },

    openTransferConflict: async (id) => {
      if (disposed || generation !== workspaceGeneration() || conflictRequests.has(id)) return
      conflictRequests.add(id)
      try {
        const result = await sftpApi.getTransferConflicts(id)
        if (!disposed && generation === workspaceGeneration() && result.conflicts.length && !get().pendingConflict)
          set({ pendingConflict: { taskId: id, operation: 'transfer', conflicts: result.conflicts, ...(result.directoryMode ? { directoryMode: result.directoryMode } : {}) } })
      } catch (cause) { toast.error(cause instanceof Error ? cause.message : '读取冲突失败，请从队列重试') }
      finally { conflictRequests.delete(id) }
    },
    acceptTransferTasks: (tasks, target) => {
      if (disposed || generation !== workspaceGeneration()) return
      if (target) for (const task of tasks) transferTargets.set(task.id, target)
      const before = new Map(get().transfers.map((task) => [task.id, task]))
      const merged = mergeTransferTasks(get().transfers, tasks)
      set({ transfers: merged })
      const refresh = new Map<string, { pane: PaneSide; tabId: string }>()
      for (const task of merged) {
        if (['queued', 'transferring'].includes(task.status) || before.get(task.id) === task) continue
        if (before.get(task.id)?.status === task.status && !target) continue
        const owner = transferTargets.get(task.id)
        if (owner && task.conflict_count && ['paused', 'recoverable'].includes(task.status) && !get().pendingConflict) void get().openTransferConflict(task.id)
        if (owner) refresh.set(owner.tabId, owner)
        else for (const pane of ['left', 'right'] as const) {
          for (const tab of tabsOf(get(), pane).tabs) {
            if (tab.server.id === task.target_profile) refresh.set(tab.id, { pane, tabId: tab.id })
          }
        }
        if (['completed', 'cancelled'].includes(task.status)) transferTargets.delete(task.id)
      }
      for (const owner of refresh.values()) void refreshTabById(get, set, owner.pane, owner.tabId)
      pollTransfers()
    },
    reloadTransfers: async () => {
      const tasks = await sftpApi.listTransfers()
      if (generation !== workspaceGeneration()) return
      set((state) => ({ transfers: state.transfers.filter((task) => tasks.some((next) => next.id === task.id)) }))
      get().acceptTransferTasks(tasks)
    },
    pauseTransfer: async (id) => {
      get().acceptTransferTasks([await sftpApi.pauseTransfer(id)])
    },
    connectTransferEndpoints: async (id) => {
      const task = get().transfers.find((item) => item.id === id)
      if (!task) return
      for (const profileId of disconnectedTransferProfiles(task, [...get().leftTabs, ...get().rightTabs])) {
        if (disposed || generation !== workspaceGeneration()) return
        const { leftTabs, rightTabs } = get()
        if (!disconnectedTransferProfiles(task, [...leftTabs, ...rightTabs]).includes(profileId)) continue
        const left = leftTabs.find((tab) => tab.server.id === profileId)
        const right = rightTabs.find((tab) => tab.server.id === profileId)
        const existing = left ?? right
        const pane = left || (!right && profileId === LOCAL_SERVER.id) ? 'left' : 'right'
        let server = existing?.server
        if (!server) {
          if (profileId === LOCAL_SERVER.id) server = LOCAL_SERVER
          else {
            const profile = await profileApi.get(profileId).catch((cause: unknown) => {
              if (normalizeCommandError(cause).error.code === 'NOT_FOUND') throw new Error('任务对应的服务器配置已移除')
              throw cause
            })
            if (disposed || generation !== workspaceGeneration()) return
            server = { id: profile.id, name: profile.name, host: profile.host, port: profile.port, username: profile.username, icon: profile.icon }
          }
        }
        await get().connectServer(pane, server)
        if (disposed || generation !== workspaceGeneration()) return
        if (disconnectedTransferProfiles(task, [...get().leftTabs, ...get().rightTabs]).includes(profileId)) {
          const tab = tabsOf(get(), pane).tabs.find((item) => item.server.id === profileId)
          throw new Error(`${server.name}：${tab?.error || '文件连接尚未就绪'}`)
        }
      }
    },
    resumeTransfer: async (id, restart = false, file) => {
      if (get().transfers.find((task) => task.id === id)?.conflict_count) {
        await get().openTransferConflict(id)
        return
      }
      if (file) {
        const result = await sftpApi.resumeUpload(id, file, restart, get().acceptTransferTasks)
        get().acceptTransferTasks(result.tasks)
      } else {
        const task = get().transfers.find((task) => task.id === id)
        const result = restart || task?.status === 'failed'
          ? await sftpApi.retryTransfer(id, restart) : await sftpApi.resumeTransfer(id)
        get().acceptTransferTasks([result])
      }
    },
    cancelTransfer: async (id) => {
      get().acceptTransferTasks([await sftpApi.cancelTransfer(id)])
    },
    clearCompleted: async () => {
      await sftpApi.clearCompletedTransfers()
      await get().reloadTransfers()
    },

    // --- 领域事件 progress callbacks ---

    updateTransferProgress: (taskId, transferred, size, speed, status) => {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === taskId
            ? { ...t, transferred, size, speed, status: status as TransferTask['status'] }
            : t
        ),
      }))
    },

    completeTransfer: (taskId, status, finishedAt) => {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === taskId
            ? { ...t, status: status as TransferTask['status'], finished_at: finishedAt }
            : t
        ),
      }))
    },

    failTransfer: (taskId, status, errorMessage) => {
      set((state) => ({
        transfers: state.transfers.map((t) =>
          t.id === taskId
            ? { ...t, status: status as TransferTask['status'], error_message: errorMessage }
            : t
        ),
      }))
    },

    // --- Built-in editor (deprecated: use editor store instead) ---

    openEditor: async (pane, path) => {
      const tab = activeTabOf(get(), pane)
      if (!tab?.sessionId) {
        toast.warning('当前标签页未连接')
        return
      }
      await openEditorFile(tab.sessionId, 'sftp', path)
    },
  }))

  return api
}

/* ── store helpers (pure) ── */

export function disconnectedTransferProfiles(task: TransferTask, tabs: SftpTab[]): string[] {
  const profiles = task.required_profiles ?? [task.source_profile, task.target_profile]
  return [...new Set(profiles)].filter((id): id is string => Boolean(id) && id !== '__staging__'
    && !tabs.some((tab) => tab.server.id === id && tab.sessionId && !tab.connecting && !tab.connectionLost))
}

interface TabSlice {
  tabs: SftpTab[]
  activeId: string
}

function tabsOf(state: SftpStore, pane: PaneSide): TabSlice {
  return pane === 'left'
    ? { tabs: state.leftTabs, activeId: state.activeLeftTabId }
    : { tabs: state.rightTabs, activeId: state.activeRightTabId }
}

function activeTabOf(state: SftpStore, pane: PaneSide): SftpTab | undefined {
  const { tabs, activeId } = tabsOf(state, pane)
  return tabs.find((t) => t.id === activeId)
}

/** Immutably patch the active tab of a pane. */
function updateActiveTab(
  state: SftpStore,
  pane: PaneSide,
  fn: (t: SftpTab) => SftpTab
): Partial<SftpStore> {
  const { tabs, activeId } = tabsOf(state, pane)
  return setTabs(
    pane,
    tabs.map((t) => (t.id === activeId ? fn(t) : t)),
    activeId
  )
}

/** Build the partial state that replaces one pane's tabs + active id. */
function setTabs(pane: PaneSide, tabs: SftpTab[], activeId: string): Partial<SftpStore> {
  return pane === 'left'
    ? { leftTabs: tabs, activeLeftTabId: activeId }
    : { rightTabs: tabs, activeRightTabId: activeId }
}

/* ── async helpers ── */

type GetState = () => SftpStore
type SetState = (partial: Partial<SftpStore> | ((s: SftpStore) => Partial<SftpStore>)) => void

function transferDirection(source: PaneSide, target: PaneSide): TransferDirection {
  if (source === 'left' && target === 'right') return 'upload'
  if (source === 'right' && target === 'left') return 'download'
  return 'transfer'
}

async function startExplicitTransfer(
  get: GetState,
  set: SetState,
  drag: SftpDragSession,
  target: SftpDropTarget,
  directoryMode: DirectoryTransferMode,
) {
  await runTransfer(get, set, {
    sourceSessionId: drag.sourceSessionId,
    targetSessionId: target.sessionId,
    paths: drag.entries.map((entry) => entry.path),
    destDir: target.destDir,
    targetPane: target.pane,
    targetTabId: target.tabId,
    direction: transferDirection(drag.sourcePane, target.pane),
    directoryMode,
  })
}

async function runMove(
  get: GetState,
  set: SetState,
  params: {
    sessionId: string
    paths: string[]
    destDir: string
    targetPane: PaneSide
    targetTabId: string
    resolution?: ConflictResolution
  },
) {
  try {
    const res = await sftpApi.move(
      params.sessionId,
      params.paths,
      params.destDir,
      params.resolution ?? 'ask',
    )
    if (res.conflicts?.length) {
      set({
        pendingConflict: {
          operation: 'move',
          conflicts: res.conflicts,
          sourceSessionId: params.sessionId,
          targetSessionId: params.sessionId,
          paths: params.paths,
          destDir: params.destDir,
          targetPane: params.targetPane,
          targetTabId: params.targetTabId,
          direction: 'transfer',
        },
      })
      return
    }
    await refreshTabById(get, set, params.targetPane, params.targetTabId)
    if (res.failures.length > 0) {
      toast.warning(`已移动 ${res.moved.length} 项，${res.failures.length} 项失败`)
    } else if (res.skipped.length > 0) {
      toast.info(`已移动 ${res.moved.length} 项，跳过 ${res.skipped.length} 项`)
    } else {
      toast.success(`已移动 ${res.moved.length} 项`)
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '移动失败')
  }
}

/** Connect to a server and fetch the root listing. */
async function connectAndNavigate(
  get: GetState,
  set: SetState,
  pane: PaneSide,
  tabId: string,
  server: SftpServer,
  restorePath?: string,
) {
  // Mark as loading
  set(updateTabById(get(), pane, tabId, (t) => ({
    ...t, connecting: true, loading: true, error: null, connectionErrorCode: undefined,
  })))

  let ownedSession:string|undefined
  try {
    const res = await sftpApi.createSession(server.id)

    // If still connecting, poll for status
    const sessionId = res.session_id
    ownedSession=sessionId
    if(!tabsOf(get(),pane).tabs.some(t=>t.id===tabId)){await sftpApi.closeSession(sessionId);return}
    set(updateTabById(get(),pane,tabId,t=>({...t,sessionId})))
    let status = res.status
    let homeDir = res.home_dir || '/'

    const deadline = Date.now() + 150000
    while (
      (status === 'connecting' || status === 'reconnecting' || status === 'hostkey_confirm')
      && Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 500))
      if(!tabsOf(get(),pane).tabs.some(t=>t.id===tabId)){await sftpApi.closeSession(sessionId);return}
      const info = await sftpApi.getSession(sessionId)
      set({pendingAuth:info.auth_request?{...info.auth_request,sessionId}:null})
      status = info.status
      if (info.error) throw new DesktopError({ code: info.error_code ?? 'SFTP_CONNECTION_FAILED', message: info.error })
      if (status === 'hostkey_confirm' && info.host_key_fingerprint) {
        set({
          pendingHostKey: {
            sessionId:info.host_key_request_id??sessionId,
            pane,
            tabId,
            serverName: server.name,
            fingerprint: info.host_key_fingerprint,
            knownFingerprint: info.known_host_key_fingerprint,
          },
        })
      }
      homeDir = info.home_dir || homeDir
    }

    if (status !== 'connected') {
      throw new Error(`连接失败: ${status}`)
    }

    // Update tab with session ID
    set(updateTabById(get(), pane, tabId, (t) => ({ ...t, sessionId, connecting: false, connectionLost: false, tree: null })))

    // Reconnect directly to the last browsed directory; a first connection uses home.
    await fetchEntries(get, set, pane, restorePath ?? homeDir,tabId)
    const current = tabsOf(get(), pane).tabs.find((tab) => tab.id === tabId)
    if (current?.view === 'tree' && !current.error) await setViewAndFetch(get, set, pane, 'tree', tabId)
  } catch (err) {
    if(ownedSession)await sftpApi.closeSession(ownedSession).catch(()=>undefined)
    const failure = normalizeCommandError(err)
    set({
      pendingAuth: null,
      pendingHostKey: null,
      ...updateTabById(get(), pane, tabId, (t) => ({
        ...t, sessionId: null, connecting: false, loading: false, error: failure.message, connectionErrorCode: failure.error.code,
      })),
    })
  }
}

/** Initiate a cross-session transfer via the 业务方法.
 *  If the service reports destination conflicts and no explicit
 *  resolution was provided, stores the conflict info in `pendingConflict` so
 *  the UI can prompt the user. Otherwise starts polling the task status until
 *  it reaches a terminal state. */
async function runTransfer(
  get: GetState,
  set: SetState,
  params: {
    sourceSessionId: string
    targetSessionId: string
    paths: string[]
    destDir: string
    targetPane: PaneSide
    targetTabId: string
    direction: TransferDirection
    directoryMode: DirectoryTransferMode
    resolution?: ConflictResolution
  },
) {
  const resolution: ConflictResolution = params.resolution ?? 'ask'
  const generation = workspaceGeneration()
  let res
  try {
    res = await sftpApi.transfer(
      params.sourceSessionId,
      params.targetSessionId,
      params.paths,
      params.destDir,
      resolution,
      params.directoryMode,
      true,
    )
    if (generation !== workspaceGeneration()) return
  } catch (err) {
    console.error('transfer failed', err)
    toast.error(err instanceof Error ? err.message : '传输失败')
    return
  }

  // 409 path: backend detected conflicts while resolution was "ask".
  // Surface them to the UI via pendingConflict.
  if (res.conflicts && res.conflicts.length > 0 && !res.tasks?.length) {
    set({
      pendingConflict: {
        operation: 'transfer',
        conflicts: res.conflicts,
        sourceSessionId: params.sourceSessionId,
        targetSessionId: params.targetSessionId,
        paths: params.paths,
        destDir: params.destDir,
        targetPane: params.targetPane,
        targetTabId: params.targetTabId,
        direction: params.direction,
        directoryMode: params.directoryMode,
      },
    })
    return
  }

  if (!res.tasks?.length) return

  // Add the backend-created task(s) to the store for progress tracking
  get().acceptTransferTasks(res.tasks, { pane: params.targetPane, tabId: params.targetTabId })
}

/** Refresh a specific tab without changing the user's active tab. */
async function refreshTabById(
  get: GetState,
  set: SetState,
  pane: PaneSide,
  tabId: string,
) {
  const { tabs } = tabsOf(get(), pane)
  const tab = tabs.find((item) => item.id === tabId)
  if (!tab?.sessionId || tab.connectionLost) return
  await fetchEntries(get,set,pane,tab.path,tabId)
}

/** Fetch directory listing and update the active tab's entries. Uses a
 *  monotonic sequence counter so that if multiple requests are in flight
 *  (e.g. user clicks rapidly), only the latest response is applied. */
async function fetchEntries(get: GetState, set: SetState, pane: PaneSide, path: string,tabId?:string) {
  const tab = tabId?tabsOf(get(),pane).tabs.find(t=>t.id===tabId):activeTabOf(get(), pane)
  if (!tab?.sessionId || tab.connectionLost) return

  // Bump the sequence and capture this request's seq. Only the response
  // matching the latest seq is applied.
  const seq = tab.fetchSeq + 1
  // Commit the new path only after a successful listing so reconnection can
  // restore the last directory the user actually browsed.
  set(updateTabById(get(), pane,tab.id, (t) => ({
    ...t,
    loading: true,
    error: null,
    selected: new Set(),
    entries: [],
    fetchSeq: seq,
  })))

  try {
    const res = await sftpApi.list(tab.sessionId, path, tab.showHidden)
    // Only apply if this is still the latest request
    const current = tabsOf(get(),pane).tabs.find(t=>t.id===tab.id)
    if (!current || current.sessionId!==tab.sessionId||current.fetchSeq !== seq) return
    set(updateTabById(get(), pane,tab.id, (t) => ({
      ...t,
      entries: res.entries,
      loading: false,
      path: res.path,
    })))
  } catch (err) {
    const current = tabsOf(get(),pane).tabs.find(t=>t.id===tab.id)
    if (!current || current.sessionId!==tab.sessionId||current.fetchSeq !== seq) return
    const error = normalizeCommandError(err)
    set(updateTabById(get(), pane,tab.id, (t) => ({ ...t, loading: false, error: error.message,
      connectionLost: ['SFTP_NOT_CONNECTED','CONNECTION_LOST'].includes(error.error.code) })))
  }
}

/** Switch view mode and fetch tree data if needed. */
async function setViewAndFetch(get: GetState, set: SetState, pane: PaneSide, view: SftpViewMode, tabId?: string) {
  const tab = tabId ? tabsOf(get(),pane).tabs.find(t=>t.id===tabId) : activeTabOf(get(),pane)
  if(!tab||tab.connectionLost)return
  set(updateTabById(get(), pane, tab.id, (t) => ({ ...t, view })))

  if (view === 'tree') {
    if (!tab?.sessionId) return
    if (tab.tree) return // already cached

    const seq=tab.fetchSeq+1
    set(updateTabById(get(), pane,tab.id, (t) => ({ ...t, loading: true,fetchSeq:seq })))
    try {
      const res = await sftpApi.tree(tab.sessionId, '/', 3)
      const rootEntry: SftpEntry = { name: '/', path: '/', is_dir: true, size: 0, mod_time: '' }
      const children = res.entries.map(buildTreeNode)
      const root: TreeNode = { entry: rootEntry, children }
      const current=tabsOf(get(),pane).tabs.find(t=>t.id===tab.id)
      if(current?.sessionId!==tab.sessionId||current.fetchSeq!==seq)return
      set(updateTabById(get(), pane,tab.id, (t) => ({ ...t, tree: root, loading: false })))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const current=tabsOf(get(),pane).tabs.find(t=>t.id===tab.id)
      if(current?.sessionId!==tab.sessionId||current.fetchSeq!==seq)return
      set(updateTabById(get(), pane,tab.id, (t) => ({ ...t, loading: false, error: msg })))
    }
  }
}

/** Update a specific tab by ID (not necessarily the active one). */
function updateTabById(
  state: SftpStore,
  pane: PaneSide,
  tabId: string,
  fn: (t: SftpTab) => SftpTab
): Partial<SftpStore> {
  const { tabs, activeId } = tabsOf(state, pane)
  return setTabs(
    pane,
    tabs.map((t) => (t.id === tabId ? fn(t) : t)),
    activeId
  )
}

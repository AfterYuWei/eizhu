import { create } from 'zustand'
import { useSessionStore } from './session'
import { terminalActions } from '@/lib/terminalActions'
import { leaves, replaceLeaf, pruneTree, setRatio, type SplitTree, type SplitAxis } from '@/lib/terminalLayout'

interface TerminalWorkspace {
  tree: SplitTree
  focusedId: string
  maximizedId: string | null
}

interface LayoutState {
  workspaces: TerminalWorkspace[]
  tree: SplitTree | null
  focusedId: string | null
  maximizedId: string | null
  split: (axis: SplitAxis) => void
  focusNext: (direction: number) => void
  maximize: () => void
  merge: () => void
  resize: (id: string, ratio: number) => void
}

function single(tabId: string): TerminalWorkspace {
  return { tree: { type: 'leaf', tabId }, focusedId: tabId, maximizedId: null }
}

// Keep the active view and the ordered tab strip in the same store update.
function layout(workspaces: TerminalWorkspace[], activeId: string | null) {
  const current = workspaces.find((item) => item.focusedId === activeId)
  return { workspaces, tree: current?.tree ?? null, focusedId: current?.focusedId ?? null, maximizedId: current?.maximizedId ?? null }
}

export const useTerminalLayoutStore = create<LayoutState>((set, get) => ({
  ...layout([], null),
  split: (axis) => {
    const { tree, focusedId, workspaces } = get()
    if (!tree || !focusedId) throw new Error('请先选择一个终端标签')
    if (leaves(tree).length >= 4) throw new Error('每个布局最多四个窗格')
    const newId = useSessionStore.getState().openDraftTab()
    const next = replaceLeaf(tree, focusedId, {
      type: 'split', id: crypto.randomUUID(), axis, ratio: 0.5,
      first: { type: 'leaf', tabId: focusedId }, second: { type: 'leaf', tabId: newId },
    })
    set(layout(workspaces.map((item) => item.tree === tree
      ? { tree: next, focusedId: newId, maximizedId: null } : item), newId))
  },
  focusNext: (direction) => {
    const { tree, focusedId } = get()
    if (!focusedId) return
    const ids = leaves(tree)
    const id = ids[(ids.indexOf(focusedId) + direction + ids.length) % ids.length]
    useSessionStore.getState().setActiveTab(id)
    terminalActions(id)?.focus()
  },
  maximize: () => {
    const { workspaces, tree, maximizedId, focusedId } = get()
    if (tree?.type !== 'split') return
    set(layout(workspaces.map((item) => item.tree === tree
      ? { ...item, maximizedId: maximizedId ? null : focusedId } : item), focusedId))
  },
  merge: () => {
    const { workspaces, tree, focusedId } = get()
    set(layout(workspaces.flatMap((item) => item.tree === tree ? leaves(tree).map(single) : item), focusedId))
  },
  resize: (id, ratio) => {
    const { workspaces, tree, focusedId } = get()
    if (!tree || !Number.isFinite(ratio)) return
    set(layout(workspaces.map((item) => item.tree === tree
      ? { ...item, tree: setRatio(tree, id, ratio) } : item), focusedId))
  },
}))

useSessionStore.subscribe(({ tabs, activeTabId }, previous) => {
  if (activeTabId === previous.activeTabId && tabs.length === previous.tabs.length &&
      (tabs === previous.tabs || tabs.every((tab, i) => tab.id === previous.tabs[i].id))) return

  const { workspaces, tree } = useTerminalLayoutStore.getState()
  const remaining = new Set(tabs.map((tab) => tab.id))
  const closedActive = previous.activeTabId && !remaining.has(previous.activeTabId)
  const next: TerminalWorkspace[] = []
  let active = closedActive ? null : activeTabId
  for (const item of workspaces) {
    const pruned = pruneTree(item.tree, remaining)
    if (!pruned) continue
    const ids = leaves(pruned)
    ids.forEach((id) => remaining.delete(id))
    const remembered = ids.includes(item.focusedId) ? item.focusedId : ids[0]
    const focusedId = active && ids.includes(active) ? active : remembered
    if (closedActive && item.tree === tree) active = focusedId
    next.push({ tree: pruned, focusedId, maximizedId: pruned.type === 'split' && item.maximizedId ? focusedId : null })
  }
  for (const id of remaining) next.push(single(id))
  // Session order differs from workspace order when a split was added to an older tab.
  if (closedActive && !active) active = next.at(-1)?.focusedId ?? null
  useTerminalLayoutStore.setState(layout(next, active))
  if (active !== activeTabId) useSessionStore.setState({ activeTabId: active })
})

export function resetTerminalLayout() {
  useTerminalLayoutStore.setState(useTerminalLayoutStore.getInitialState(), true)
}

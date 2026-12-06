import { useTerminalLayoutStore } from '@/store/terminalLayout'
import { toast } from 'sonner'
import { useWorkspaceViewStore } from '@/store/workspaceView'
import { useSessionStore } from '@/store/session'
import { useProfileStore } from '@/store/profile'
import { writeClipboardText } from './clipboard'
import { terminalActions } from './terminalActions'
import { workspaceGeneration } from './workspaceScope'
import type { Profile } from '@/types/profile'

export const desktopActions = [
  { id: 'tunnels', label: '端口映射', key: 'l', keywords: 'SSH 隧道 本地转发 远端转发 SOCKS5' },
  { id: 'split-right', label: '向右分屏', key: 'h' },
  { id: 'split-down', label: '向下分屏', key: 'j' },
  { id: 'focus-next', label: '聚焦下一个窗格', key: 'n' },
  { id: 'focus-previous', label: '聚焦上一个窗格', key: 'p' },
  { id: 'maximize-pane', label: '最大化或还原窗格', key: 'm' },
  { id: 'merge-panes', label: '合并窗格并保留连接', key: 'g' },
  { id: 'sync-settings', label: '同步状态与冲突', key: 'y' },
  { id: 'account-settings', label: '账号设置', key: 'u' },
  { id: 'backup-files', label: '备份文件导入与导出', key: undefined },
  { id: 'palette', label: '命令面板', key: 'k' },
  { id: 'open-ai', label: '打开 AI 对话', key: undefined, keywords: 'Agent 助手 SSH 终端' },
  { id: 'new', label: '新建连接', key: 't' },
  { id: 'add-server', label: '新增服务器', key: undefined },
  { id: 'close', label: '关闭当前标签', key: 'w' },
  { id: 'sidebar', label: '展开或折叠侧栏', key: 'b' },
  { id: 'reconnect', label: '重连当前终端', key: 'r' },
  { id: 'sftp', label: '打开 SFTP 文件管理', key: 'e' },
  { id: 'copy-ssh', label: '复制 SSH 命令', key: 'c' },
  { id: 'snippets', label: '片段管理', key: undefined, keywords: '命令片段' },
  { id: 'snippet-quick', label: '快速调用片段', key: 's', keywords: '命令片段' },
  { id: 'search', label: '查找终端内容', key: 'f' },
] as const
export type DesktopActionId = typeof desktopActions[number]['id']
const handlers = new Map<DesktopActionId, () => void | Promise<void>>()
const pending = new Set<string>()
export function registerDesktopAction(id: DesktopActionId, handler: () => void | Promise<void>) {
  handlers.set(id, handler)
  return () => { if (handlers.get(id) === handler) handlers.delete(id) }
}
export function shortcutAction(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing'>): DesktopActionId | undefined {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.isComposing) return
  return desktopActions.find((a) => a.key === event.key.toLowerCase())?.id
}
function activeTerminal() {
  if (useWorkspaceViewStore.getState().activePage !== 'terminal') return
  const store = useSessionStore.getState()
  return store.tabs.find((tab) => tab.id === store.activeTabId && tab.profileId)
}
export function sshCommand(profile: Pick<Profile, 'host' | 'port' | 'username' | 'proxy' | 'options'>) {
  const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`
  if (!profile.host || !profile.username || !Number.isInteger(profile.port) || profile.port < 1 || profile.port > 65535
      || [profile.host, profile.username].some((s) => Array.from(s).some((c) => c.charCodeAt(0) < 32))) throw new Error('服务器连接信息无效')
  return {
    command: `ssh -p ${profile.port} -l ${quote(profile.username)} -- ${quote(profile.host)}`,
    incomplete: profile.proxy.type !== 'direct' || !['', '{}'].includes(profile.options),
  }
}
export async function executeDesktopAction(id: DesktopActionId, tabId?: string): Promise<void> {
  const store = useSessionStore.getState()
  if (tabId && id !== 'close') store.setActiveTab(tabId)
  const key = `${id}:${tabId ?? useSessionStore.getState().activeTabId ?? ''}`
  if (pending.has(key)) return
  const generation = workspaceGeneration()
  pending.add(key)
  try {
    const terminalPage = useWorkspaceViewStore.getState().activePage === 'terminal'
    if (!terminalPage && ['split-right', 'split-down', 'focus-next', 'focus-previous', 'maximize-pane', 'merge-panes', 'reconnect', 'search', 'copy-ssh'].includes(id)) return
    const custom = handlers.get(id)
    if (custom) await custom()
    else if (id === 'split-right' || id === 'split-down') useTerminalLayoutStore.getState().split(id === 'split-right' ? 'horizontal' : 'vertical')
    else if (id === 'focus-next' || id === 'focus-previous') useTerminalLayoutStore.getState().focusNext(id === 'focus-next' ? 1 : -1)
    else if (id === 'maximize-pane') useTerminalLayoutStore.getState().maximize()
    else if (id === 'merge-panes') useTerminalLayoutStore.getState().merge()
    else if (id === 'new') useSessionStore.getState().openDraftTab()
    else if (id === 'tunnels') useWorkspaceViewStore.getState().openPortMapping()
    else if (id === 'close') {
      const active = tabId ?? (terminalPage ? useSessionStore.getState().activeTabId : null)
      if (active) await useSessionStore.getState().closeTab(active)
    }
    else if (id === 'sftp') { const tab = activeTerminal(); await useWorkspaceViewStore.getState().openSftp(tab?.profileId, tab?.cwd) }
    else {
      const tab = activeTerminal()
      if (!tab) throw new Error('请先选择一个终端连接')
      const terminal = terminalActions(tab.id)
      if (id === 'copy-ssh') {
        const profile = useProfileStore.getState().profiles.find((p) => p.id === tab.profileId)
        if (!profile) throw new Error('找不到当前服务器配置')
        const result = sshCommand(profile)
        await writeClipboardText(result.command)
        if (generation === workspaceGeneration()) {
          if (result.incomplete) toast.warning('已复制基础 SSH 命令；代理、跳板和高级选项需另行配置，认证由本机 SSH 提供')
          else toast.success('已复制 SSH 命令；认证由本机 SSH 提供')
        }
      } else if (id === 'reconnect') {
        if (tab.status === 'connecting' || tab.status === 'reconnecting') return
        if (!terminal) throw new Error('终端尚未就绪')
        await terminal.reconnect()
      } else if (id === 'search') {
        if (!terminal) throw new Error('终端尚未就绪')
        terminal.search()
      }
    }
  } finally { pending.delete(key) }
}
export function runDesktopAction(id: DesktopActionId, tabId?: string) {
  void executeDesktopAction(id, tabId).catch((e) => toast.error(e instanceof Error ? e.message : String(e)))
}
export function focusActiveTerminal() { if (useWorkspaceViewStore.getState().activePage !== 'terminal') return; terminalActions(useSessionStore.getState().activeTabId)?.focus() }

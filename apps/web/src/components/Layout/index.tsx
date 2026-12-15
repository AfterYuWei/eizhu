import { Loading } from '@/components/ui/loading'
import { lazy,Suspense,useCallback,useEffect,useRef,useState,type CSSProperties } from 'react'
import { FolderOpen,FolderUp,KeyRound,PanelLeft,PanelLeftClose,PanelRight,Plus,Search,SquareTerminal,Waypoints,X } from 'lucide-react'
import { SidebarUpdate } from './SidebarUpdate'
import { AiIcon } from '@/lib/serverIcons'
import { TunnelPrompts } from '@/components/Terminal/TunnelPrompts'
import type { SettingsTab } from '@/components/SettingsDialog'
import { workspaceGeneration } from '@/lib/workspaceScope'
import { registerDesktopAction,runDesktopAction,shortcutAction } from '@/lib/desktopActions'
import { snippetTarget,type SnippetTarget } from '@/lib/snippetInsertion'
import { DEFAULT_DESKTOP_SIDEBAR_WIDTH,MIN_DESKTOP_SIDEBAR_WIDTH,MAX_DESKTOP_SIDEBAR_WIDTH,DESKTOP_SIDEBAR_INSET } from '@/lib/desktopSidebar'
import { Sidebar } from '@/components/Sidebar'
import { TerminalSplitMenu } from '@/components/Terminal/SplitControls'
import { CommandPalette } from '@/components/CommandPalette'
import { SnippetQuickPicker } from '@/components/Snippets/SnippetQuickPicker'
import { Toaster } from '@/components/ui/sonner'
import { Button } from '@/components/ui/button'
import { ProfileForm } from '@/components/ProfileForm'
import { useProfileStore } from '@/store/profile'
import { useSessionStore } from '@/store/session'
import { useAiStore } from '@/store/ai'
import { useSidebarDetailStore } from '@/store/sidebarDetail'
import { useTerminalLayoutStore } from '@/store/terminalLayout'
import { useSettingsStore,useResolvedTheme } from '@/store/settings'
import { getTerminalThemeMeta,resolveTerminalThemeId } from '@/lib/terminalThemes'
import { useDesktopShellStore } from '@/store/desktopShell'
import { useSplitSidebar } from '@/hooks/useSplitSidebar'
import { useSidebarPreview } from '@/hooks/useSidebarPreview'
import { useWindowControls } from '@/hooks/useWindowControls'
import { WindowControls } from '@/components/WindowControls'
import { ShellIconButton,ShellResizeHandle } from './ShellControls'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import { useAccountDialogStore } from '@/store/accountDialog'
import { useAccountStore } from '@/store/account'
import { AccountMenu } from './AccountMenu'
import { WorkspaceTabs } from './WorkspaceTabs'
import { WorkspaceContent } from './WorkspaceContent'
import { useWorkspaceViewStore } from '@/store/workspaceView'
import { geometry } from '@/lib/terminalLayout'
import { PaneInspector, type PaneTool, type ToolBounds } from './PaneInspector'
import { ServerInspector } from './ServerInspector'
import { ServerStatusBar } from './ServerStatusBar'
import { AiInspector } from '@/components/Agent/AiInspector'
import { WorkspaceActions } from './WorkspaceActions'

const SettingsPage = lazy(() => import('@/components/SettingsDialog').then((m) => ({ default: m.SettingsPage })))
const SnippetDialog = lazy(() => import('@/components/Snippets/SnippetDialog').then((m) => ({ default: m.SnippetDialog })))

export function Layout() {
  const { tabs, activeTabId } = useSessionStore()
  const { activePage, openSftp, openVault, openPortMapping } = useWorkspaceViewStore()
  const { sidebarWidth, setSidebarWidth, terminalTheme, updateChannel } = useSettingsStore()
  const theme = useResolvedTheme()
  const { tree, maximizedId } = useTerminalLayoutStore()
  const splitActive = tree?.type === 'split'
  const panes = splitActive ? geometry(tree).panes : []
  const { collapsed: sidebarHidden, toggle: toggleSidebarVisibility, collapse: collapseSidebar, expand: expandSidebar } = useSplitSidebar(splitActive)
  const [sidebarButtonMotion, setSidebarButtonMotion] = useState(false)
  const resizeSidebar = useCallback((width: number) => {
    setSidebarButtonMotion(false)
    setSidebarWidth(width)
  }, [setSidebarWidth])
  const expandSidebarToDefault = useCallback(() => {
    setSidebarButtonMotion(false)
    setSidebarWidth(DEFAULT_DESKTOP_SIDEBAR_WIDTH)
    expandSidebar()
  }, [setSidebarWidth, expandSidebar])
  const toggleSidebar = useCallback(() => {
    setSidebarButtonMotion(true)
    if (sidebarHidden) setSidebarWidth(DEFAULT_DESKTOP_SIDEBAR_WIDTH)
    toggleSidebarVisibility()
  }, [sidebarHidden, setSidebarWidth, toggleSidebarVisibility])
  const inspectorWidth = useDesktopShellStore((s) => s.inspectorWidth)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [snippetQuick, setSnippetQuick] = useState<{ target: SnippetTarget | null } | null>(null)
  const [profileForm, setProfileForm] = useState<{ presetGroupId?: string } | null>(null)
  const openProfileForm = useCallback((presetGroupId?: string) => setProfileForm({ presetGroupId }), [setProfileForm])
  const settingsPage = useDesktopShellStore((s) => s.settingsPage)
  const settingsBackupFiles = useDesktopShellStore((s) => s.settingsBackupFiles)
  const settingsTab = settingsPage ?? 'appearance'
  const settingsOpen = settingsPage !== null
  const [tools, setTools] = useState<Record<string, { mode: PaneTool | 'choose' | null; aiVisited: boolean }>>({})
  const [stack, setStack] = useState<string[]>([])
  const front = useCallback((id: string) => {
    setStack((current) => current.at(-1) === id ? current : [...current.filter((item) => item !== id), id])
  }, [])
  const changeTool = useCallback((id: string, mode: PaneTool | 'choose' | null) => {
    setTools((current) => ({ ...current, [id]: { mode, aiVisited: mode === 'ai' || Boolean(current[id]?.aiVisited) } }))
    if (mode) front(id)
  }, [front])
  const openTabAi = useCallback((tabId: string) => changeTool(tabId, 'ai'), [changeTool])
  const askAi = useCallback((tabId: string, text: string) => {
    const sessions = useSessionStore.getState()
    const tab = sessions.tabs.find((item) => item.id === tabId)
    if (!tab?.sessionId || tab.status !== 'connected' || !text.trim()) return
    useAiStore.getState().setTerminalQuote(tabId, { sessionId: tab.sessionId, text })
    sessions.setActiveTab(tabId)
    openTabAi(tabId)
  }, [openTabAi])
  const setInspectorWidth = useDesktopShellStore(s => s.setInspectorWidth)
  const [workspaceWidth, setWorkspaceWidth] = useState(window.innerWidth)
  const body = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState<ToolBounds>({ left: 0, top: 0, width: 0, height: 0 })
  const workspace = useRef<HTMLDivElement>(null)
  const sessionView = useRef<HTMLDivElement>(null)
  const settingsReturnFocus = useRef<HTMLElement | null>(null)
  const wasSettingsOpen = useRef(false)
  const knownTabs = useRef(new Set<string>())
  const focusAfterResizeCollapse = useRef(false)
  const sidebar = useRef<HTMLElement>(null)
  const sidebarSpace = useRef<HTMLDivElement>(null)
  const suppressSidebarHover = useRef(false)
  const preview = useSidebarPreview(sidebarHidden, settingsOpen, sidebar)
  const sidebarInteractive = !sidebarHidden || preview.interactive
  const { desktop, mac, showControls, maximized, minimize, toggleMaximize, close } = useWindowControls()
  const visibleSidebarWidth = Math.max(MIN_DESKTOP_SIDEBAR_WIDTH, Math.min(MAX_DESKTOP_SIDEBAR_WIDTH, sidebarWidth))
  const { fetchProfiles, fetchGroups } = useProfileStore()
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const terminal = activePage === 'terminal' && Boolean(activeTab?.profileId)
  const rightSidebar = activeTabId ? tools[activeTabId]?.mode : null
  const rightSidebarVisible = !splitActive && Boolean(rightSidebar) && !settingsOpen && terminal
  const sidebarOverlay = workspaceWidth < inspectorWidth + 480 + 8
  const terminalThemeId = resolveTerminalThemeId(terminalTheme, theme)
  const terminalPalette = getTerminalThemeMeta(terminalThemeId)

  const openSettings = useCallback((tab: SettingsTab, backupFiles = false) => {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && !focused.closest('.settings-page')) settingsReturnFocus.current = focused
    useDesktopShellStore.getState().setSettingsPage(tab, backupFiles)
  }, [])

  useEffect(() => {
    if (!sidebarHidden) suppressSidebarHover.current = false
    if (sidebarHidden && focusAfterResizeCollapse.current) {
      focusAfterResizeCollapse.current = false
      sessionView.current?.querySelector<HTMLButtonElement>('.shell-fixed-top-controls button')?.focus()
    }
  }, [sidebarHidden])

  useEffect(() => {
    if (!settingsOpen && wasSettingsOpen.current) {
      const previous = settingsReturnFocus.current
      const fallback = sessionView.current?.querySelector<HTMLElement>(sidebarHidden ? '.shell-top-controls button' : '.shell-account')
      const target = previous?.isConnected && previous !== document.body && !previous.closest('[inert]') ? previous : fallback
      target?.focus()
    }
    wasSettingsOpen.current = settingsOpen
  }, [settingsOpen, sidebarHidden])

  useEffect(() => { void fetchProfiles(); void fetchGroups() }, [fetchProfiles, fetchGroups])
  useEffect(() => {
    const measure = () => {
      if (!workspace.current || !body.current) return
      setWorkspaceWidth(workspace.current.clientWidth)
      const area = workspace.current.getBoundingClientRect()
      const canvas = body.current.getBoundingClientRect()
      setBounds({ left: canvas.left - area.left, top: canvas.top - area.top, width: canvas.width, height: canvas.height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (workspace.current) observer.observe(workspace.current)
    if (body.current) observer.observe(body.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const live = new Set(tabs.map((tab) => tab.id))
    knownTabs.current.forEach((id) => { if (!live.has(id)) useSidebarDetailStore.getState().clearTab(id) })
    if ([...knownTabs.current].some((id) => !live.has(id))) {
      setTools((items) => Object.fromEntries(Object.entries(items).filter(([id]) => live.has(id))))
      setStack((items) => items.filter((id) => live.has(id)))
    }
    knownTabs.current = live
  }, [tabs])
  useEffect(() => {
    const unregister = [
      registerDesktopAction('palette', () => setPaletteOpen((v) => !v)),
      registerDesktopAction('open-ai', () => {
        const { tabs, activeTabId } = useSessionStore.getState()
        const tab = tabs.find((item) => item.id === activeTabId && item.profileId)
        if (!tab) throw new Error('请先打开一个 SSH 标签页')
        if (useWorkspaceViewStore.getState().activePage !== 'terminal') useSessionStore.getState().setActiveTab(tab.id)
        openTabAi(tab.id)
      }),
      registerDesktopAction('sync-settings', () => openSettings('sync')),
      registerDesktopAction('backup-files', () => openSettings('backup', true)),
      registerDesktopAction('add-server', openProfileForm),
      registerDesktopAction('account-settings', () => { const account = useAccountStore.getState().status; if (!account?.loggedIn || account.sessionState === 'reauth_required') useAccountDialogStore.getState().open('login', account?.user?.email); else openSettings('account') }),
      registerDesktopAction('snippets', () => setSnippetsOpen(true)),
      registerDesktopAction('snippet-quick', () => setSnippetQuick({ target: snippetTarget() })),
      registerDesktopAction('sidebar', toggleSidebar),
    ]
    const handler = (event: KeyboardEvent) => {
      const action = shortcutAction(event)
      if (!action || event.defaultPrevented || (document.querySelector('[role="dialog"]') && (action !== 'palette' || document.querySelector('.snippet-quick-picker')))) return
      event.preventDefault()
      event.stopPropagation()
      if (settingsOpen && action !== 'sync-settings' && action !== 'account-settings') return
      runDesktopAction(action)
    }
    document.addEventListener('keydown', handler, true)
    return () => { unregister.forEach((fn) => fn()); document.removeEventListener('keydown', handler, true) }
  }, [toggleSidebar, openSettings, openProfileForm, settingsOpen, openTabAi])

  const topControls = <div className="shell-top-controls">
    <ShellIconButton label={`${sidebarHidden ? '展开' : '折叠'}侧栏 (Ctrl/Cmd+Shift+B)`} showTooltip={!sidebarHidden} aria-expanded={sidebarInteractive} aria-controls="desktop-main-sidebar" data-sidebar-preview-trigger={sidebarHidden || undefined}
      onPointerEnter={(event) => { if (!suppressSidebarHover.current) preview.enter(event) }}
      onPointerLeave={(event) => { suppressSidebarHover.current = false; preview.leave(event) }}
      onClick={() => { suppressSidebarHover.current = !sidebarHidden; runDesktopAction('sidebar') }}>
      {sidebarHidden ? <PanelLeft size={16} /> : <PanelLeftClose size={16} />}
    </ShellIconButton>
    <ShellIconButton label="搜索服务器、密钥或命令 (Ctrl/Cmd+Shift+K)" onClick={() => setPaletteOpen(true)}><Search size={16} /></ShellIconButton>
  </div>

  return <div className={`eizhu-app desktop-shell ${mac ? 'is-mac' : ''} ${sidebarHidden ? 'sidebar-is-hidden' : ''} ${terminal ? 'has-terminal' : ''}`} style={{
    '--shell-sidebar-default-width': `${DEFAULT_DESKTOP_SIDEBAR_WIDTH}px`,
    '--shell-sidebar-inset': `${DESKTOP_SIDEBAR_INSET}px`,
    '--shell-terminal-bg': terminalPalette.theme.background,
    '--shell-terminal-fg': terminalPalette.category === 'dark' ? '#FFFFFF' : '#171717',
  } as CSSProperties} role="application" aria-label="eizhu">
    {showControls && <div className="shell-titlebar-drag-region" data-eizhu-drag-region aria-hidden="true" />}
    <div className="shell-session-view" ref={sessionView} inert={settingsOpen} aria-hidden={settingsOpen || undefined}>
      <div ref={sidebarSpace} className={`shell-sidebar-space ${sidebarHidden ? 'is-collapsed' : ''} ${sidebarButtonMotion ? 'is-button-motion' : ''}`} style={{ width: sidebarHidden ? 0 : visibleSidebarWidth }}>
      <aside ref={sidebar} id="desktop-main-sidebar" className={`eizhu-sidebar shell-sidebar ${sidebarHidden && !preview.present ? 'collapsed' : ''} ${preview.present ? 'is-preview' : ''} ${preview.open ? 'is-preview-open' : ''} ${preview.instantCollapse ? 'is-preview-resting' : ''}`} style={{ width: preview.present ? DEFAULT_DESKTOP_SIDEBAR_WIDTH : visibleSidebarWidth }} aria-label="主导航" aria-hidden={!sidebarInteractive} inert={!sidebarInteractive} onPointerEnter={preview.enter} onPointerLeave={preview.leave}>
        <div className="shell-sidebar-top" data-eizhu-drag-region={desktop || undefined}>
          {!sidebarHidden && topControls}
          <SidebarUpdate channel={updateChannel} generation={workspaceGeneration()} />
        </div>
        <nav className="shell-primary-nav" aria-label="功能导航">
          <Button variant="ghost" className={activePage === 'terminal' && (!tabs.length || !activeTab?.profileId) ? 'is-active' : ''} onClick={() => runDesktopAction('new')}><Plus size={16} /><span>新建连接</span><kbd>{mac ? '⇧⌘T' : 'Ctrl+Shift+T'}</kbd></Button>
          <Button variant="ghost" className={activePage === 'sftp' ? 'is-active' : ''} aria-current={activePage === 'sftp' ? 'page' : undefined} aria-controls="workspace-sftp" onClick={() => void openSftp()}><FolderUp size={16} /><span>SFTP 文件</span></Button>
          <Button variant="ghost" className={activePage === 'port-mapping' ? 'is-active' : ''} aria-current={activePage === 'port-mapping' ? 'page' : undefined} aria-controls="workspace-port-mapping" onClick={openPortMapping}><Waypoints size={16} /><span>端口映射</span></Button>
          <Button variant="ghost" className={activePage === 'vault' ? 'is-active' : ''} aria-current={activePage === 'vault' ? 'page' : undefined} aria-controls="workspace-vault" onClick={openVault}><KeyRound size={16} /><span>密钥管理</span></Button>
          <Button variant="ghost" onClick={() => runDesktopAction('snippets')}><SquareTerminal size={16} /><span>命令片段</span></Button>
        </nav>
        <div className="shell-lists">
          <section className="shell-servers" aria-label="服务器">
            <Sidebar visible={sidebarInteractive && !settingsOpen} onAddServer={openProfileForm} />
          </section>
        </div>
        <div className="shell-sidebar-footer"><AccountMenu onSettings={openSettings} /></div>
      </aside>
      </div>
      <SidebarResizeHandle width={visibleSidebarWidth} collapsed={sidebarHidden} disabled={settingsOpen} measureWidth={() => sidebarSpace.current?.getBoundingClientRect().width || visibleSidebarWidth} onResize={resizeSidebar} onExpand={expandSidebarToDefault} onCollapse={() => {
        setSidebarButtonMotion(false)
        focusAfterResizeCollapse.current = true
        collapseSidebar()
      }} />
      {sidebarHidden && <div className="shell-fixed-top-controls">{topControls}</div>}
      <div className="shell-workspace-area" ref={workspace}>
      <main className="shell-workspace">
        <header className="shell-workspace-header" data-eizhu-drag-region={desktop || undefined}>
          {mac && sidebarHidden && <div className="shell-top-controls-slot" aria-hidden="true" />}
          <WorkspaceTabs />
          <div className="shell-workspace-actions" data-eizhu-drag-region={desktop || undefined}>
            <TerminalSplitMenu iconOnly />
            {terminal && activeTab && !splitActive && <ShellIconButton label="右侧栏" aria-expanded={rightSidebarVisible} aria-controls="desktop-right-sidebar" aria-pressed={rightSidebarVisible} onClick={() => {
              changeTool(activeTab.id, rightSidebarVisible ? null : 'choose')
            }}><PanelRight size={16} /></ShellIconButton>}
            {activePage === 'terminal' && activeTab && <WorkspaceActions terminal={terminal} />}
          </div>
          {showControls && <div className="shell-window-controls-space" aria-hidden="true" />}
        </header>
        <div className="shell-workspace-body" ref={body}>
          <div className="cnt-wrap shell-workspace-content"><WorkspaceContent onAddServer={() => openProfileForm()} onAskAi={askAi} onPaneTool={changeTool} /></div>
        </div>
        {terminal && activeTab && !settingsOpen && <ServerStatusBar key={`${workspaceGeneration()}:${activeTab.id}:${activeTab.sessionId}:${activeTab.status}`} tab={activeTab} />}
      </main>
      <div id="desktop-right-sidebar" className="shell-right-sidebar" hidden={!rightSidebarVisible && !splitActive}>
        <aside className={`shell-inspector shell-inspector-picker ${sidebarOverlay ? 'is-overlay' : ''}`} style={{ width: inspectorWidth }} hidden={!rightSidebarVisible || rightSidebar !== 'choose'} inert={!rightSidebarVisible || rightSidebar !== 'choose'} aria-label="选择侧栏内容">
          <ShellResizeHandle label="调整右侧栏宽度" value={inspectorWidth} min={320} max={560} onChange={setInspectorWidth} reverse />
          <div className="shell-inspector-heading"><span>侧栏</span><ShellIconButton label="关闭右侧栏" onClick={() => activeTab && changeTool(activeTab.id, null)}><X size={15} /></ShellIconButton></div>
          <div className="shell-inspector-choices"><p>从这里开始</p><Button variant="ghost" onClick={() => {
            if (activeTab) openTabAi(activeTab.id)
          }}><AiIcon size={18} /><span>AI</span></Button><Button variant="ghost" onClick={() => activeTab && changeTool(activeTab.id, 'sftp')}><FolderOpen size={18} /><span>SFTP</span></Button></div>
        </aside>
        {tabs.filter((tab) => tab.profileId).map((tab) => {
          const pane = panes.find((item) => item.tabId === tab.id)
          const visible = !settingsOpen && activePage === 'terminal' && (splitActive
            ? Boolean(pane && (!maximizedId || maximizedId === tab.id))
            : tab.id === activeTabId)
          const mode = visible ? tools[tab.id]?.mode : null
          const close = () => changeTool(tab.id, null)
          const choose = () => changeTool(tab.id, 'choose')
          const same = tabs.filter((item) => item.profileName === tab.profileName)
          const title = same.length > 1 ? `${tab.profileName} (${same.indexOf(tab) + 1})` : tab.profileName
          return <PaneInspector key={`${workspaceGeneration()}:${tab.id}`} title={title} pane={pane}
            bounds={bounds} order={stack.filter((id) => panes.some((item) => item.tabId === id)).indexOf(tab.id)} onFront={() => front(tab.id)}
            tool={mode === 'ai' || mode === 'sftp' ? mode : null} onChange={(tool) => changeTool(tab.id, tool)}>
            {tools[tab.id]?.aiVisited && <AiInspector tabId={tab.id} floating={Boolean(pane)} open={mode === 'ai'} overlay={!pane && sidebarOverlay}
              onOpenTab={(id) => { useSessionStore.getState().setActiveTab(id); openTabAi(id) }}
              onClose={close} onChoose={choose} />}
            <ServerInspector tab={tab} open={mode === 'sftp'} overlay={!pane && sidebarOverlay} onClose={close} onChoose={choose} />
          </PaneInspector>
        })}
      </div>
      </div>
    </div>
    {showControls && <WindowControls className="shell-window-controls" maximized={maximized} onMinimize={minimize} onToggleMaximize={toggleMaximize} onClose={close} />}
    <TunnelPrompts key={workspaceGeneration()} />
    <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    {profileForm && <ProfileForm key={profileForm.presetGroupId} open onOpenChange={(open) => !open && setProfileForm(null)} {...profileForm} />}
    {snippetsOpen && <Suspense fallback={null}><SnippetDialog key={workspaceGeneration()} open onOpenChange={setSnippetsOpen} /></Suspense>}
    {snippetQuick && <SnippetQuickPicker key={workspaceGeneration()} target={snippetQuick.target}
      onClose={() => setSnippetQuick(null)} onManage={() => { setSnippetQuick(null); setSnippetsOpen(true) }} />}
    {settingsOpen && <Suspense fallback={<div className="settings-page settings-page-loading"><Loading /></div>}><SettingsPage key={settingsTab} initialTab={settingsTab} initialBackupFiles={settingsBackupFiles} onBack={() => useDesktopShellStore.getState().setSettingsPage(null)} onTabChange={tab => useDesktopShellStore.getState().setSettingsPage(tab)} /></Suspense>}
    <Toaster theme={theme} />
  </div>
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CircleAlert, LoaderCircle, Plus, SquareTerminal, X } from 'lucide-react'
import { leaves, geometry } from '@/lib/terminalLayout'
import { useTerminalLayoutStore } from '@/store/terminalLayout'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSessionStore, type SessionTab } from '@/store/session'
import { useWorkspaceViewStore } from '@/store/workspaceView'
import { useProfileStore } from '@/store/profile'
import { useAiStore } from '@/store/ai'
import { useShallow } from 'zustand/react/shallow'
import { focusActiveTerminal, runDesktopAction } from '@/lib/desktopActions'
import { cn } from '@/lib/utils'
import { resolveServerIcon } from '@/lib/serverIcons'
import { ShellIconButton } from './ShellControls'

function connectionStatus(tab: SessionTab): string {
  if (!tab.profileId) return ''
  switch (tab.status) {
    case 'connected': return tab.latency != null ? `${tab.latency} ms` : '已连接'
    case 'connecting': return '连接中…'
    case 'reconnecting': return `重连中${tab.reconnectAttempt ? ` (${tab.reconnectAttempt})` : ''}`
    case 'error': return '连接失败'
    case 'disconnected': return '已断开'
  }
}

function ConnectionIndicator({ tab }: { tab: SessionTab }) {
  if (tab.status === 'error') return <CircleAlert className="shell-connection-error" size={13} />
  if (tab.status === 'connecting' || tab.status === 'reconnecting') return <LoaderCircle className="shell-connection-pending animate-spin" size={12} />
  const latency = tab.status === 'connected' && tab.latency != null && Number.isFinite(tab.latency) && tab.latency >= 0 ? tab.latency : null
  const quality = latency === null ? null : latency <= 100 ? 'good' : latency <= 300 ? 'fair' : 'slow'
  return <span className={cn('shell-connection-dot', quality && `is-${quality}`)} />
}

export function WorkspaceTabs() {
  const { tabs, activeTabId, setActiveTab } = useSessionStore()
  const workspaces = useTerminalLayoutStore((state) => state.workspaces)
  const [closing, setClosing] = useState<string[]>([])
  const activePage = useWorkspaceViewStore((state) => state.activePage)
  const profiles = useProfileStore((state) => state.profiles)
  const awaitingApproval = useAiStore(useShallow((state) => Object.fromEntries(
    tabs.filter((tab) => {
      const conversation = state.conversations[state.selectedByTab[tab.id] ?? '']
      return tab.status === 'connected' && conversation?.status === 'awaiting_confirmation' &&
        conversation.targets[0]?.sessionId === tab.sessionId
    }).map((tab) => [tab.id, true]),
  )))
  const pendingPane = useRef<string | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const focusOnRemoval = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (!focusOnRemoval.current || tabs.some((tab) => tab.id === focusOnRemoval.current)) return
    focusOnRemoval.current = null
    const selected = scroll.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    ;(selected ?? add.current)?.focus()
  }, [tabs])

  useEffect(() => {
    const host = scroll.current
    if (!host) return
    const reveal = () => host.querySelector('[aria-selected="true"]')?.closest('.shell-tab')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(host)
    // Mouse wheels scroll the tab strip; trackpads retain native horizontal scrolling.
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || host.scrollWidth <= host.clientWidth) return
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientWidth : 1
      host.scrollLeft += event.deltaY * scale
      event.preventDefault()
    }
    host.addEventListener('wheel', wheel, { passive: false })
    return () => { observer.disconnect(); host.removeEventListener('wheel', wheel) }
  }, [activePage, activeTabId, tabs.length, workspaces.length])

  const details = new Map(tabs.map((tab, index) => {
    const name = tab.profileName
    const sameName = (item: SessionTab) => item.profileName === name
    const ordinal = tabs.slice(0, index + 1).filter(sameName).length
    const profile = profiles.find((item) => item.id === tab.profileId)
    const label = `${name}${tabs.filter(sameName).length > 1 ? ` (${ordinal})` : ''}`
    const status = connectionStatus(tab)
    const address = tab.host ? `${tab.username || 'root'}@${tab.host}:${tab.port || 22}` : profile ? `${profile.username}@${profile.host}:${profile.port}` : ''
    const approval = awaitingApproval[tab.id] ? '待确认' : ''
    const description = [label, address, status, approval, tab.cwd, tab.errorMessage].filter(Boolean).join(' · ')
    const Icon = tab.profileId ? resolveServerIcon(profile?.icon) : SquareTerminal
    const accessible = [label, status, approval].filter(Boolean).join(' · ')
    return [tab.id, { tab, label, Icon, status, approval, description, accessible }] as const
  }))

  const closingGroup = closing.length > 0 && workspaces.some(({ tree }) => {
    const ids = leaves(tree)
    return ids.length === closing.length && ids.every((id, index) => id === closing[index])
  })

  return <div className="shell-workspace-tabs">
    <div className="shell-tab-scroll" ref={scroll}>
      <div className="shell-tab-list" role="tablist" aria-label="已打开页面" aria-orientation="horizontal"
        onKeyDown={(event) => {
          if (!(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return
          event.preventDefault()
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          const index = items.findIndex((item) => item === event.target)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
          items[next]?.click()
          items[next]?.focus()
        }}>
        {workspaces.map(({ tree, focusedId }) => {
          const ids = leaves(tree)
          const members = ids.flatMap((id) => {
            const item = details.get(id)
            return item ? [item] : []
          })
          if (!members.length) return null
          const grouped = members.length > 1
          const active = activePage === 'terminal' && focusedId === activeTabId
          const visible = members.filter(({ tab }, index) => index === 0 || tab.id === focusedId || (index === 1 && focusedId === ids[0]))
          const more = members.filter((item) => !visible.includes(item))
          const label = members.map((item) => item.label).join('、')
          return <div key={ids[0]} role="presentation" className={cn('shell-tab', grouped && 'is-group', active && 'is-active')}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" variant="ghost" role="tab" className="shell-tab-select"
                  id={`workspace-tab-${ids[0]}`} aria-controls={ids.map((id) => `workspace-panel-${id}`).join(' ')}
                  aria-selected={active} aria-label={members.map((item) => item.accessible).join('、')}
                  aria-description={grouped ? `当前窗格为${details.get(focusedId)?.label}` : undefined}
                  tabIndex={focusedId === activeTabId ? 0 : -1}
                  onClick={(event) => {
                    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-pane]') : null
                    const id = target?.dataset.pane ?? focusedId
                    setActiveTab(id)
                    if (event.detail > 0) requestAnimationFrame(() => {
                      if (useSessionStore.getState().activeTabId === id) focusActiveTerminal()
                    })
                  }}>
                  {grouped && <svg className="shell-tab-layout" viewBox="0 0 100 100" aria-hidden="true">
                    {geometry(tree).panes.map((pane) => <rect key={pane.tabId} x={pane.x + 2} y={pane.y + 2}
                      width={Math.max(2, pane.width - 4)} height={Math.max(2, pane.height - 4)} rx="6"
                      fill="currentColor" opacity={pane.tabId === focusedId ? 1 : 0.4} />)}
                  </svg>}
                  {visible.map(({ tab, Icon, label, status, approval }) => (
                    <span key={tab.id} data-pane={tab.id} className={cn('shell-tab-member', tab.id === focusedId && 'is-focused')}>
                      {!grouped && <Icon size={14} aria-hidden="true" />}
                      <span className="shell-tab-name">{label}</span>
                      {status && <span className="shell-tab-status" aria-hidden="true"><ConnectionIndicator tab={tab} /></span>}
                      {approval && <span className="shell-tab-approval" aria-hidden="true">{approval}</span>}
                    </span>
                  ))}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={8}>{members.map(({ description, tab }) => <div key={tab.id}>{description}</div>)}</TooltipContent>
            </Tooltip>
            {more.length > 0 && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="shell-tab-more" aria-label={`其他 ${more.length} 个窗格`}>+{more.length}</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent onCloseAutoFocus={(event) => {
                const id = pendingPane.current
                pendingPane.current = null
                if (!id) return
                event.preventDefault()
                setActiveTab(id)
                requestAnimationFrame(() => {
                  if (useSessionStore.getState().activeTabId === id) focusActiveTerminal()
                })
              }}>
                {more.map(({ tab, label, status, approval }) => <DropdownMenuItem key={tab.id} onSelect={() => { pendingPane.current = tab.id }}>{label} {status && <ConnectionIndicator tab={tab} />} {approval}</DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>}
            <ShellIconButton label={grouped ? `关闭分屏组 ${label}` : `关闭 ${label}`} className="shell-tab-close" tabIndex={active ? 0 : -1}
              onClick={(event) => {
                if (grouped) return setClosing(ids)
                if (event.currentTarget.parentElement?.contains(document.activeElement)) focusOnRemoval.current = focusedId
                runDesktopAction('close', focusedId)
              }}><X size={13} /></ShellIconButton>
          </div>
        })}
      </div>
    </div>
    <AlertDialog open={closingGroup} onOpenChange={(open) => { if (!open) setClosing([]) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>关闭这组分屏？</AlertDialogTitle>
          <AlertDialogDescription>将关闭 {closing.length} 个窗格（{closing.map((id) => details.get(id)?.label).join('、')}）并断开其中的连接。若要保留连接，请在分屏菜单中选择“取消分屏”。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            focusOnRemoval.current = closing[0]
            for (const id of closing) runDesktopAction('close', id)
          }}>关闭整组</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <ShellIconButton ref={add} label="新建连接 (Ctrl/Cmd+Shift+T)" className="shell-tab-add" onClick={() => runDesktopAction('new')}><Plus size={16} /></ShellIconButton>
  </div>
}

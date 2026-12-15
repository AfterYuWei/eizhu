import { Loading } from '@/components/ui/loading'
import { lazy,Suspense,useEffect,useState } from 'react'
import { ChevronDown,FolderOpen,X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SessionTab } from '@/store/session'
import { useDesktopShellStore } from '@/store/desktopShell'
import { ShellIconButton,ShellResizeHandle } from './ShellControls'

const ServerDetail = lazy(() => import('@/components/ServerDetail').then((m) => ({ default: m.ServerDetail })))

export function ServerInspector({ tab, open, overlay, onClose, onChoose }: { tab: SessionTab; open: boolean; overlay: boolean; onClose: () => void; onChoose: () => void }) {
  const { inspectorWidth, setInspectorWidth } = useDesktopShellStore()
  const [visited, setVisited] = useState(false)
  useEffect(() => { if (open) setVisited(true) }, [open])
  if (!visited && !open) return null
  return <aside className={`shell-inspector ${overlay ? 'is-overlay' : ''}`} style={{ width: inspectorWidth }} hidden={!open} inert={!open} aria-label="服务器详情">
    <ShellResizeHandle label="调整右侧栏宽度" value={inspectorWidth} min={320} max={560} onChange={setInspectorWidth} reverse />
    <div className="shell-inspector-heading"><Button variant="ghost" className="shell-inspector-switch" aria-label="切换侧栏内容" onClick={onChoose}><FolderOpen size={15} />SFTP<ChevronDown size={13} /></Button><ShellIconButton label="关闭右侧栏" onClick={onClose}><X size={15} /></ShellIconButton></div>
    <div className="shell-inspector-stack">
      <div className="shell-inspector-slot">
        <Suspense fallback={<Loading />}>
          <ServerDetail tabId={tab.id} profileId={tab.profileId} profileName={tab.profileName} host={tab.host || '未知'} port={tab.port || 22} username={tab.username || 'root'} active={open} />
        </Suspense>
      </div>
    </div>
  </aside>
}

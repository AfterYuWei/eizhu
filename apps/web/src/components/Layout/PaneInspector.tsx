import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { GripVertical, Minus, X } from 'lucide-react'
import { ShellIconButton } from './ShellControls'
import { Button } from '@/components/ui/button'
import type { PaneRect } from '@/lib/terminalLayout'

export type PaneTool = 'ai' | 'sftp'
export interface ToolBounds { left: number; top: number; width: number; height: number }

interface Props {
  title: string
  tool: PaneTool | null
  pane?: PaneRect
  bounds: ToolBounds
  order: number
  onFront: () => void
  onChange: (tool: PaneTool | null) => void
  children: ReactNode
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

// Keep the same inspector children mounted when moving between docked and split layouts.
export function PaneInspector({ title, tool, pane, bounds, order, onFront, onChange, children }: Props) {
  const [saved, setSaved] = useState<ToolBounds>()
  const drag = useRef<{ id: number; x: number; y: number; rect: ToolBounds; edge: string } | null>(null)
  const width = Math.min(saved?.width ?? 380, bounds.width)
  const height = Math.min(saved?.height ?? 480, bounds.height)
  const left = clamp(saved?.left ?? (pane ? (pane.x + pane.width) * bounds.width / 100 - width - 16 : 0), 0, bounds.width - width)
  const top = clamp(saved?.top ?? (pane ? pane.y * bounds.height / 100 + 52 : 0), 0, bounds.height - height)
  const rect = { left, top, width, height }

  function adjust(start: ToolBounds, dx: number, dy: number, edge: string) {
    const right = start.left + start.width
    const bottom = start.top + start.height
    if (!edge) {
      setSaved({ ...start, left: clamp(start.left + dx, 0, bounds.width - start.width), top: clamp(start.top + dy, 0, bounds.height - start.height) })
      return
    }
    const x = edge.includes('w') ? clamp(start.left + dx, 0, Math.max(0, right - 300)) : start.left
    const y = edge.includes('n') ? clamp(start.top + dy, 0, Math.max(0, bottom - 260)) : start.top
    setSaved({ left: x, top: y,
      width: edge.includes('e') ? clamp(start.width + dx, 300, bounds.width - x) : right - x,
      height: edge.includes('s') ? clamp(start.height + dy, 260, bounds.height - y) : bottom - y })
  }

  function start(event: PointerEvent<HTMLElement>) {
    const edge = event.currentTarget.dataset.edge ?? ''
    if (event.button !== 0 || !event.isPrimary || (event.target instanceof Element && event.target.closest('button'))) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rect, edge }
  }

  function keyboard(event: KeyboardEvent<HTMLElement>) {
    if (event.target !== event.currentTarget) return
    const dx = event.key === 'ArrowLeft' ? -12 : event.key === 'ArrowRight' ? 12 : 0
    const dy = event.key === 'ArrowUp' ? -12 : event.key === 'ArrowDown' ? 12 : 0
    if (!dx && !dy) return
    event.preventDefault()
    adjust(rect, dx, dy, event.shiftKey ? 'se' : '')
  }

  return <div className={pane ? 'pane-inspector' : 'pane-inspector-docked'} hidden={Boolean(pane && !tool)}
    style={pane ? { left: bounds.left + left, top: bounds.top + top, width, height, zIndex: 24 + order } : undefined}
    onPointerDownCapture={pane ? onFront : undefined} onFocusCapture={pane ? onFront : undefined}
    onPointerMove={(event) => {
      const origin = drag.current
      if (origin && origin.id === event.pointerId) adjust(origin.rect, event.clientX - origin.x, event.clientY - origin.y, origin.edge)
    }}
    onPointerUp={() => { drag.current = null }}
    onPointerCancel={() => { drag.current = null }}
    onLostPointerCapture={() => { drag.current = null }}>
    {pane && <div className="pane-inspector-bar" onPointerDown={start}>
      <span tabIndex={0} className="pane-inspector-grip" onKeyDown={keyboard} title="拖动移动窗口，方向键移动，Shift + 方向键缩放" aria-label={`移动或缩放 ${title}`}><GripVertical size={14} /></span>
      <span className="pane-inspector-title" title={title}>{title}</span>
      <Button variant="ghost" size="sm" aria-pressed={tool === 'ai'} onClick={() => onChange('ai')}>AI</Button>
      <Button variant="ghost" size="sm" aria-pressed={tool === 'sftp'} onClick={() => onChange('sftp')}>SFTP</Button>
      <ShellIconButton label="最小化工具窗口" onClick={() => onChange(null)}><Minus size={14} /></ShellIconButton>
      <ShellIconButton label="关闭工具窗口" onClick={() => { setSaved(undefined); onChange(null) }}><X size={14} /></ShellIconButton>
    </div>}
    {children}
    {pane && ['n','s','e','w','nw','ne','sw','se'].map((edge) => <div key={edge} data-edge={edge}
      className="pane-inspector-edge" style={{ cursor: edge + '-resize' }} onPointerDown={start} />)}
  </div>
}

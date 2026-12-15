// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PaneInspector } from './PaneInspector'

it('拖动可跨窗格、边缘缩放受限，隐藏恢复与窗口变窄时保持可操作', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (width: number, open = true) => act(async () => root.render(<TooltipProvider>
    <PaneInspector title="SSH" tool={open ? 'ai' : null} pane={{ tabId: 'a', x: 0, y: 0, width: 50, height: 100 }}
      bounds={{ left: 0, top: 0, width, height: 700 }} order={1} onFront={() => {}} onChange={() => {}}>
      <input />
    </PaneInspector>
  </TooltipProvider>))
  try {
    await render(1000)
    const panel = host.querySelector<HTMLElement>('.pane-inspector')!
    const drag = async (selector: string, x: number, y: number) => {
      const handle = panel.querySelector<HTMLElement>(selector)!
      handle.setPointerCapture = vi.fn()
      await act(async () => {
        for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
          const move = type !== 'pointerdown'
          handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true,
            clientX: move ? x : 0, clientY: move ? y : 0 }))
        }
      })
    }
    await drag('.pane-inspector-bar', 900, 900)
    expect([panel.style.left, panel.style.top]).toEqual(['620px', '220px'])
    await drag('[data-edge=se]', -200, -400)
    expect([panel.style.width, panel.style.height]).toEqual(['300px', '260px'])
    await render(1000, false)
    expect(panel.hidden).toBe(true)
    await render(460)
    expect(panel.style.left).toBe('160px')
    await render(1000)
    expect(panel.style.left).toBe('620px')
    expect(panel.style.width).toBe('300px')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

// @vitest-environment jsdom
import { StrictMode, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as platform from '@/lib/platform'
import { SettingsPage } from './index'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function selectTab(label: string) {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (element) => element.textContent === label,
  )!
  tab.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
}

it.each(['appearance', 'account'] as const)(
  '账号设置从 %s 入口打开后保持工作区和分类切换可用',
  async (initialTab) => {
    await act(async () =>
      root.render(
        <StrictMode>
          <main>工作区</main>
          <SettingsPage onBack={() => undefined} initialTab={initialTab} />
        </StrictMode>,
      ),
    )
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(host.querySelector('.settings-page-profile')?.textContent).toContain('本地用户')
    expect(document.activeElement?.getAttribute('role')).toBe('tab')

    for (let attempt = 0; attempt < 2; attempt++) {
      await act(async () => selectTab('账号'))
      const panel = document.querySelector('[role="tabpanel"][data-state="active"]')!
      expect(panel.textContent).toContain('登录你的账号')
      expect(panel.querySelector('input[type="email"]')).toBeNull()
      expect(document.querySelector('main')?.textContent).toBe('工作区')

      await act(async () => selectTab('外观'))
      expect(document.querySelector('[role="tabpanel"][data-state="active"]')?.textContent).toContain(
        '外观设置',
      )
    }
  },
  // StrictMode 下反复挂载完整设置页；macOS Intel CI 的实际渲染可能超过默认 5 秒。
  15_000,
)

it('整页设置通过返回应用或 Esc 退出', async () => {
  const onBack = vi.fn()
  await act(async () => root.render(<SettingsPage onBack={onBack} />))
  const back = host.querySelector<HTMLButtonElement>('.settings-page-back')!
  expect(back.textContent).toContain('返回应用')
  await act(async () => back.click())
  expect(onBack).toHaveBeenCalledTimes(1)
  await act(async () => back.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(onBack).toHaveBeenCalledTimes(2)
})

it('SFTP 设置显示系统下载目录，可更改并可恢复默认', async () => {
  vi.spyOn(platform, 'isDesktopRuntime').mockReturnValue(true)
  const defaults = { directory: '/Users/me/Downloads', isDefault: true }
  const setDownloadDirectory = vi.fn(async ({ action }: { action: string }) =>
    action === 'choose' ? { directory: '/Users/me/Work', isDefault: false } : defaults)
  vi.stubGlobal('eizhu', { sftp: { getDownloadDirectory: vi.fn().mockResolvedValue(defaults), setDownloadDirectory } })
  await act(async () => root.render(<SettingsPage onBack={() => undefined} />))
  await act(async () => selectTab('SFTP'))
  const panel = host.querySelector('[role="tabpanel"][data-state="active"]')!
  const find = (label: string) => [...panel.querySelectorAll('button')].find((item) => item.textContent === label)
  expect(panel.textContent).toContain(defaults.directory)
  expect(find('恢复默认')).toBeUndefined()
  await act(async () => find('更改目录')!.click())
  expect(setDownloadDirectory).toHaveBeenLastCalledWith({ action: 'choose' })
  expect(panel.textContent).toContain('/Users/me/Work')
  await act(async () => find('恢复默认')!.click())
  expect(setDownloadDirectory).toHaveBeenLastCalledWith({ action: 'reset' })
  expect(panel.textContent).toContain(defaults.directory)
})

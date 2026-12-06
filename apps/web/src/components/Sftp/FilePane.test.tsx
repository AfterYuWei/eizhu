// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SftpEntry } from '@/types/sftp'
import { createSftpStore, type SftpStoreApi } from '@/store/sftp'
import { setWorkspaceGeneration } from '@/lib/workspaceScope'
import * as platform from '@/lib/platform'
import * as clipboard from '@/lib/clipboard'
import { SftpStoreContext } from './storeContext'
import { FilePane } from './FilePane'

const { api } = vi.hoisted(() => ({ api: { createSession: vi.fn(), list: vi.fn(), closeSession: vi.fn(), getSession: vi.fn(), tree: vi.fn(), transfer: vi.fn() } }))
vi.mock('@/api/sftp', () => ({ sftpApi: api }))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

let host: HTMLDivElement, root: Root, store: SftpStoreApi
beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.resetAllMocks()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  setWorkspaceGeneration(1)
  api.closeSession.mockResolvedValue(undefined)
  store = createSftpStore()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<SftpStoreContext.Provider value={store}><FilePane pane="left" onPickServer={() => {}} /></SftpStoreContext.Provider>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  await store.getState().dispose()
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('Windows 本机盘符能双击进入和返回，路径栏和复制使用原生格式', async () => {
  vi.spyOn(platform, 'getPlatformCapabilities').mockReturnValue({
    ...platform.getPlatformCapabilities(), platform: 'windows', runtime: 'desktop',
  })
  const copy = vi.spyOn(clipboard, 'writeClipboardText').mockResolvedValue(undefined)
  const tab = store.getState().leftTabs[0]
  const drive: SftpEntry = { name: 'C:', path: '/C:/', is_dir: true, size: 0, mod_time: '' }
  const directory: SftpEntry = { name: 'Users', path: '/C:/Users', is_dir: true, size: 0, mod_time: '' }
  api.list.mockImplementation(async (_session: string, path: string) => ({
    path, entries: path === '/' ? [drive] : path === '/C:/' ? [directory] : [],
  }))
  await act(async () => store.setState({ leftTabs: [{ ...tab, sessionId: 'local', entries: [drive] }] }))
  expect(host.querySelector('.sftp-crumb')?.textContent).toBe('此电脑')
  const row = (name: string) => host.querySelector<HTMLElement>('.sftp-cell-name[title="' + name + '"]')!.closest('[role="row"]')!
  const open = new MouseEvent('dblclick', { bubbles: true })
  await act(async () => row('C:').dispatchEvent(open))
  expect(api.list).toHaveBeenLastCalledWith('local', '/C:/', false)
  expect(host.querySelector('.sftp-crumb')?.textContent).toContain('C:\\')
  await act(async () => row('Users').dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="复制路径"]')!.click())
  expect(copy).toHaveBeenCalledWith('C:\\Users')
  await act(async () => row('..').dispatchEvent(open))
  expect(api.list).toHaveBeenLastCalledWith('local', '/', false)

  await act(async () => host.querySelector('.sftp-crumb')!.dispatchEvent(open))
  const input = host.querySelector<HTMLInputElement>('[aria-label="目录路径"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'D:\\文档\\示例')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(api.list).toHaveBeenLastCalledWith('local', '/D:/文档/示例', false)
  expect([...host.querySelectorAll('button')].some((button) => button.title === 'D:\\文档\\示例')).toBe(true)
})

it('Windows 客户端的远端 SFTP 标签仍保留服务器路径', async () => {
  vi.spyOn(platform, 'getPlatformCapabilities').mockReturnValue({
    ...platform.getPlatformCapabilities(), platform: 'windows', runtime: 'desktop',
  })
  const tab = store.getState().leftTabs[0]
  await act(async () => store.setState({ leftTabs: [{
    ...tab, server: { ...tab.server, id: 'remote' }, sessionId: 'remote', path: '/srv/data',
  }] }))
  await act(async () => host.querySelector('.sftp-crumb')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  const input = host.querySelector<HTMLInputElement>('[aria-label="目录路径"]')!
  expect(input.value).toBe('/srv/data')
})

it('Electron 外部拖入在悬停时允许复制，松手才读取本机路径并上传到命中的目录', async () => {
  vi.spyOn(platform, 'getPlatformCapabilities').mockReturnValue({
    ...platform.getPlatformCapabilities(), platform: 'windows', runtime: 'desktop', nativeFilePaths: true,
  })
  vi.spyOn(platform, 'isDesktopRuntime').mockReturnValue(true)
  const pathForFile = vi.fn().mockReturnValue('C:\\Users\\测试\\report.txt')
  vi.stubGlobal('eizhu', { files: { pathForFile } })
  const local = store.getState().leftTabs[0]
  const folder: SftpEntry = { name: 'reports', path: '/srv/reports', is_dir: true, size: 0, mod_time: '' }
  const remote = { ...local, id: 'remote-tab', server: { ...local.server, id: 'remote', name: '服务器' }, sessionId: 'remote', path: '/srv', entries: [folder] }
  await act(async () => store.setState({ leftTabs: [{ ...local, sessionId: 'local' }, remote], activeLeftTabId: remote.id }))
  api.transfer.mockResolvedValue({ tasks: [{ id: 'upload', file_name: 'report.txt', direction: 'upload', status: 'queued', size: 0, transferred: 0, speed: 0, started_at: 0 }] })

  const dataTransfer = { types: ['Files'], items: [{ kind: 'file' }], files: [] as File[], dropEffect: 'none' }
  const drag = (target: Element, type: string, relatedTarget?: Element) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget })
    Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }
  const list = host.querySelector('.sftp-list')!
  const name = host.querySelector('[title="reports"]')!
  await act(async () => expect(drag(list, 'dragover')).toBe(true))
  expect(dataTransfer.dropEffect).toBe('copy')
  expect(list.hasAttribute('data-upload-target')).toBe(true)
  await act(async () => drag(name, 'dragover'))
  expect(host.querySelector('.sftp-drop-status')?.textContent).toContain('服务器:/srv/reports')
  await act(async () => drag(name, 'dragleave', list))
  expect(host.querySelector('.sftp-drop-status')).not.toBeNull()
  await act(async () => drag(list, 'dragleave', document.body))
  expect(host.querySelector('.sftp-drop-status')).toBeNull()
  expect(pathForFile).not.toHaveBeenCalled()

  dataTransfer.files = [new File(['report'], 'report.txt')]
  await act(async () => expect(drag(name, 'drop')).toBe(true))
  expect(api.transfer).toHaveBeenCalledExactlyOnceWith('local', 'remote', ['/C:/Users/测试/report.txt'], '/srv/reports', 'ask', 'preserve', true)
  expect(store.getState().transfers.map((task) => task.id)).toEqual(['upload'])
  expect(host.querySelector('.sftp-drop-status')).toBeNull()
  await act(async () => drag(host.querySelector('.sftp-crumb-row')!, 'dragover'))
  expect(dataTransfer.dropEffect).toBe('none')
})

it('连接、首次读取目录和完成状态依次更新，不把等待过程显示为空目录', async () => {
  const connection = deferred<Awaited<ReturnType<typeof import('@/api/sftp').sftpApi.createSession>>>()
  const listing = deferred<Awaited<ReturnType<typeof import('@/api/sftp').sftpApi.list>>>()
  api.createSession.mockReturnValue(connection.promise)
  api.list.mockReturnValue(listing.promise)
  let pending!: Promise<void>
  await act(async () => { pending = store.getState().connectServer('left', store.getState().leftTabs[0].server) })
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toContain('正在连接')
  expect(host.textContent).not.toContain('空文件夹')
  await act(async () => connection.resolve({ session_id: 'session', status: 'connected', home_dir: '/home' }))
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('正在读取文件列表')
  expect(host.querySelector('[role="progressbar"]')?.hasAttribute('aria-valuenow')).toBe(false)
  expect(host.textContent).not.toContain('空文件夹')
  await act(async () => {
    listing.resolve({ path: '/home', entries: [{ name: 'test.txt', path: '/home/test.txt', is_dir: false, size: 1, mod_time: '' }] })
    await pending
  })
  expect(host.querySelector('[role="progressbar"]')).toBeNull()
  expect(host.textContent).toContain('test.txt')
})

it('已分配会话但等待主机确认时仍显示连接进度；失败后结束进度并可重试', async () => {
  const tab = store.getState().leftTabs[0]
  await act(async () => store.setState({ leftTabs: [{ ...tab, sessionId: 'pending', connecting: true, loading: true }], pendingHostKey: { sessionId: 'request', pane: 'left', tabId: tab.id, serverName: '服务器', fingerprint: 'SHA256:test' } }))
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toContain('等待确认主机指纹')
  await act(async () => store.setState({ leftTabs: [{ ...tab, error: '连接超时' }], pendingHostKey: null }))
  expect(host.querySelector('[role="progressbar"]')).toBeNull()
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('连接超时')
  expect(host.textContent).not.toContain('空文件夹')
  api.createSession.mockRejectedValue(new Error('认证失败'))
  await act(async () => host.querySelector<HTMLButtonElement>('.sftp-pane-error button')!.click())
  expect(api.createSession).toHaveBeenCalled()
  expect(store.getState().leftTabs[0]).toMatchObject({ connecting: false, loading: false, error: '认证失败' })
})

it('连接失效显示重新连接按钮，点击后恢复失效前目录', async () => {
  const tab = store.getState().leftTabs[0]
  await act(async () => {
    store.setState({ leftTabs: [{ ...tab, sessionId: 'old', path: '/work/projects' }] })
    store.getState().acceptSessionStatus('old', 'disconnected')
  })
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('连接已失效')
  const button = host.querySelector<HTMLButtonElement>('.sftp-pane-error button')!
  expect(button.textContent).toBe('重新连接')
  api.getSession.mockResolvedValue({ status: 'disconnected' })
  api.createSession.mockResolvedValue({ session_id: 'new', status: 'connected', home_dir: '/home' })
  api.list.mockResolvedValue({ path: '/work/projects', entries: [] })
  await act(async () => button.click())
  expect(api.list).toHaveBeenCalledExactlyOnceWith('new', '/work/projects', false)
  expect(store.getState().leftTabs[0].path).toBe('/work/projects')
  expect(host.querySelector('.sftp-pane-error')).toBeNull()
})

it('刷新及树视图读取都有进度，切换到其他标签不会沿用旧标签的加载状态', async () => {
  const tab = store.getState().leftTabs[0]
  await act(async () => store.setState({ leftTabs: [{ ...tab, sessionId: 'session', view: 'tree' }] }))
  const tree = deferred<Awaited<ReturnType<typeof import('@/api/sftp').sftpApi.tree>>>()
  api.tree.mockReturnValue(tree.promise)
  let pending!: Promise<void>
  await act(async () => {
    store.setState({ leftTabs: [{ ...tab, sessionId: 'session' }] })
    pending = store.getState().toggleView('left')
  })
  expect(host.querySelector('[role="progressbar"]')).not.toBeNull()
  expect(host.querySelector('.sftp-list-empty')).toBeNull()
  await act(async () => store.setState({ leftTabs: [...store.getState().leftTabs, { ...tab, id: 'other' }], activeLeftTabId: 'other' }))
  expect(host.querySelector('[role="progressbar"]')).toBeNull()
  await act(async () => { tree.resolve({ path: '/', entries: [] }); await pending })
  expect(store.getState().leftTabs[0].loading).toBe(false)
})

it.each(['list', 'tree'] as const)('%s 视图中 Command 多选后右键删除保留全部选中项', async (view) => {
  const entries: SftpEntry[] = ['one.txt', 'two.txt', 'zzz.txt'].map((name) => ({ name, path: `/${name}`, is_dir: false, size: 1, mod_time: '' }))
  const tab = store.getState().leftTabs[0]
  await act(async () => store.setState({ leftTabs: [{
    ...tab, sessionId: 'session', view, entries: view === 'list' ? entries : [],
    tree: { entry: { name: '/', path: '/', is_dir: true, size: 0, mod_time: '' }, children: entries.map((entry) => ({ entry, children: [] })) },
  }] }))
  const rows = host.querySelectorAll<HTMLElement>('[role="row"]')
  await act(async () => rows[0].click())
  await act(async () => rows[1].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  expect(store.getState().leftTabs[0].selected).toEqual(new Set(['/one.txt', '/two.txt']))
  await act(async () => rows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const deleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === '删除')!
  await act(async () => deleteItem.click())
  expect(store.getState().deleteConfirm?.entries.map((entry) => entry.path)).toEqual(['/one.txt', '/two.txt'])
  expect(store.getState().leftTabs[0].selected).toEqual(new Set(['/one.txt', '/two.txt']))
})

it.each(['list', 'tree'] as const)('%s 视图右键未选中项只删除该项', async (view) => {
  const entries: SftpEntry[] = ['one.txt', 'two.txt'].map((name) => ({ name, path: `/${name}`, is_dir: false, size: 1, mod_time: '' }))
  const tab = store.getState().leftTabs[0]
  await act(async () => store.setState({ leftTabs: [{
    ...tab, sessionId: 'session', view, selected: new Set(['/one.txt']), entries,
    tree: { entry: { name: '/', path: '/', is_dir: true, size: 0, mod_time: '' }, children: entries.map((entry) => ({ entry, children: [] })) },
  }] }))
  const rows = host.querySelectorAll<HTMLElement>('[role="row"]')
  await act(async () => rows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const deleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === '删除')!
  await act(async () => deleteItem.click())
  expect(store.getState().deleteConfirm?.entries.map((entry) => entry.path)).toEqual(['/two.txt'])
  expect(store.getState().leftTabs[0].selected).toEqual(new Set(['/one.txt']))
})

it('树形视图工具栏删除包括展开目录内的多选文件', async () => {
  const directory: SftpEntry = { name: 'folder', path: '/folder', is_dir: true, size: 0, mod_time: '' }
  const entries: SftpEntry[] = ['one.txt', 'two.txt'].map((name) => ({ name, path: `/folder/${name}`, is_dir: false, size: 1, mod_time: '' }))
  const tab = store.getState().leftTabs[0]
  await act(async () => store.setState({ leftTabs: [{
    ...tab, sessionId: 'session', view: 'tree', entries: [directory],
    selected: new Set(entries.map((entry) => entry.path)),
    tree: { entry: { ...directory, name: '/', path: '/' }, children: [{ entry: directory, children: entries.map((entry) => ({ entry, children: [] })) }] },
  }] }))
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="删除"]')!.click())
  expect(store.getState().deleteConfirm?.entries).toEqual(entries)
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { type AiConversation, type AiToolCall } from '@eizhu/contracts'
import { TooltipProvider } from '@/components/ui/tooltip'
import { registerTerminalActions } from '@/lib/terminalActions'
import { useAiStore } from '@/store/ai'
import { useAccountStore } from '@/store/account'
import { useSessionStore } from '@/store/session'
import { AiInspector } from './AiInspector'
const api = vi.hoisted(() => ({
  ai: {
    settings: vi.fn(),
    decide: vi.fn(),
    open: vi.fn(),
    send: vi.fn(),
    scope: vi.fn(),
    release: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    stopJob: vi.fn(),
    history: vi.fn(),
    remove: vi.fn(),
    read: vi.fn(),
    cliStatus: vi.fn(),
    capabilities: vi.fn(),
    backend: vi.fn(),
    permission: vi.fn(),
  },
  document: { pick: vi.fn(), readText: vi.fn(), release: vi.fn() },
  events: { on: vi.fn(() => () => {}) },
  clipboard: { write: vi.fn() },
}))
vi.mock('@/lib/bridge', () => ({ bridge: () => api }))
let host: HTMLDivElement, root: Root, c: AiConversation
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)!
beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  vi.stubGlobal('eizhu', api)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollIntoView = vi.fn()
  useAccountStore.setState({
    status: {
      loggedIn: true,
      sessionState: 'authenticated',
      syncEnabled: false,
      user: {
        id: 1,
        email: 'fixture@example.invalid',
        emailVerified: true,
        verificationRequired: false,
        storageUsed: 0,
        storageQuota: 0,
      },
    },
  })
  api.ai.cliStatus.mockResolvedValue([
    { kind: 'codex', path: '/fixture/codex', available: true, message: 'fixture' },
    { kind: 'claude', path: '', available: false, message: '未安装' },
  ])
  api.ai.capabilities.mockResolvedValue({
    available: true,
    models: [{ id: 'official-model', name: '官方模型' }],
    defaultModel: 'official-model',
  })
  api.document.release.mockResolvedValue(undefined)
  api.ai.backend.mockImplementation(async ({ backend }) => ({
    ...useAiStore.getState().conversations.chat,
    backend,
    status: 'idle',
    messages: c.messages.filter((m) => !m.tool),
  }))
  api.ai.send.mockResolvedValue(undefined)
  api.ai.settings.mockResolvedValue({
    enabled: true,
    providers: [
      {
        id: 'p',
        name: '测试供应商',
        protocol: 'responses',
        endpoint: 'https://fixture.invalid',
        model: 'model-a',
        models: [
          { id: 'model-a', name: '模型A' },
          { id: 'model-b', name: '模型B' },
        ],
        contextWindow: 256000,
        hasApiKey: true,
      },
    ],
    clis: [],
    defaultBackend: { kind: 'official', model: 'official-model' },
  })
  api.ai.decide.mockResolvedValue(undefined)
  api.clipboard.write.mockResolvedValue(undefined)
  c = {
    id: 'chat',
    title: '检查',
    updatedAt: 0,
    backend: { kind: 'official', model: 'official-model' },
    permission: 'confirm',
    revision: 4,
    targets: [
      {
        sessionId: 'a',
        profileId: 'p',
        host: 'a.invalid',
        username: 'test',
        port: 22,
        cwd: '/tmp',
        system: 'Linux',
      },
    ],
    messages: [{ id: 'u', role: 'user', text: '检查' }],
    jobs: [],
    summary: '',
    status: 'idle',
    error: '',
  }
  api.ai.history.mockResolvedValue([
    { id: c.id, title: c.title, updatedAt: c.updatedAt, backend: c.backend },
    { id: 'other-chat', title: '旧对话', updatedAt: 1, backend: c.backend },
  ])
  api.ai.remove.mockResolvedValue(undefined)
  api.ai.scope.mockImplementation(async ({ conversationId }: { conversationId: string }) =>
    useAiStore.getState().conversations[conversationId] ?? c,
  )
  api.ai.release.mockResolvedValue(undefined)
  api.ai.permission.mockImplementation(async ({ permission }) => ({
    ...useAiStore.getState().conversations.chat,
    permission,
  }))
  api.ai.cancel.mockResolvedValue(undefined)
  api.ai.read.mockImplementation(async ({ conversationId }: { conversationId: string }) => ({
    ...useAiStore.getState().conversations[conversationId],
    status: 'idle',
    messages: c.messages.filter((m) => !m.tool),
  }))
  useAiStore.setState(
    { ...useAiStore.getInitialState(), selectedByTab: { 'tab-a': c.id }, conversations: { [c.id]: c } },
    true,
  )
  useSessionStore.setState(
    {
      ...useSessionStore.getInitialState(),
      activeTabId: 'tab-a',
      tabs: [
        { id: 'tab-a', sessionId: 'a', profileId: 'p', profileName: '主机A', status: 'connected' },
        { id: 'tab-b', sessionId: 'b', profileId: 'q', profileName: '主机B', status: 'connected' },
      ],
    },
    true,
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () =>
    root.render(
      <TooltipProvider>
        <AiInspector tabId="tab-a" open overlay={false} onClose={() => {}} onChoose={() => {}} />
      </TooltipProvider>,
    ),
  )
  api.ai.scope.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
async function pending(overrides: Partial<AiToolCall> = {}) {
  const args = {
    sessionId: 'a',
    command: 'printf hello',
    cwd: '/tmp',
    purpose: '检查终端',
    impact: '只读查询',
    timeoutSeconds: 60,
  }
  await act(async () => {
    c = {
      ...c,
      status: 'awaiting_confirmation',
      messages: [
        ...c.messages,
        {
          id: 'tool',
          role: 'tool',
          text: '',
          tool: {
            id: 'call',
            name: 'terminal_execute',
            args,
            sessionId: 'a',
            state: 'pending',
            preview: JSON.stringify(args, null, 2),
            error: '',
            ...overrides,
          },
        },
      ],
    }
    useAiStore.getState().put(c)
  })
}
it('changing terminal tab preserves the independent conversation and never opens another chat', async () => {
  await act(async () => useSessionStore.setState({ activeTabId: 'tab-b' }))
  expect(useAiStore.getState().selectedByTab['tab-a']).toBe('chat')
  expect(api.ai.open).not.toHaveBeenCalled()
  expect(host.textContent).toContain('检查')
})
it('keeps text and multiple commands in one reply and copies the complete reply once', async () => {
  const firstText = { id: 'a1', role: 'assistant' as const, text: '我来查看近期日志。' }
  const tool = (id: string, sessionId: string): AiConversation['messages'][number] => ({
    id,
    role: 'tool',
    text: '',
    tool: {
      id,
      sessionId,
      name: 'terminal_execute',
      args: {},
      state: 'completed',
      preview: 'docker logs gitlab',
      result: '日志内容',
      error: '',
    },
  })
  await act(async () => {
    c = { ...c, status: 'thinking', messages: [...c.messages, firstText, tool('t1', 'a')] }
    useAiStore.getState().put(c)
  })
  const reply = host.querySelector('.ai-message.is-assistant')!
  const command = reply.querySelector('details')!
  await act(async () => {
    command.open = true
  })
  expect(reply.querySelector('[aria-label="复制回复"]')).toBeNull()
  await act(async () => {
    c = {
      ...c,
      status: 'idle',
      messages: [...c.messages, tool('t2', 'a'), { id: 'a2', role: 'assistant', text: '服务运行正常。' }],
    }
    useAiStore.getState().put(c)
  })
  expect(host.querySelectorAll('.ai-message.is-assistant')).toHaveLength(1)
  expect(host.querySelectorAll('[aria-label="AI头像"]')).toHaveLength(1)
  expect(host.querySelector('.ai-message.is-assistant')).toBe(reply)
  expect(reply.querySelector('details')).toBe(command)
  expect(command.open).toBe(true)
  expect(
    [...reply.querySelectorAll('.ai-message-part')].map(
      (part) => part.querySelector('.ai-markdown')?.textContent ?? part.querySelector('summary')?.textContent,
    ),
  ).toEqual(['我来查看近期日志。', '执行记录（2 项）已完成', '服务运行正常。'])
  expect([...reply.querySelectorAll('.ai-command-target')].map((target) => target.textContent)).toEqual([
    'test@a.invalid:22',
    'test@a.invalid:22',
  ])
  const copies = host.querySelectorAll<HTMLButtonElement>('[aria-label="复制回复"]')
  expect(copies).toHaveLength(1)
  await act(async () => copies[0].click())
  expect(api.clipboard.write).toHaveBeenCalledWith({ text: '我来查看近期日志。\n\n服务运行正常。' })

  await act(async () =>
    useAiStore.getState().put({
      ...c,
      messages: [
        ...c.messages,
        { id: 'u2', role: 'user', text: '再检查内存' },
        { id: 'a3', role: 'assistant', text: '内存正常。' },
      ],
    }),
  )
  expect(host.querySelectorAll('.ai-message.is-assistant')).toHaveLength(2)
  expect(host.querySelectorAll('[aria-label="复制回复"]')).toHaveLength(2)
})
it('shows persistent activity before the first token, during tools and while replying, with a working stop action', async () => {
  c = { ...c, messages: [{ ...c.messages[0], startedAt: Date.now() - 2000 }] }
  await act(async () => useAiStore.getState().put({ ...c, status: 'thinking' }))
  const reply = host.querySelector('.ai-message.is-assistant')!
  expect(reply.querySelector('.ai-message-role time')?.textContent).toMatch(/^已处理 /)
  expect(reply.querySelector('.ai-markdown')).toBeNull()
  const status = host.querySelector('.ai-response-status')!
  expect(status.getAttribute('role')).toBe('status')
  expect(status.textContent).toContain('正在思考')
  expect(status.querySelector('svg')).not.toBeNull()
  expect(host.querySelector('.ai-messages .ai-response-status')).toBeNull()
  expect(host.querySelector('[aria-label="停止Agent"]')).not.toBeNull()

  await pending({ state: 'running' })
  await act(async () => useAiStore.getState().put({ ...c, status: 'executing' }))
  expect(status.textContent).toContain('正在执行操作')
  await act(async () => {
    c = { ...c, status: 'thinking', messages: [...c.messages, { id: 'answer', role: 'assistant', text: '' }] }
    useAiStore.getState().put(c)
  })
  expect(status.textContent).toContain('正在思考')
  await act(async () =>
    useAiStore.getState().progress(c.id, { id: 'answer', role: 'assistant', text: '检查结论' }),
  )
  expect(status.textContent).toContain('正在回复')
  expect(host.querySelector('.ai-message.is-assistant')).toBe(reply)
  expect(host.querySelector('.ai-message.is-assistant')?.getAttribute('aria-busy')).toBe('true')

  api.ai.cancel.mockImplementationOnce(async () => {
    useAiStore.getState().put({ ...useAiStore.getState().conversations.chat, status: 'paused' })
  })
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="停止Agent"]')!.click())
  expect(api.ai.cancel).toHaveBeenCalledWith({ conversationId: c.id, sessionId: 'a' })
  expect(host.querySelector('.ai-response-status')).toBeNull()
  expect(document.querySelector('.ai-error-dialog')).toBeNull()
  expect(host.querySelector('.ai-message.is-assistant')?.getAttribute('aria-busy')).toBe('false')
})
it.each(['idle', 'paused', 'error'] as const)(
  'clears the activity indicator when the Agent becomes %s',
  async (status) => {
    await pending()
    expect(host.querySelector('.ai-response-status')?.textContent).toBe('等待你确认 · 检查终端')
    expect(host.querySelector('.ai-response-status .motion-safe\\:animate-spin')).toBeNull()
    await act(async () =>
      useAiStore.getState().put({ ...c, status, error: status === 'error' ? '连接失败' : '' }),
    )
    expect(host.querySelector('.ai-response-status')).toBeNull()
    expect(host.querySelector('[aria-label="停止Agent"]')).toBeNull()
    expect(host.querySelector('.ai-error,[role="alert"]')).toBeNull()
    if (status === 'error')
      expect(document.querySelector('.ai-fixed-notice-copy span')?.textContent).toBe(
        '连接失败',
      )
  },
)
it('approval replaces the composer; copy cannot execute; decision includes revision and scope', async () => {
  await pending()
  expect(host.querySelector('.ai-messages .ai-approval')).toBeNull()
  const approval = host.querySelector('.ai-approval-dock .ai-approval')!
  expect(approval.querySelector('pre')!.textContent).toBe('printf hello')
  expect(approval.textContent).not.toMatch(/terminal_execute|sessionId|timeoutSeconds/)
  expect(approval.textContent).toContain('预计影响 · 只读查询')
  expect(host.querySelector('.ai-composer, [aria-label="AI需求"], #ai-chat-model')).toBeNull()
  expect(approval.querySelector('[aria-label="停止Agent"]')).not.toBeNull()
  expect(approval.querySelector('.ai-command-target')!.textContent).toContain('test@a.invalid:22 · /tmp')
  await act(async () =>
    host.querySelector<HTMLButtonElement>('.ai-approval [aria-label="复制命令"]')!.click(),
  )
  expect(api.clipboard.write).toHaveBeenCalledWith({ text: 'printf hello' })
  expect(api.ai.decide).not.toHaveBeenCalled()
  await act(async () => button('对话内允许此工具').click())
  expect(api.ai.decide).toHaveBeenCalledWith({
    conversationId: 'chat',
    sessionId: 'a',
    callId: 'call',
    decision: 'conversation',
    revision: 4,
  })
})
it.each(['允许本次', '拒绝'])('restores the untouched draft after %s', async (decision) => {
  await fill('审批前留下的草稿')
  await act(async () => useAiStore.getState().setTerminalQuote('tab-a', { sessionId: 'a', text: '待核对的日志' }))
  await pending()
  expect(host.querySelector('.ai-composer')).toBeNull()
  await act(async () => button(decision).click())
  await act(async () => useAiStore.getState().put({ ...c, status: 'thinking', messages: [c.messages[0]] }))
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="AI需求"]')?.value).toBe('审批前留下的草稿')
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="终端引用"]')?.value).toBe('待核对的日志')
  expect(api.ai.send).not.toHaveBeenCalled()
})
it('long task approval copies the exact multiline Unicode command instead of the parameter preview', async () => {
  const command = 'printf "%s\\n" "你好，🌙"\nls -- "项目目录"\n'
  await pending({ name: 'terminal_start', args: { sessionId: 'a', command, cwd: '/tmp/项目' } })
  const approval = host.querySelector('.ai-approval')!
  const lines = [...approval.querySelectorAll('.ai-code-line > span:last-child')].map(
    (line) => line.textContent,
  )
  expect(lines.join('\n')).toBe(command.slice(0, -1))
  await act(async () => approval.querySelector<HTMLButtonElement>('[aria-label="复制命令"]')!.click())
  expect(api.clipboard.write).toHaveBeenCalledWith({ text: command })
  expect(api.ai.decide).not.toHaveBeenCalled()
})
it('file approval retains the path and prepared diff instead of rendering file contents as a shell command', async () => {
  const preview = '文件：/etc/app.conf\n--- 修改前\nport=80\n+++ 修改后\nport=8080'
  await pending({
    name: 'file_edit',
    args: { sessionId: 'a', path: '/etc/app.conf', oldText: 'port=80', newText: 'port=8080' },
    preview,
  })
  const approval = host.querySelector('.ai-approval')!
  expect(approval.textContent).toContain('允许此操作？')
  expect(approval.textContent).toContain('/etc/app.conf')
  expect(approval.textContent).toContain('port=80')
  expect(approval.textContent).toContain('port=8080')
  await act(async () => approval.querySelector<HTMLButtonElement>('[aria-label="复制操作预览"]')!.click())
  expect(api.clipboard.write).toHaveBeenCalledWith({ text: preview })
  expect(api.ai.decide).not.toHaveBeenCalled()
})
it('disconnect disables approval while keeping the current host visible', async () => {
  await pending()
  await act(async () => useSessionStore.getState().updateTabStatus('tab-a', 'disconnected'))
  expect(button('允许本次').disabled).toBe(true)
  expect(button('重新连接')).toBeDefined()
  expect(host.querySelector('.ai-host-name')?.textContent).toBe('主机A')
  expect(api.ai.scope).toHaveBeenLastCalledWith({ conversationId: 'chat', sessionId: 'a' })
})
it('approval failures remain visible and do not silently grant access', async () => {
  api.ai.decide.mockRejectedValue(new Error('审批已失效'))
  await pending()
  await act(async () => button('允许本次').click())
  expect(host.querySelector('.ai-approval')).not.toBeNull()
  expect(document.querySelector('.ai-fixed-notice-copy span')?.textContent).toBe(
    '审批已失效',
  )
  expect(host.querySelector('[role="alert"]')).toBeNull()
})
it('switching or disconnecting another Tab does not update this binding', async () => {
  api.ai.scope.mockClear()
  await fill('A 的草稿')
  await act(async () => {
    useSessionStore.getState().setActiveTab('tab-b')
    useSessionStore.getState().updateTabStatus('tab-b', 'disconnected')
  })
  expect(api.ai.scope).not.toHaveBeenCalled()
  expect(host.querySelector('textarea')?.value).toBe('A 的草稿')
  expect(useAiStore.getState().conversations.chat.targets.map((t) => t.sessionId)).toEqual(['a'])
})
it('refreshes the same session after its Tab reconnects and keeps the draft', async () => {
  await fill('在原主机继续')
  await act(async () => useSessionStore.getState().updateTabStatus('tab-a', 'reconnecting'))
  expect(button('发送').disabled).toBe(true)
  await act(async () => useSessionStore.getState().updateTabStatus('tab-a', 'connected'))
  expect(api.ai.scope).toHaveBeenLastCalledWith({ conversationId: 'chat', sessionId: 'a' })
  expect(button('发送').disabled).toBe(false)
  expect(host.querySelector('textarea')?.value).toBe('在原主机继续')
})
it('rechecks the bound session before send and keeps the draft if the session changes', async () => {
  let finish!: (value: AiConversation) => void
  api.ai.scope.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await fill('使用当前连接')
  await act(async () => button('发送').click())
  expect(api.ai.send).not.toHaveBeenCalled()
  await act(async () => useSessionStore.getState().updateTabStatus('tab-a', 'reconnecting'))
  await act(async () => finish(c))
  expect(api.ai.send).not.toHaveBeenCalled()
  expect(host.querySelector('textarea')?.value).toBe('使用当前连接')
})
it('a failed scope refresh preserves the draft for manual retry', async () => {
  api.ai.scope.mockRejectedValueOnce(new Error('同步连接失败'))
  await fill('保留未发送指令')
  await act(async () => button('发送').click())
  expect(api.ai.send).not.toHaveBeenCalled()
  expect(host.querySelector('textarea')!.value).toBe('保留未发送指令')
  expect(host.querySelector('.ai-fixed-notice')?.textContent).toContain('同步连接失败')
  await act(async () => button('发送').click())
  expect(api.ai.send).toHaveBeenCalledTimes(1)
})
it('permission control is inside the input card and explains all three remote modes', async () => {
  const control = host.querySelector<HTMLButtonElement>('#ai-permission-picker')!
  expect(host.querySelector('.ai-composer #ai-permission-picker')).toBe(control)
  expect(host.querySelector('.ai-session-controls #ai-permission-picker')).toBeNull()
  expect(control.getAttribute('aria-label')).toBe('执行模式：执行前确认')
  await act(async () => control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  const options = [...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
  expect(options).toHaveLength(3)
  expect(options[1].getAttribute('aria-checked')).toBe('true')
  expect(options[0].textContent).toContain('不执行命令或修改文件')
  expect(options[2].textContent).toContain('当前SSH会话范围内')
  await act(async () => options[2].click())
  expect(api.ai.permission).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'chat', permission: 'auto' })
  expect(control.getAttribute('aria-label')).toBe('执行模式：自动执行')
})
it('supplier icon follows the provider and available native CLI instead of a robot', async () => {
  await act(async () =>
    useAiStore.getState().setSettings({
      ...useAiStore.getState().settings!,
      providers: [
        {
          ...useAiStore.getState().settings!.providers[0],
          name: 'DeepSeek',
          endpoint: 'https://api.deepseek.com',
        },
      ],
    }),
  )
  await choose('ai-agent-picker', 'DeepSeek')
  expect(host.querySelector('#ai-agent-picker [data-ai-brand=deepseek]')).not.toBeNull()
  expect(host.querySelector('#ai-agent-picker .lucide-bot')).toBeNull()
  await choose('ai-agent-picker', 'Codex')
  expect(host.querySelector('#ai-agent-picker [data-ai-brand=codex]')).not.toBeNull()
})

it('idle Agent retains independent and all-task stop controls for running jobs', async () => {
  await act(async () => {
    c = {
      ...c,
      status: 'idle',
      jobs: [{ id: 'job1', sessionId: 'a', command: 'sleep 30', status: 'running' }],
    }
    useAiStore.getState().put(c)
  })
  api.ai.stopJob.mockResolvedValue({ ...c, jobs: [] })
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="停止任务 job1"]')!.click())
  expect(api.ai.stopJob).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'chat', jobId: 'job1' })
})

it('blocks sending and Agent selection when AI is disabled', async () => {
  await act(async () =>
    useAiStore
      .getState()
      .setSettings({ enabled: false, providers: [], clis: [], defaultBackend: { kind: 'codex', model: '' } }),
  )
  expect(host.querySelector<HTMLButtonElement>('[id="ai-agent-picker"]')!.disabled).toBe(true)
  expect(host.textContent).toContain('AI 助手尚未启用')
  expect(button('发送').disabled).toBe(true)
})

async function choose(id: string, label: string) {
  await act(async () => document.getElementById(id)!.click())
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role=option]')]
      .find((e) => e.textContent === label)!
      .click(),
  )
}
async function fill(text: string, label = 'AI需求') {
  await act(async () => {
    const input = host.querySelector<HTMLTextAreaElement>(`[aria-label="${label}"]`)!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
it('uses the bound tab terminal quote as visible and removable request context', async () => {
  await act(async () => useAiStore.getState().setTerminalQuote('tab-b', { sessionId: 'b', text: '隔壁主机' }))
  expect(host.querySelector('[aria-label="终端引用"]')).toBeNull()
  await act(async () => useAiStore.getState().setTerminalQuote('tab-a', { sessionId: 'a', text: '连接报错' }))
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="终端引用"]')?.value).toBe('连接报错')
  expect(host.querySelector('.ai-terminal-quote summary')?.textContent).toContain('主机A')
  await fill('解释报错')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="发送"]')!.click())
  expect(api.ai.send).toHaveBeenCalledWith({ conversationId: 'chat', sessionId: 'a', text: '解释报错',
    attachments: [{ name: '终端引用', content: '连接报错' }] })
  expect(host.querySelector('[aria-label="终端引用"]')).toBeNull()
})

it('keeps a queued message through approval and submits it once after the originating turn', async () => {
  await act(async () => useAiStore.getState().put({ ...c, status: 'thinking' }))
  await fill('只查十分钟')
  await act(async () => button('排队发送').click())
  expect(api.ai.send).not.toHaveBeenCalled()
  expect(host.querySelector('.ai-queued-text')?.textContent).toBe('只查十分钟')
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="AI需求"]')?.value).toBe('')
  await fill('另一条还没发送的草稿')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑待发送消息"]')!.click())
  await fill('只查五分钟', '待发送消息正文')
  await act(async () => button('保存').click())
  await pending()
  expect(host.querySelector('.ai-composer')).toBeNull()
  expect(host.querySelector('.ai-queued-message')?.nextElementSibling?.className).toBe('ai-approval-dock')
  expect(host.querySelector('.ai-queued-text')?.textContent).toBe('只查五分钟')
  await act(async () => useSessionStore.setState({ activeTabId: 'tab-b' }))
  const done: AiConversation = { ...c, status: 'idle', messages: [
    { ...c.messages[0], completedAt: 10 },
    { ...c.messages[1], tool: { ...c.messages[1].tool!, state: 'completed', result: { exitCode: 3 } } },
  ] }
  await act(async () => useAiStore.getState().put(done))
  await act(async () => useAiStore.getState().put({ ...done, updatedAt: 20 }))
  expect(api.ai.send).toHaveBeenCalledTimes(1)
  expect(api.ai.send).toHaveBeenCalledWith({ conversationId: 'chat', sessionId: 'a', text: '只查五分钟',
    after: { messageId: 'u', revision: 4 }, attachments: [] })
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="AI需求"]')?.value).toBe('另一条还没发送的草稿')
  expect(host.querySelector('.ai-tool-records > summary')?.textContent).toContain('退出码 3')
  expect(host.querySelector('[aria-label="本轮结果"]')).toBeNull()
})

it('waits for an edit to be saved when the current turn completes during editing', async () => {
  await act(async () => useAiStore.getState().put({ ...c, status: 'thinking' }))
  await fill('原补充内容')
  await act(async () => button('排队发送').click())
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="编辑待发送消息"]')!.click())
  await fill('更新后的补充内容', '待发送消息正文')
  await act(async () => useAiStore.getState().put({ ...c, status: 'idle', messages: [{ ...c.messages[0], completedAt: 10 }] }))
  expect(api.ai.send).not.toHaveBeenCalled()
  await act(async () => button('保存并发送').click())
  expect(api.ai.send).toHaveBeenCalledTimes(1)
  expect(api.ai.send).toHaveBeenCalledWith(expect.objectContaining({ text: '更新后的补充内容' }))
})

it('restores the failed queued message separately when the composer already contains another draft', async () => {
  await act(async () => useAiStore.getState().put({ ...c, status: 'thinking' }))
  await fill('排队的补充内容')
  await act(async () => button('排队发送').click())
  await fill('另外写的草稿')
  await act(async () => useAiStore.getState().put({ ...c, status: 'error', error: '模型中断' }))
  expect(api.ai.send).not.toHaveBeenCalled()
  expect(host.querySelector('[aria-label="未发送消息"] .ai-queued-text')?.textContent).toBe('排队的补充内容')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="发送这条消息"]')!.click())
  expect(api.ai.send).toHaveBeenCalledWith({ conversationId: 'chat', sessionId: 'a', text: '排队的补充内容', attachments: [] })
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="AI需求"]')?.value).toBe('另外写的草稿')
})

it.each(['model failure', 'connection replacement', 'manual stop', 'unknown result', 'withdrawal'])(
  'retains the queued text without sending after %s', async (scenario) => {
    await act(async () => useAiStore.getState().put({ ...c, status: 'thinking' }))
    await fill('先保留这条补充')
    await act(async () => button('排队发送').click())
    if (scenario !== 'model failure') await pending()
    if (scenario === 'manual stop')
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="停止Agent"]')!.click())
    if (scenario === 'withdrawal')
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="撤回排队"]')!.click())
    await act(async () => useAiStore.getState().put({
      ...c,
      status: scenario === 'model failure' ? 'error' : scenario === 'unknown result' ? 'paused' : 'idle',
      revision: scenario === 'connection replacement' ? 5 : 4,
      messages: [{ ...c.messages[0], completedAt: 10 }],
    }))
    expect(api.ai.send).not.toHaveBeenCalled()
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="AI需求"]')?.value).toBe('先保留这条补充')
    expect(host.querySelector('.ai-queued-message')).toBeNull()
  },
)
async function openContextMenu() {
  await act(async () =>
    host
      .querySelector('[aria-label="添加上下文"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
}
async function attach() {
  await openContextMenu()
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
      .find((e) => e.textContent === '上传附件')!
      .click(),
  )
}
it('context menu adds the current terminal selection as an editable draft quote', async () => {
  const unregister = registerTerminalActions('tab-a', {
    selection: () => '选中的终端输出',
    focus: vi.fn(),
    reconnect: vi.fn(),
    search: vi.fn(),
    insert: vi.fn(),
    safeMultiline: () => true,
  })
  try {
    await openContextMenu()
    const item = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
      .find((entry) => entry.textContent === '引用终端选区')!
    await act(async () => item.click())
    expect(host.querySelector<HTMLTextAreaElement>('[aria-label="终端引用"]')?.value).toBe('选中的终端输出')
    expect(api.ai.send).not.toHaveBeenCalled()
  } finally {
    unregister()
  }
})
it('holds the reading position during streaming until the user jumps to the latest message', async () => {
  const messages = host.querySelector<HTMLElement>('[aria-label="对话消息"]')!
  Object.defineProperties(messages, { scrollHeight: { value: 600 }, clientHeight: { value: 180 } })
  const jump = () => host.querySelector<HTMLButtonElement>('[aria-label="回到最新消息"]')
  const updateReply = async (text: string) => act(async () => useAiStore.getState().put({
    ...c, status: 'thinking', messages: [...c.messages, { id: 'reply', role: 'assistant', text }],
  }))
  expect(jump()).toBeNull()
  await act(async () => {
    messages.scrollTop = 120
    messages.dispatchEvent(new Event('scroll'))
  })
  await updateReply('正在生成的回复')
  expect(messages.scrollTop).toBe(120)
  await act(async () => {
    jump()!.focus()
    jump()!.click()
  })
  expect(jump()).toBeNull()
  expect(document.activeElement).toBe(messages)
  messages.scrollTop = 0
  await updateReply('正在生成的回复，追加内容')
  expect(messages.scrollTop).toBe(600)
})
it('composer offers saved suppliers and installed compatible CLIs without the old backend band', async () => {
  expect(host.querySelector('.ai-backend-current')).toBeNull()
  expect(host.textContent).not.toContain('附加选区')
  expect(host.textContent).not.toContain('附加文件')
  await act(async () => document.getElementById('ai-agent-picker')!.click())
  const labels = [...document.querySelectorAll('[role=option]')].map((e) => e.textContent)
  expect(labels).toEqual(['官方AI', '测试供应商', 'Codex'])
  expect(labels).not.toContain('Claude Code')
})
it('Agent and candidate model switches apply to this chat and preserve its draft and scope', async () => {
  await fill('保留草稿')
  await pending()
  expect(host.querySelector('#ai-agent-picker')).toBeNull()
  await act(async () => useAiStore.getState().put({ ...c, status: 'idle', messages: [c.messages[0]] }))
  await choose('ai-agent-picker', '测试供应商')
  expect(api.ai.backend).toHaveBeenLastCalledWith({
    conversationId: 'chat',
    sessionId: 'a',
    backend: { kind: 'custom', providerId: 'p', model: 'model-a' },
  })
  expect(host.querySelector('textarea')!.value).toBe('保留草稿')
  await choose('ai-chat-model', '模型B')
  expect(api.ai.backend).toHaveBeenLastCalledWith({
    conversationId: 'chat',
    sessionId: 'a',
    backend: { kind: 'custom', providerId: 'p', model: 'model-b' },
  })
  expect(useAiStore.getState().conversations.chat.targets[0].sessionId).toBe('a')
  expect(useAiStore.getState().settings!.defaultBackend.kind).toBe('official')
  expect(host.querySelector('textarea')!.value).toBe('保留草稿')
})
it('new chat sends with its chosen supplier and model', async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="新建AI对话"]')!.click())
  await choose('ai-agent-picker', '测试供应商')
  await choose('ai-chat-model', '模型B')
  api.ai.open.mockResolvedValue({
    ...c,
    id: 'new-chat',
    backend: { kind: 'custom', providerId: 'p', model: 'model-b' },
  })
  await fill('新任务')
  await act(async () => button('发送').click())
  expect(api.ai.open).toHaveBeenCalledWith({
    sessionId: 'a',
    backend: { kind: 'custom', providerId: 'p', model: 'model-b' },
  })
  expect(api.ai.send).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'new-chat', text: '新任务', attachments: [] })
})
it('unavailable restored CLI remains unselected and cannot send', async () => {
  await act(async () => useAiStore.getState().put({ ...c, backend: { kind: 'claude', model: '' } }))
  await fill('不得调用')
  expect(document.getElementById('ai-agent-picker')!.textContent).toContain('Agent')
  expect(button('发送').disabled).toBe(true)
  await act(async () => button('发送').click())
  expect(api.ai.send).not.toHaveBeenCalled()
})
it('plus menu uploads text attachments, releases references and allows removal', async () => {
  api.document.pick.mockResolvedValue([{ name: '日志.txt', reference: 'doc1' }])
  api.document.readText.mockResolvedValue('hello')
  await attach()
  expect(api.document.readText).toHaveBeenCalledWith({ reference: 'doc1', maxBytes: 65536 })
  expect(api.document.release).toHaveBeenCalledWith({ reference: 'doc1' })
  expect(host.querySelector('[aria-label="移除附件 日志.txt"]')).not.toBeNull()
  await fill('分析日志')
  await choose('ai-agent-picker', '测试供应商')
  await act(async () => button('发送').click())
  expect(api.ai.send).toHaveBeenCalledWith({
    conversationId: 'chat',
    sessionId: 'a',
    text: '分析日志',
    attachments: [{ name: '日志.txt', content: 'hello' }],
  })
  api.document.pick.mockResolvedValue([{ name: '另一个.txt', reference: 'doc2' }])
  await attach()
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="移除附件 另一个.txt"]')!.click())
  expect(host.querySelector('.ai-attachment-chip')).toBeNull()
})
it('failed attachment reads release all selected references without partially attaching', async () => {
  api.document.pick.mockResolvedValue([
    { name: 'one', reference: 'doc1' },
    { name: 'two', reference: 'doc2' },
  ])
  api.document.readText.mockRejectedValue(new Error('无法读取文件'))
  await attach()
  expect(api.document.release).toHaveBeenCalledTimes(2)
  expect(host.querySelector('.ai-attachment-chip')).toBeNull()
  expect(document.querySelector('.ai-fixed-notice-copy span')?.textContent).toBe(
    '无法读取文件',
  )
  expect(host.querySelector('[role=alert]')).toBeNull()
})

it('keeps one actionable notice by the composer without stealing focus', async () => {
  await fill('未发送草稿')
  const input = host.querySelector('textarea')!
  input.focus()
  const failure: AiConversation = { ...c, status: 'error', error: '模型流已中断', errorCode: 'AI_STREAM_INTERRUPTED' }
  await act(async () => useAiStore.getState().put(failure))
  const notice = host.querySelector('.ai-fixed-notice')!
  expect(notice.nextElementSibling?.classList.contains('ai-composer')).toBe(true)
  expect(notice.textContent).toContain('模型回复中断')
  expect(document.activeElement).toBe(input)
  expect(document.querySelector('[role=dialog]')).toBeNull()
  await act(async () => useAiStore.getState().put({ ...failure, updatedAt: 100 }))
  expect(host.querySelectorAll('.ai-fixed-notice')).toHaveLength(1)
  await act(async () => button('重试回复').click())
  expect(api.ai.retry).toHaveBeenCalledWith({ conversationId: 'chat', sessionId: 'a' })
  expect(input.value).toBe('未发送草稿')
})
it('shows unknown operation with a terminal action and no retry', async () => {
  await pending({ state: 'unknown', error: '命令结果未知，请先核查' })
  await act(async () => useAiStore.getState().put({ ...c, status: 'paused' }))
  expect(host.querySelector('.ai-fixed-notice strong')?.textContent).toBe('执行结果待核查')
  expect(button('查看终端')).toBeDefined()
  expect(button('重试回复')).toBeUndefined()
  await act(async () => useAiStore.getState().put({
    ...c, status: 'idle', messages: [...c.messages, { id: 'next', role: 'user', text: '后续检查' }],
  }))
  expect(host.querySelector('.ai-fixed-notice')).toBeNull()
})
async function openHistory() {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="对话历史"]')!.click())
}
const historyButton = (label: string) =>
  document.querySelector<HTMLButtonElement>('.ai-history-dialog [aria-label="' + label + '"]')!
const deletionButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button')].find((button) => button.textContent === label)!
it('history is a dialog; opening a chat closes it and preserves the current draft', async () => {
  await fill('保留未发送内容')
  expect(host.querySelector('.ai-history-dialog')).toBeNull()
  expect(host.textContent).not.toContain('删除对话')
  await openHistory()
  expect(document.querySelector('[role=dialog]')!.textContent).toContain('主机A · 对话历史')
  expect(document.querySelector('[role=dialog]')!.textContent).not.toContain('查看旧版记录')
  expect(api.ai.history).toHaveBeenCalledWith({ sessionId: 'a' })
  expect(host.querySelector('.ai-history-delete')).toBeNull()
  expect(document.querySelectorAll('.ai-history-dialog .ai-history-delete')).toHaveLength(2)
  await act(async () => historyButton('打开对话：检查').click())
  expect(api.ai.read).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'chat' })
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(host.querySelector('textarea')!.value).toBe('保留未发送内容')
})
it('filters history by title and opens the first result with Enter', async () => {
  await openHistory()
  const search = document.querySelector<HTMLInputElement>('[aria-label="搜索对话标题"]')!
  const searchFor = (query: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, query)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.activeElement).toBe(search)
  expect(historyButton('打开对话：检查').getAttribute('aria-current')).toBe('true')
  await searchFor('无匹配')
  expect(document.querySelector('.ai-history-empty')?.textContent).toBe('没有匹配的对话')
  await searchFor(' 检 ')
  expect(historyButton('打开对话：旧对话')).toBeNull()
  await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(api.ai.read).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'chat' })
  expect(document.querySelector('.ai-history-dialog')).toBeNull()
})
it('canceling a history deletion leaves the chat and the search dialog', async () => {
  await openHistory()
  await act(async () => historyButton('删除对话：旧对话').click())
  expect(document.querySelector('[role=alertdialog]')?.textContent).toContain('旧对话')
  expect(api.ai.remove).not.toHaveBeenCalled()
  await act(async () => deletionButton('取消').click())
  expect(document.querySelector('[role=alertdialog]')).toBeNull()
  expect(historyButton('打开对话：旧对话')).not.toBeNull()
})
it('deleting another chat is restricted to history and preserves the current chat and draft', async () => {
  await fill('当前草稿')
  await openHistory()
  await act(async () => historyButton('删除对话：旧对话').click())
  await act(async () => deletionButton('删除').click())
  expect(api.ai.remove).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'other-chat' })
  expect(document.querySelector('.ai-history-dialog [aria-label="删除对话：旧对话"]')).toBeNull()
  expect(useAiStore.getState().selectedByTab['tab-a']).toBe('chat')
  await act(async () => historyButton('关闭对话历史').click())
  expect(host.querySelector('textarea')!.value).toBe('当前草稿')
  expect(host.querySelector('.ai-history-delete')).toBeNull()
})
it('deleting the current chat clears its selection and leaves history open', async () => {
  await fill('待删除的草稿')
  await openHistory()
  await act(async () => historyButton('删除对话：检查').click())
  await act(async () => deletionButton('删除').click())
  expect(api.ai.remove).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'chat' })
  expect(useAiStore.getState().selectedByTab['tab-a']).toBeNull()
  expect(useAiStore.getState().conversations.chat).toBeUndefined()
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  expect(document.querySelector('.ai-history-dialog [aria-label="删除对话：检查"]')).toBeNull()
  await act(async () => historyButton('关闭对话历史').click())
  expect(host.querySelector('textarea')!.value).toBe('')
})
it('failed history deletion retains the row and shows the error inside the dialog', async () => {
  api.ai.remove.mockRejectedValue(new Error('删除失败'))
  await openHistory()
  await act(async () => historyButton('删除对话：检查').click())
  await act(async () => deletionButton('删除').click())
  expect(document.querySelector('.ai-history-dialog [role=alert]')!.textContent).toBe('删除失败')
  expect(historyButton('删除对话：检查')).not.toBeNull()
  expect(useAiStore.getState().selectedByTab['tab-a']).toBe('chat')
  expect(host.querySelector('[role=alert]')).toBeNull()
})
it('history read failures do not report a false empty history', async () => {
  api.ai.history.mockRejectedValue(new Error('无法读取历史'))
  await openHistory()
  expect(document.querySelector('.ai-history-dialog [role=alert]')!.textContent).toBe('无法读取历史')
  expect(document.querySelector('.ai-history-empty')).toBeNull()
})
it('closing history while loading cannot reopen it when the response arrives', async () => {
  let finish!: (rows: unknown[]) => void
  api.ai.history.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await openHistory()
  await act(async () => historyButton('关闭对话历史').click())
  await act(async () => finish([]))
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(useAiStore.getState().selectedByTab['tab-a']).toBe('chat')
})
it('history delete dispatches only once while its request is pending', async () => {
  let finish!: () => void
  api.ai.remove.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  await openHistory()
  const remove = historyButton('删除对话：旧对话')
  await act(async () => remove.click())
  await act(async () => deletionButton('删除').click())
  expect(remove.disabled).toBe(true)
  await act(async () => remove.click())
  expect(api.ai.remove).toHaveBeenCalledTimes(1)
  await act(async () => finish())
})

async function choosePermission(value: string) {
  await act(async () =>
    document
      .getElementById('ai-permission-picker')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
  await act(async () =>
    document.querySelector<HTMLElement>('.ai-permission-menu [data-permission="' + value + '"]')!.click(),
  )
}
for (const permission of ['observer', 'auto'] as const)
  it(
    'new chat can select ' + permission + ' before its first message and applies it before sending',
    async () => {
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="新建AI对话"]')!.click())
      expect(host.querySelector<HTMLButtonElement>('#ai-permission-picker')!.disabled).toBe(false)
      await choosePermission(permission)
      expect(api.ai.open).not.toHaveBeenCalled()
      expect(api.ai.permission).not.toHaveBeenCalled()
      const created = { ...c, id: 'first-chat' }
      api.ai.open.mockResolvedValue(created)
      api.ai.permission.mockResolvedValue({ ...created, permission })
      await fill('首条消息使用选定模式')
      await act(async () => button('发送').click())
      expect(api.ai.permission).toHaveBeenCalledWith({ sessionId: 'a', conversationId: 'first-chat', permission })
      expect(api.ai.permission.mock.invocationCallOrder[0]).toBeLessThan(
        api.ai.send.mock.invocationCallOrder[0],
      )
      expect(useAiStore.getState().conversations['first-chat'].permission).toBe(permission)
      expect(api.ai.send).toHaveBeenCalledWith({
        conversationId: 'first-chat',
        sessionId: 'a',
        text: '首条消息使用选定模式',
        attachments: [],
      })
    },
  )
it('starting another new chat resets its mode to confirmation', async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="新建AI对话"]')!.click())
  await choosePermission('auto')
  expect(host.querySelector('#ai-permission-picker')!.getAttribute('data-permission')).toBe('auto')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="新建AI对话"]')!.click())
  expect(host.querySelector('#ai-permission-picker')!.getAttribute('data-permission')).toBe('confirm')
})
it('failed initial permission application sends nothing and preserves the new draft and chosen mode', async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="新建AI对话"]')!.click())
  await choosePermission('auto')
  api.ai.open.mockResolvedValue({ ...c, id: 'first-chat' })
  api.ai.permission.mockRejectedValue(new Error('设置执行模式失败'))
  await fill('不得在模式未确认时运行')
  await act(async () => button('发送').click())
  expect(api.ai.send).not.toHaveBeenCalled()
  expect(useAiStore.getState().selectedByTab['tab-a']).toBeNull()
  expect(host.querySelector('textarea')!.value).toBe('不得在模式未确认时运行')
  expect(host.querySelector('#ai-permission-picker')!.getAttribute('data-permission')).toBe('auto')
  expect(document.querySelector('.ai-fixed-notice-copy span')?.textContent).toBe(
    '设置执行模式失败',
  )
})
it('a failed first send retains the draft in the conversation that was created', async () => {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="新建AI对话"]')!.click())
  api.ai.open.mockResolvedValue({ ...c, id: 'first-chat' })
  api.ai.send.mockRejectedValue(new Error('发送失败'))
  await fill('保留这条消息')
  await act(async () => button('发送').click())
  expect(useAiStore.getState().selectedByTab['tab-a']).toBe('first-chat')
  expect(host.querySelector('textarea')!.value).toBe('保留这条消息')
})

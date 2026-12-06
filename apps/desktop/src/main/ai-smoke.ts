import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile, writeFile, readdir, mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { Server, utils } from 'ssh2'
import type { Connection } from 'ssh2'
import type { AddressInfo } from 'node:net'
import { app, type BrowserWindow } from 'electron'
import type { RuntimeHost } from './runtime-host.ts'
import { aiConversationSchema, aiModelCatalogSchema, aiSettingsSchema } from '@eizhu/contracts'
import { modelFixture } from '@eizhu/core/agent/model-fixture'
import { createAiSmokeShell } from './ai-smoke-shell.ts'

/** Explicit loopback services; exercises the real Electron/Worker/SQLite/SSH chain. */
export async function verifyAiDesktop(window: BrowserWindow, runtime: RuntimeHost, root: string) {
  const clients = new Set<Connection>(),
    commands: string[] = [],
    execCommands: string[] = [],
    screenshots: string[] = [],
    profiles: string[] = [],
    conversations: string[] = []
  const sftpServer = [
    '/usr/libexec/sftp-server',
    '/usr/lib/openssh/sftp-server',
    '/usr/lib/ssh/sftp-server',
  ].find(existsSync)
  const remoteDirectory = join(await realpath(root), 'ai-remote-files'),
    remoteFile = join(remoteDirectory, '配置.conf')
  await mkdir(remoteDirectory, { recursive: true })
  await writeFile(remoteFile, '# original\nport=22\n')
  let mode: 'normal' | 'interrupted' | 'long' | 'quota' | 'unauthorized' | 'file' | 'test-text' = 'normal'
  let targetIds: string[] = []
  let directoryRequests = 0,
    inferenceRequests = 0
  let holdModelResponse = false
  let releaseModelResponse: (() => void) | undefined
  const resumeModel = async () => {
    const deadline = performance.now() + 4000
    while (!releaseModelResponse && performance.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25))
    assert.ok(releaseModelResponse, 'The held model response did not arrive')
    releaseModelResponse()
    releaseModelResponse = undefined
  }
  const generated = utils.generateKeyPairSync('ed25519'),
    parsed = utils.parseKey(generated.private)
  assert.ok(!(parsed instanceof Error) && !Array.isArray(parsed))
  const fingerprint =
    'SHA256:' + createHash('sha256').update(parsed.getPublicSSH()).digest('base64').replace(/=+$/, '')
  const ssh = new Server({ hostKeys: [generated.private] }, (client) => {
    clients.add(client)
    client.on('error', () => undefined)
    client.once('close', () => clients.delete(client))
    client.on('authentication', (ctx) =>
      ctx.method === 'password' && ctx.password === 'synthetic-ai-ssh-password' ? ctx.accept() : ctx.reject(),
    )
    client.on('ready', () =>
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (accept) => accept?.())
        session.on('shell', (accept) => {
          const channel = accept()
          channel.on('error', () => undefined)
          channel.write('$ ')
          channel.on(
            'data',
            createAiSmokeShell(
              (data) => channel.write(data),
              commands,
              () => mode === 'long',
            ),
          )
        })
        session.on('subsystem', (accept, reject, info) => {
          if (info.name !== 'sftp' || !sftpServer) {
            reject()
            return
          }
          const channel = accept(),
            child = spawn(sftpServer, ['-d', remoteDirectory], { stdio: 'pipe' })
          child.stderr.on('data', () => undefined)
          child.on('error', () => channel.destroy())
          channel.on('error', () => undefined)
          channel.once('close', () => child.kill())
          child.once('close', () => channel.end())
          channel.pipe(child.stdin)
          child.stdout.pipe(channel)
        })
        session.on('exec', (accept, _reject, info) => {
          execCommands.push(info.command)
          const channel = accept()
          channel.on('error', () => undefined)
          channel.write('/bin/bash\n')
          channel.exit(0)
          channel.end()
        })
      }),
    )
  })
  const http = createServer((req, res) => {
    let body = ''
    req.on('data', (bytes: Buffer) => {
      body += bytes.toString()
      if (body.length > 524288) req.destroy()
    })
    req.on('end', () => {
      if (mode === 'quota' || mode === 'unauthorized') {
        res.writeHead(mode === 'quota' ? 429 : 401)
        res.end()
        return
      }
      const protocol = req.url?.split('/')[1]
      assert.ok(protocol === 'responses' || protocol === 'chat' || protocol === 'anthropic')
      if (req.url?.endsWith('/models')) {
        directoryRequests++
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [
              { id: 'synthetic-ai', name: '合成模型' },
              { id: 'synthetic-alt', name: '合成备用模型' },
            ],
          }),
        )
        return
      }
      inferenceRequests++
      const data = JSON.parse(body)
      const forced =
        data.tool_choice === 'required' || ['function', 'tool', 'any'].includes(data.tool_choice?.type)
      if (forced) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Thinking models do not support forced tool choice' } }))
        return
      }
      const nativeCalls = Array.isArray(data.input)
        ? data.input.filter((item: { type?: string }) => item.type === 'function_call')
        : []
      const executed = nativeCalls.filter((item: { name: string }) => item.name === 'terminal_execute')
      const next = executed.length < 2 ? targetIds[0] : undefined
      const fileResult = Array.isArray(data.input)
        ? data.input.find((item: { type?: string }) => item.type === 'function_call_output')
        : undefined
      const fileVersion = mode === 'file' && fileResult ? JSON.parse(fileResult.output).version : undefined
      const calls =
        mode === 'test-text'
          ? []
          : mode === 'file'
            ? !nativeCalls.length
              ? [{ id: randomUUID(), name: 'file_read', args: { sessionId: targetIds[0], path: remoteFile } }]
              : nativeCalls.length === 1
                ? [
                    {
                      id: randomUUID(),
                      name: 'file_edit',
                      args: {
                        sessionId: targetIds[0],
                        path: remoteFile,
                        version: fileVersion,
                        oldText: 'port=22',
                        newText: 'port=2222',
                      },
                    },
                  ]
                : []
            : mode === 'long'
              ? [
                  {
                    id: randomUUID(),
                    name: 'terminal_start',
                    args: {
                      sessionId: targetIds[0],
                      command: 'sleep 30',
                      cwd: '/tmp',
                      purpose: '长任务中断验收',
                      impact: '合成服务',
                      timeoutSeconds: 60,
                    },
                  },
                ]
              : !nativeCalls.length
                ? [{ id: randomUUID(), name: 'session_info', args: {} }]
                : next
                  ? [
                      {
                        id: randomUUID(),
                        name: 'terminal_execute',
                        args: {
                          sessionId: next,
                          command: "printf '你好'",
                          cwd: '/tmp',
                          purpose: '检查终端输出',
                          impact: '只读查询',
                          timeoutSeconds: 60,
                        },
                      },
                    ]
                  : []
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const payload = Buffer.from(
        modelFixture(
          protocol,
          calls.length
            ? '准备检查当前连接。'
            : '## 检查完成\n\n当前连接已完成检查，退出码为3，请核查服务状态。',
          calls,
          mode !== 'interrupted',
        ),
      )
      res.write(payload.subarray(0, 17))
      if (holdModelResponse) {
        holdModelResponse = false
        releaseModelResponse = () => { res.end(payload.subarray(17)) }
      } else res.end(payload.subarray(17))
    })
  })
  const js = <T = unknown>(source: string, data?: unknown): Promise<T> =>
    window.webContents.executeJavaScript('(async d=>{' + source + '})(' + JSON.stringify(data) + ')')
  const call = <T = unknown>(domain: string, method: string, input?: unknown) =>
    js<T>('return window.eizhu[d.domain][d.method](d.input)', { domain, method, input })
  const wait = async (source: string, timeout = 12000) => {
    const deadline = performance.now() + timeout
    do {
      if (await js<boolean>(source)) return
      await new Promise((r) => setTimeout(r, 50))
    } while (performance.now() < deadline)
    await writeFile(
      join(root, 'ai-v2-failure.png'),
      (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
    )
    const state = await js(
      "const sessions=await window.eizhu.session.list();const connections=await Promise.all(sessions.map(async session=>{const messages=await window.eizhu.session.attach({id:session.id});const state=messages.find(m=>m.type==='connection_state')?.payload;return {...session,stage:state?.stage,errorCode:state?.error_code,waitingForHostKey:state?.waiting_for_host_key}}));return {connections,viewport:{width:innerWidth,height:innerHeight},modelManager:(()=>{const e=document.querySelector('.ai-model-manager');return e?{client:e.clientWidth,scroll:e.scrollWidth,clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,rect:e.getBoundingClientRect().toJSON()}:null})(),status:window.__aiV2?.status,error:window.__aiV2?.error,backend:window.__aiV2?.backend,tools:window.__aiV2?.messages.filter(m=>m.tool).map(m=>({name:m.tool.name,state:m.tool.state,error:m.tool.error})),buttons:[...document.querySelectorAll('.ai-composer button')].map(b=>({text:b.textContent,disabled:b.disabled}))}",
    )
    await writeFile(
      join(root, 'ai-v2-failure.json'),
      JSON.stringify({ condition: source, state }, null, 2) + '\n',
    )
    throw new Error('AI v2 smoke timeout: ' + source + ' ' + JSON.stringify(state))
  }
  const chooseSetting = async (id: string, label: string) => {
    await wait("return !document.querySelector('[role=listbox]')")
    await wait(
      'const control=document.getElementById(' + JSON.stringify(id) + ');return !!control&&!control.disabled',
    )
    await js('document.getElementById(d).click()', id)
    await wait("return !!document.querySelector('[role=listbox]')")
    await js("[...document.querySelectorAll('[role=option]')].find(e=>e.textContent===d).click()", label)
    await wait("return !document.querySelector('[role=listbox]')")
  }
  const snapshot = () => js('return window.__aiV2')
  const read = async () => aiConversationSchema.parse(await snapshot())
  const size = window.getContentSize()
  const throttling = window.webContents.backgroundThrottling
  window.webContents.backgroundThrottling = false
  try {
    ssh.listen(0, '127.0.0.1')
    http.listen(0, '127.0.0.1')
    await Promise.all([once(ssh, 'listening'), once(http, 'listening')])
    const sshPort = (ssh.address() as AddressInfo).port,
      httpPort = (http.address() as AddressInfo).port
    await call('ai', 'setEnabled', { enabled: true })
    for (const protocol of ['responses', 'chat', 'anthropic']) {
      const provider = {
        id: protocol,
        name: '合成 ' + protocol,
        protocol,
        endpoint: 'http://127.0.0.1:' + httpPort + '/' + protocol + '/v1',
        model: 'synthetic-ai',
        contextWindow: 64000,
        apiKey: 'synthetic-ai-api-key',
        clearKey: false,
      }
      const settings = aiSettingsSchema.parse(await call('ai', 'configure', provider))
      assert.ok(!JSON.stringify(settings).includes('synthetic-ai-api-key'))
      const catalog = aiModelCatalogSchema.parse(await call('ai', 'discover', { ...provider, model: '' }))
      assert.equal(catalog.models[0].id, 'synthetic-ai')
      await assert.rejects(call('ai', 'test', { ...provider, model: '' }))
      await assert.rejects(call('ai', 'configure', { ...provider, model: '' }))
      await call('ai', 'test', provider)
      assert.equal(commands.length, 0)
    }
    await call('ai', 'setDefault', { kind: 'custom', providerId: 'responses', model: 'synthetic-ai' })
    await js(
      "window.__aiV2=null;window.eizhu.events.on('eizhu-ai-message',e=>{if(e.conversation)window.__aiV2=e.conversation})",
    )
    const names = ['AI v2 主机A', 'AI v2 主机B']
    for (const name of names) {
      const p = await call<{ id: string }>('profile', 'create', {
        request: {
          name,
          host: '127.0.0.1',
          port: sshPort,
          username: 'synthetic',
          auth_type: 'password',
          password: 'synthetic-ai-ssh-password',
        },
      })
      profiles.push(p.id)
    }
    const loaded = once(window.webContents, 'did-finish-load')
    window.webContents.reload()
    await loaded
    await wait("return !!document.querySelector('.desktop-shell')")
    await js(
      "window.__aiV2=null;window.eizhu.events.on('eizhu-ai-message',e=>{if(e.conversation)window.__aiV2=e.conversation})",
    )
    for (let i = 0; i < names.length; i++) {
      const name = names[i],
        profileId = profiles[i]
      await wait(
        `const row=document.querySelector('[data-profile-id="'+CSS.escape(${JSON.stringify(profileId)})+'"]');if(!row)return false;row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));return true`,
      )
      await wait(
        'const session=(await window.eizhu.session.list()).find(r=>r.profile_id===' +
          JSON.stringify(profileId) +
          ");if(!session)return false;if(session.status==='connected')return true;const messages=await window.eizhu.session.attach({id:session.id});const request=messages.find(m=>m.type==='connection_state')?.payload.host_key_request_id;const trust=[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent==='信任并继续');window.__aiSmokeTrusted??=new Set();if(request&&trust&&!window.__aiSmokeTrusted.has(request)){window.__aiSmokeTrusted.add(request);trust.click()}return false",
        // A shell may legitimately use its 10s initialization fallback after SSH/authentication.
        30000,
      )
      console.log('EIZHU_AI_SSH_CONNECTED', name)
    }
    await wait(
      "for(const dialog of document.querySelectorAll('.connection-dialog'))[...dialog.querySelectorAll('button')].find(b=>b.textContent==='关闭')?.click();return !document.querySelector('.connection-dialog')",
    )
    const sessions = await runtime.call<Array<{ id: string; profile_id: string }>>('session.list')
    targetIds = profiles.map((p) => sessions.find((s) => s.profile_id === p)!.id)
    const switchTab = (name: string) => js(
      "[...document.querySelectorAll('[role=tab]')].find(tab=>tab.textContent.includes(d)).click()", name,
    )
    const fillPrompt = (text: string) => js(
      "const input=document.querySelector('.ai-inspector:not([hidden]) [aria-label=AI需求]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,d);input.dispatchEvent(new Event('input',{bubbles:true}))", text,
    )
    await switchTab(names[0])
    await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'K',ctrlKey:true,shiftKey:true,cancelable:true}))")
    await wait("return !!document.querySelector('.shell-palette [role=combobox]')")
    await js("const input=document.querySelector('.shell-palette [role=combobox]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'打开 AI');input.dispatchEvent(new Event('input',{bubbles:true}))")
    await wait("return [...document.querySelectorAll('.shell-palette .pal-item-label')].some(e=>e.textContent==='打开 AI 对话')")
    await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))")
    await wait("return !document.querySelector('.shell-palette')&&document.querySelector('.ai-inspector:not([hidden])')?.checkVisibility()")
    await js("document.querySelector('button[aria-label=右侧栏]').click()")
    await wait("return !document.querySelector('.ai-inspector:not([hidden])')")
    const terminalPoint = await js<{ x: number; y: number }>(
      "const screen=document.querySelector('.term-pane.is-active .xterm-screen').getBoundingClientRect();return {x:Math.ceil(screen.x)+2,y:Math.ceil(screen.y)+5}",
    )
    window.webContents.sendInputEvent({ type: 'mouseDown', ...terminalPoint, button: 'left', clickCount: 1 })
    window.webContents.sendInputEvent({ type: 'mouseMove', ...terminalPoint, x: terminalPoint.x + 36, modifiers: ['leftbuttondown'] })
    window.webContents.sendInputEvent({ type: 'mouseUp', ...terminalPoint, x: terminalPoint.x + 36, button: 'left', clickCount: 1 })
    await wait("return !!document.querySelector('.term-pane.is-active .terminal-ask-ai')")
    await js("document.querySelector('.terminal-ask-ai').click()")
    await wait("return !!document.querySelector('.ai-inspector:not([hidden]) .ai-terminal-quote')")
    const quotedPrompt = await js<string>("return document.querySelector('.ai-inspector [aria-label=终端引用]').value")
    assert.match(quotedPrompt, /\$/)
    assert.equal(await js("return !!document.querySelector('.ai-backend-current')"), false)
    await wait("return !document.getElementById('ai-agent-picker').disabled")
    await js("document.getElementById('ai-agent-picker').click()")
    await wait("return !!document.querySelector('[role=listbox]')")
    const cliStatuses = await call<Array<{ kind: string; available: boolean }>>('ai', 'cliStatus')
    const cliNames: Record<string, string> = {
      codex: 'Codex',
      claude: 'Claude Code',
      deepseek: 'DeepSeek Harness',
    }
    const availableNames = await js<string[]>(
      "return [...document.querySelectorAll('[role=option]')].map(e=>e.textContent)",
    )
    for (const status of cliStatuses)
      assert.equal(availableNames.includes(cliNames[status.kind]), status.available)
    await js(
      "[...document.querySelectorAll('[role=option]')].find(e=>e.textContent==='合成 responses').click()",
    )
    await chooseSetting('ai-agent-picker', '合成 chat')
    await chooseSetting('ai-agent-picker', '合成 responses')
    await js(
      "document.querySelector('[aria-label=添加上下文]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
    )
    await wait("return !!document.querySelector('[role=menuitem]')")
    assert.deepEqual(
      await js("return [...document.querySelectorAll('[role=menuitem]')].map(e=>e.textContent)"),
      ['引用终端选区', '上传附件'],
    )
    await js(
      "document.querySelector('[role=menu]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
    )
    await wait("return !document.querySelector('[role=menu]')")
    assert.equal(await js("return document.querySelector('.ai-inspector').checkVisibility()"), true)
    assert.equal(
      await js(
        "return !!document.querySelector('.ai-scope-summary')||!!document.querySelector('.ai-session-controls')",
      ),
      false,
    )
    assert.equal(await js("return !!document.querySelector('.ai-scope')"), false)
    assert.equal(
      await js("return document.querySelector('#ai-permission-picker').getAttribute('aria-label')"),
      '执行模式：执行前确认',
    )
    await fillPrompt('合成验收：检查当前连接')
    holdModelResponse = true
    await js("[...document.querySelectorAll('.ai-composer button')].find(b=>b.textContent==='发送').click()")
    await wait("return window.__aiV2?.status==='thinking'&&!document.querySelector('[aria-label=AI需求]').disabled")
    await fillPrompt('合成验收：本轮结束后发送补充')
    const composerWidth = await js<string>("return document.querySelector('.ai-inspector').style.width")
    await js("document.querySelector('.ai-inspector').style.width='320px'")
    assert.equal(await js(
      "const c=document.querySelector('.ai-composer'),r=c.getBoundingClientRect();return c.scrollWidth<=c.clientWidth+1&&['停止Agent','排队发送'].every(label=>{const b=c.querySelector('[aria-label='+label+']');return b?.checkVisibility()&&b.getBoundingClientRect().right<=r.right})",
    ), true)
    await js("document.querySelector('[aria-label=排队发送]').click()")
    await wait("return document.querySelector('.ai-queued-text')?.textContent==='合成验收：本轮结束后发送补充'&&document.querySelector('[aria-label=AI需求]')?.value==='' ")
    await js('await document.fonts.ready;await new Promise(r=>setTimeout(r,150))')
    await writeFile(join(root, 'ai-queued-message.png'), (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG())
    screenshots.push('ai-queued-message.png')
    await js("document.querySelector('.ai-inspector').style.width=d", composerWidth)
    await resumeModel()
    await wait(
      "return window.__aiV2?.status==='awaiting_confirmation'&&!!document.querySelector('.ai-approval')",
    )
    assert.equal(
      await js(
        "const s=document.querySelector('.ai-command-summary'),p=s.querySelector('.ai-command-purpose').getBoundingClientRect(),t=s.querySelector('.ai-command-status').getBoundingClientRect();return p.width>40&&p.right<=t.left&&Math.abs(p.top+p.height/2-t.top-t.height/2)<2",
      ),
      true,
    )
    assert.equal(
      await js(
        "return !!document.querySelector('.ai-approval-dock .ai-approval')&&!document.querySelector('.ai-composer, .ai-session-controls button')",
      ),
      true,
    )
    const proposed = await read()
    conversations.push(proposed.id)
    assert.equal(proposed.targets.length, 1)
    assert.equal(commands.length, 0)
    assert.equal(proposed.targets[0].sessionId, targetIds[0])
    assert.ok(proposed.messages[0].text.includes(quotedPrompt))
    await switchTab(names[1])
    await wait("return !document.querySelector('.ai-inspector:not([hidden])')")
    assert.equal(await js("return [...document.querySelectorAll('[role=tab]')].find(tab=>tab.textContent.includes(d)).querySelector('.shell-tab-approval')?.textContent", names[0]), '待确认')
    assert.equal(await js("return !!document.querySelector('[role=tab][aria-selected=true] .shell-tab-approval')"), false)
    assert.deepEqual(await call('ai', 'history', { sessionId: targetIds[1] }), [])
    await assert.rejects(call('ai', 'read', { conversationId: proposed.id, sessionId: targetIds[1] }))
    await switchTab(names[0])
    await wait("return !!document.querySelector('.ai-inspector:not([hidden]) .ai-approval')")
    assert.equal(commands.length, 0)
    assert.equal(await js("return document.querySelectorAll('.ai-message.is-assistant').length"), 1)
    assert.match(await js<string>("return document.querySelector('.ai-response-status')?.textContent"), /^等待你确认 · /)
    assert.ok(
      await js("return document.querySelector('.ai-message-role time')?.textContent.startsWith('已处理 ')"),
    )
    const request = proposed.messages.find((m) => m.role === 'user')!
    assert.equal(typeof request.startedAt, 'number')
    assert.equal(request.completedAt, undefined)
    assert.equal(await js("return document.querySelectorAll('.ai-messages .ai-approval').length"), 0)
    window.setContentSize(1280, 800)
    await js('await document.fonts.ready;await new Promise(r=>setTimeout(r,150))')
    await writeFile(
      join(root, 'ai-v2-approval.png'),
      (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
    )
    screenshots.push('ai-v2-approval.png')
    const pending = proposed.messages.findLast((m) => m.tool?.state === 'pending')!.tool!
    await js(
      "[...document.querySelectorAll('.ai-approval button')].find(b=>b.textContent==='允许本次').click()",
    )
    await assert.rejects(
      call('ai', 'decide', {
        conversationId: proposed.id, sessionId: targetIds[0],
        callId: pending.id,
        decision: 'once',
        revision: proposed.revision,
      }),
    )
    await wait(
      "return window.__aiV2?.messages.filter(m=>m.tool?.state==='completed'&&m.tool.name==='terminal_execute').length===1&&window.__aiV2?.status==='awaiting_confirmation'",
    )
    assert.equal(commands.length, 1)
    await wait("return document.querySelector('.ai-queued-message')?.nextElementSibling?.classList.contains('ai-approval-dock')")
    assert.equal((await read()).messages.filter((m) => m.role === 'user').length, 1)
    const previousWidth = await js<string>("return document.querySelector('.ai-inspector').style.width")
    for (const width of [320, 560]) for (const dark of [false, true]) {
      await js("document.querySelector('.ai-inspector').style.width=d.width+'px';document.documentElement.classList.toggle('dark',d.dark);await document.fonts.ready;await new Promise(r=>setTimeout(r,150))", { width, dark })
      assert.equal(await js(
        "const a=document.querySelector('.ai-approval-dock'),q=document.querySelector('.ai-queued-message');return a.scrollWidth<=a.clientWidth+1&&q.scrollWidth<=q.clientWidth+1&&q.checkVisibility()&&q.getBoundingClientRect().bottom<=a.getBoundingClientRect().top&&!document.querySelector('.ai-composer')&&[...a.querySelectorAll('button')].every(b=>b.getBoundingClientRect().right<=a.getBoundingClientRect().right)",
      ), true)
      if (width === 320 && !dark) {
        const name = 'ai-queue-approval-320.png'
        await writeFile(join(root, name), (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG())
        screenshots.push(name)
      }
    }
    await js("document.querySelector('.ai-inspector').style.width=d;document.documentElement.classList.remove('dark')", previousWidth)
    await js(
      "[...document.querySelectorAll('.ai-approval button')].find(b=>b.textContent==='允许本次').click()",
    )
    await wait("return window.__aiV2?.status==='idle'&&window.__aiV2?.messages.some(m=>m.role==='user'&&m.text==='合成验收：本轮结束后发送补充')")
    assert.equal(commands.length, 2)
    const completed = await read()
    assert.ok(completed.messages.at(-1)?.text.includes('检查完成'))
    const completedRequest = completed.messages.find((m) => m.id === request.id)!
    assert.ok(completedRequest.completedAt! >= request.startedAt!)
    await wait("return document.querySelector('.ai-message-role time')?.textContent.startsWith('耗时 ')")
    assert.equal(await js("return !!document.querySelector('.ai-response-status')"), false)
    assert.equal(await js("return document.querySelectorAll('.ai-message.is-assistant').length"), 2)
    assert.equal(await js("return document.querySelectorAll('[aria-label=复制回复]').length"), 2)
    assert.equal(completed.messages.filter((m) => m.role === 'user' && m.text === '合成验收：本轮结束后发送补充').length, 1)
    assert.ok(await js("return [...document.querySelectorAll('.ai-tool-records > summary')].some(s=>s.textContent.includes('退出码 3'))"))
    assert.equal(await js(`return !!document.querySelector('[aria-label="本轮结果"]')`), false)
    assert.ok(
      completed.messages.some(
        (m) => m.tool?.name === 'terminal_execute' && JSON.stringify(m.tool.result).includes('你好'),
      ),
    )
    assert.ok(!execCommands.some((c) => c.includes('eizhuAi;')))
    await wait("return !!document.querySelector('.ai-markdown h2')")
    for (const dark of [false, true]) {
      await js(
        "document.documentElement.classList.toggle('dark',d);await new Promise(r=>setTimeout(r,120))",
        dark,
      )
      const name = dark ? 'ai-v2-dark.png' : 'ai-v2-light.png'
      await writeFile(
        join(root, name),
        (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
      )
      screenshots.push(name)
    }
    window.setContentSize(900, 760)
    await js('await new Promise(r=>setTimeout(r,150))')
    await writeFile(
      join(root, 'ai-v2-narrow.png'),
      (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
    )
    screenshots.push('ai-v2-narrow.png')
    window.setContentSize(900, 600)
    await wait("const transcript=document.querySelector('.ai-inspector:not([hidden]) .ai-messages');return transcript.scrollHeight-transcript.clientHeight>=80")
    await js("const transcript=document.querySelector('.ai-inspector:not([hidden]) .ai-messages');transcript.scrollTop=0;transcript.dispatchEvent(new Event('scroll'))")
    await wait("return !!document.querySelector('[aria-label=回到最新消息]')")
    await js("document.querySelector('[aria-label=回到最新消息]').click()")
    await wait("const transcript=document.querySelector('.ai-inspector:not([hidden]) .ai-messages');return !document.querySelector('[aria-label=回到最新消息]')&&transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<2")
    window.setContentSize(900, 760)
    await js("document.querySelector('button[aria-label=右侧栏]').click()")
    await wait("return !document.querySelector('.ai-inspector').checkVisibility()")
    const revisionBeforeReconnect = completed.revision
    const reconnect = await call<{ session_id: string }>('session', 'reconnect', { id: targetIds[0] })
    assert.equal(reconnect.session_id, targetIds[0])
    await wait(
      'return window.eizhu.session.list().then(rows=>rows.some(row=>row.id===' +
        JSON.stringify(targetIds[0]) +
        "&&row.status==='connected'))",
    )
    await wait(
      'return window.__aiV2?.id===' +
        JSON.stringify(proposed.id) +
        '&&window.__aiV2.revision>' +
        revisionBeforeReconnect +
        '&&window.__aiV2.targets.length===1',
    )
    await call('ai', 'scope', { conversationId: proposed.id, sessionId: targetIds[0] })
    mode = 'test-text'
    await call('ai', 'send', { conversationId: proposed.id, sessionId: targetIds[0], text: '相同Tab重连后继续检查', attachments: [] })
    await wait(
      'return window.__aiV2?.id===' +
        JSON.stringify(proposed.id) +
        "&&window.__aiV2.status==='idle'&&window.__aiV2.messages.some(message=>message.role==='user'&&message.text==='相同Tab重连后继续检查')",
    )
    assert.equal((await read()).error, '')
    await js("document.querySelector('button[aria-label=右侧栏]').click()")
    await wait("return document.querySelector('.shell-inspector-picker').checkVisibility()")
    await js(
      "[...document.querySelectorAll('.shell-inspector-choices button')].find(button=>button.textContent==='AI').click()",
    )
    await wait("return document.querySelector('.ai-inspector').checkVisibility()")
    mode = 'normal'
    const beforeBusy = commands.length
    await call('session', 'input', { id: targetIds[0], data: 'unfinished-input' })
    const blocked = aiConversationSchema.parse(
      await call('ai', 'open', {
        sessionId: targetIds[0],
        backend: { kind: 'custom', providerId: 'responses', model: 'synthetic-ai' },
      }),
    )
    conversations.push(blocked.id)
    await call('ai', 'send', { conversationId: blocked.id, sessionId: targetIds[0], text: '检查忙终端', attachments: [] })
    await wait(
      'return window.__aiV2?.id===' +
        JSON.stringify(blocked.id) +
        "&&window.__aiV2.status==='awaiting_confirmation'",
    )
    const approval = (await read()).messages.findLast((m) => m.tool?.state === 'pending')!.tool!
    await call('ai', 'decide', {
      conversationId: blocked.id, sessionId: targetIds[0],
      callId: approval.id,
      decision: 'once',
      revision: (await read()).revision,
    })
    await wait("return window.__aiV2?.status==='paused'")
    assert.equal(commands.length, beforeBusy)
    await call('session', 'input', { id: targetIds[0], data: '\x03' })
    mode = 'interrupted'
    const cut = aiConversationSchema.parse(
      await call('ai', 'open', {
        sessionId: targetIds[0],
        backend: { kind: 'custom', providerId: 'responses', model: 'synthetic-ai' },
      }),
    )
    conversations.push(cut.id)
    await call('ai', 'send', { conversationId: cut.id, sessionId: targetIds[0], text: '验证断流', attachments: [] })
    await wait('return window.__aiV2?.id===' + JSON.stringify(cut.id) + "&&window.__aiV2.status==='error'")
    assert.ok(!(await read()).messages.some((m) => m.tool?.state === 'pending'))
    mode = 'long'
    const long = aiConversationSchema.parse(
      await call('ai', 'open', {
        sessionId: targetIds[0],
        backend: { kind: 'custom', providerId: 'responses', model: 'synthetic-ai' },
      }),
    )
    conversations.push(long.id)
    await call('ai', 'permission', { conversationId: long.id, sessionId: targetIds[0], permission: 'auto' })
    await call('ai', 'send', { conversationId: long.id, sessionId: targetIds[0], text: '运行长任务等待中断', attachments: [] })
    await wait(
      'return window.__aiV2?.id===' +
        JSON.stringify(long.id) +
        "&&window.__aiV2.jobs.some(j=>j.status==='running')",
    )
    await call('ai', 'cancel', { conversationId: long.id, sessionId: targetIds[0] })
    assert.ok((await read()).jobs.every((j) => j.status !== 'running'))
    if (sftpServer) {
      mode = 'file'
      for (const conflict of [true, false]) {
        const chat = aiConversationSchema.parse(
          await call('ai', 'open', {
            sessionId: targetIds[0],
            backend: { kind: 'custom', providerId: 'responses', model: 'synthetic-ai' },
          }),
        )
        conversations.push(chat.id)
        await call('ai', 'send', { conversationId: chat.id, sessionId: targetIds[0], text: '修改远端配置', attachments: [] })
        await wait(
          'return window.__aiV2?.id===' +
            JSON.stringify(chat.id) +
            "&&window.__aiV2.status==='awaiting_confirmation'",
        )
        const pending = (await read()).messages.findLast((m) => m.tool?.state === 'pending')!.tool!
        assert.ok(pending.preview.includes('--- 修改前') && pending.preview.includes('port=2222'))
        if (conflict) await writeFile(remoteFile, '# externally changed\nport=22\n')
        await call('ai', 'decide', {
          conversationId: chat.id, sessionId: targetIds[0],
          callId: pending.id,
          revision: (await read()).revision,
          decision: 'once',
        })
        await wait(
          'return window.__aiV2?.id===' + JSON.stringify(chat.id) + "&&window.__aiV2.status==='idle'",
        )
        const result = (await read()).messages.find((m) => m.tool?.id === pending.id)!.tool!
        if (conflict) {
          assert.equal(result.state, 'failed')
          assert.equal(await readFile(remoteFile, 'utf8'), '# externally changed\nport=22\n')
        } else {
          assert.equal(result.state, 'completed')
          assert.equal(await readFile(remoteFile, 'utf8'), '# externally changed\nport=2222\n')
        }
      }
    }
    mode = 'normal'
    await js("document.querySelector('button[aria-label=AI设置]').click()")
    await wait("return !!document.querySelector('.ai-settings #ai-engine')")
    const manageModels = async (open = true) => {
      const isOpen = "return !!document.querySelector('.ai-model-manager[data-state=open]')"
      if ((await js(isOpen)) !== open)
        await js("document.getElementById(d).click()", open ? 'ai-model-manage' : 'ai-model-done')
      await wait(isOpen + '===' + String(open))
    }
    const probeModels = async () => {
      await manageModels()
      await js("document.getElementById('ai-discover-models').click()")
      await wait(
        "return !!document.getElementById('ai-discovered-model')&&!document.getElementById('ai-enabled').disabled",
      )
    }
    const checkDetected = async (name: string) => {
      await js(
        "[...document.querySelectorAll('#ai-discovered-model .ai-model-option')].find(row=>row.querySelector('.ai-model-name').firstChild.textContent===d).querySelector('[role=checkbox]').click()",
        name,
      )
    }
    const captureSetting = async (name: string) => {
      await wait("return !document.getElementById('ai-enabled').disabled")
      await js('await document.fonts.ready;await new Promise(r=>setTimeout(r,150))')
      assert.equal(
        await js(
          "const panel=document.querySelector('.ai-settings');return panel.scrollWidth<=panel.clientWidth+1&&[...panel.querySelectorAll('.settings-field')].filter(row=>row.checkVisibility()).every(row=>{const label=row.querySelector('.settings-field-info').getBoundingClientRect(),control=row.lastElementChild.getBoundingClientRect();return control.left>=label.right-1||control.top>=label.bottom-1})",
        ),
        true,
      )
      await writeFile(
        join(root, name),
        (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
      )
      screenshots.push(name)
    }
    window.setContentSize(1280, 900)
    await wait("return !!document.querySelector('#ai-key')")
    assert.equal(await js("return document.querySelectorAll('#ai-key').length"), 1)
    assert.equal(await js("return document.querySelectorAll('#ai-cli-path').length"), 0)
    assert.equal(await js("return document.getElementById('ai-context').checkVisibility()"), false)
    const catalogRequests = directoryRequests
    await manageModels()
    assert.equal(await js("return document.querySelectorAll('.ai-model-pool li').length"), 1)
    await probeModels()
    assert.equal(await js("return document.querySelectorAll('#ai-discovered-model li').length"), 1)
    await checkDetected('合成备用模型')
    await captureSetting('ai-settings-available-models.png')
    const modelManagerDark = await js("return document.documentElement.classList.contains('dark')")
    await js("document.documentElement.classList.remove('dark')")
    await captureSetting('ai-settings-available-models-light.png')
    await js("document.documentElement.classList.toggle('dark',d)", modelManagerDark)
    await js("document.getElementById('ai-add-detected').click()")
    await js(
      "const input=document.getElementById('ai-model-name');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'synthetic-manual');input.dispatchEvent(new Event('input',{bubbles:true}))",
    )
    await js("document.getElementById('ai-add-model').click()")
    assert.equal(await js("return document.querySelectorAll('.ai-model-pool li').length"), 3)
    for (const [width, height] of [
      [1280, 900],
      [1280, 720],
      [900, 600],
    ]) {
      window.setContentSize(width, height)
      await js("document.getElementById('ai-model-manage').scrollIntoView({block:'center'})")
      await wait(
        "const e=document.querySelector('.ai-model-manager'),r=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+1&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1",
      )
      await captureSetting(
        width === 1280 && height === 900
          ? 'ai-settings-candidate-pool.png'
          : `ai-settings-candidate-pool-${width}-${height}.png`,
      )
    }
    await manageModels(false)
    window.setContentSize(1280, 900)
    await chooseSetting('ai-model', '合成备用模型')
    await js("document.querySelector('.ai-settings-advanced summary').click()")
    await chooseSetting('ai-context', '256K')
    await js(
      "const input=document.getElementById('ai-context');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'96000');input.dispatchEvent(new Event('input',{bubbles:true}))",
    )
    for (const dark of [false, true]) {
      await js("document.documentElement.classList.toggle('dark',d)", dark)
      await captureSetting(dark ? 'ai-settings-context-dark.png' : 'ai-settings-context-light.png')
    }
    window.setContentSize(900, 760)
    await js("document.getElementById('ai-context').scrollIntoView({block:'center'})")
    await captureSetting('ai-settings-context-narrow.png')
    window.setContentSize(1280, 900)
    await js(
      "[...document.querySelectorAll('.ai-settings button')].find(b=>b.textContent==='保存并使用').click()",
    )
    await wait(
      "return !!document.querySelector('.ai-settings [role=status]')?.textContent.includes('已保存并使用')&&!document.getElementById('ai-enabled').disabled",
    )
    const switched = aiSettingsSchema.parse(await call('ai', 'settings'))
    assert.equal(switched.defaultBackend.model, 'synthetic-alt')
    assert.equal(switched.providers.find((p) => p.id === 'responses')?.contextWindow, 96000)
    assert.equal(switched.providers.find((p) => p.id === 'responses')?.models?.length, 3)
    assert.equal(
      aiConversationSchema.parse(await call('ai', 'read', { conversationId: proposed.id, sessionId: targetIds[0] })).backend.model,
      'synthetic-ai',
    )
    await js("document.querySelector('.settings-page-back').click()")
    await wait("return !!document.querySelector('button[aria-label=AI设置]')")
    await chooseSetting('ai-chat-model', '合成备用模型')
    await wait(
      "return document.getElementById('ai-chat-model').textContent==='合成备用模型'&&!document.getElementById('ai-chat-model').disabled",
    )
    assert.equal(
      aiConversationSchema.parse(await call('ai', 'read', { conversationId: proposed.id, sessionId: targetIds[0] })).backend.model,
      'synthetic-alt',
    )
    const commandsBeforeSwitch = commands.length
    await fillPrompt('切换模型前保留草稿')
    await call('ai', 'send', { conversationId: proposed.id, sessionId: targetIds[0], text: '等待审批时切换模型', attachments: [] })
    await wait("return !!document.querySelector('.ai-approval')")
    assert.equal(await js("return !document.querySelector('.ai-composer')"), true)
    await js("document.querySelector('.ai-approval [aria-label=停止Agent]').click()")
    await wait("return !document.querySelector('.ai-approval')&&!document.getElementById('ai-chat-model').disabled")
    await chooseSetting('ai-chat-model', 'synthetic-ai')
    await wait(
      "return document.getElementById('ai-chat-model').textContent==='synthetic-ai'&&!document.getElementById('ai-chat-model').disabled",
    )
    await wait("return !!document.querySelector('.ai-composer textarea')")
    assert.equal(
      await js("return document.querySelector('.ai-composer textarea').value"),
      '切换模型前保留草稿',
    )
    const handed = aiConversationSchema.parse(await call('ai', 'read', { conversationId: proposed.id, sessionId: targetIds[0] }))
    assert.equal(handed.targets.length, 1)
    assert.ok(handed.summary.includes('等待审批时切换模型'))
    assert.ok(!handed.messages.some((m) => m.tool?.state === 'pending'))
    assert.ok(!handed.messages.some((m) => m.role === 'user' && m.text === '切换模型前保留草稿'))
    assert.equal(commands.length, commandsBeforeSwitch)
    assert.equal(aiSettingsSchema.parse(await call('ai', 'settings')).defaultBackend.model, 'synthetic-alt')
    for (const width of [320, 560])
      for (const dark of [false, true]) {
        await js(
          "document.documentElement.classList.toggle('dark',d.dark);document.querySelector('.ai-inspector').style.width=d.width+'px';await document.fonts.ready;await new Promise(r=>setTimeout(r,150))",
          { width, dark },
        )
        assert.equal(
          await js(
            "const c=document.querySelector('.ai-composer'),r=c.getBoundingClientRect();return Math.abs(document.querySelector('.ai-inspector').getBoundingClientRect().width-d)<1&&c.scrollWidth<=c.clientWidth+1&&[...c.querySelectorAll('.ai-composer-actions button')].every(b=>{const x=b.getBoundingClientRect();return x.left>=r.left&&x.right<=r.right+1})",
            width,
          ),
          true,
        )
        assert.equal(
          await js(
            "const p=document.querySelector('#ai-permission-picker'),a=document.querySelector('#ai-agent-picker'),narrow=d===320;return [p.querySelector('span'),a.querySelector('[data-slot=select-value]')].every(e=>(getComputedStyle(e).display==='none')===narrow)&&(!narrow||([p,a].every(e=>e.getBoundingClientRect().width<=29)&&Math.abs(p.getBoundingClientRect().top-document.querySelector('.ai-submit').getBoundingClientRect().top)<=3))",
            width,
          ),
          true,
        )
        const name = 'ai-composer-' + width + (dark ? '-dark' : '-light') + '.png'
        const capture = await window.webContents.capturePage(undefined, { stayAwake: true })
        const dimensions = capture.getSize(),
          pixels = capture.toBitmap()
        const offset = (50 * dimensions.width + dimensions.width - 20) * 4
        const brightness = (pixels[offset] + pixels[offset + 1] + pixels[offset + 2]) / 3
        assert.ok(dark ? brightness < 130 : brightness > 160, 'Composer theme must be painted before capture')
        await writeFile(join(root, name), capture.toPNG())
        screenshots.push(name)
        await wait("return !document.getElementById('ai-permission-picker').disabled")
        if (width === 320) {
          app.focus({ steal: true })
          window.focus()
          window.webContents.focus()
          await wait('return document.hasFocus()')
          await js(
            "document.getElementById('ai-permission-picker').blur();document.getElementById('ai-permission-picker').focus()",
          )
          await wait(
            "return !!document.querySelector('[role=tooltip]')?.textContent.includes('切换操作权限')",
          )
          await js("document.getElementById('ai-permission-picker').blur()")
          await wait("return !document.querySelector('[role=tooltip]')")
          await js(
            "document.getElementById('ai-agent-picker').blur();document.getElementById('ai-agent-picker').focus()",
          )
          await wait("return !!document.querySelector('[role=tooltip]')?.textContent.includes('切换供应商')")
          await js("document.getElementById('ai-agent-picker').blur()")
          await wait("return !document.querySelector('[role=tooltip]')")
        }
        await js(
          "document.getElementById('ai-permission-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
        )
        await wait("return document.querySelectorAll('.ai-permission-menu [role=menuitemradio]').length===3")
        await wait(
          "const e=document.querySelector('.ai-permission-menu'),r=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+1&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1",
        )
        await js('await document.fonts.ready;await new Promise(r=>setTimeout(r,150))')
        const menuName = 'ai-permission-' + width + (dark ? '-dark' : '-light') + '.png'
        await writeFile(
          join(root, menuName),
          (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
        )
        screenshots.push(menuName)
        await js(
          "document.querySelector('.ai-permission-menu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
        )
        await wait("return !document.querySelector('.ai-permission-menu')")
      }
    await js(
      "document.querySelector('.ai-inspector').style.width='';document.documentElement.classList.remove('dark')",
    )
    await js("document.querySelector('button[aria-label=AI设置]').click()")
    await wait("return document.getElementById('ai-model')?.textContent==='合成备用模型'")
    await manageModels()
    await js('document.querySelector(\'[aria-label="删除模型 synthetic-manual"]\').click()')
    await manageModels(false)
    await js(
      "[...document.querySelectorAll('.ai-settings button')].find(b=>b.textContent==='保存并使用').click()",
    )
    await wait("return !document.getElementById('ai-enabled').disabled")
    assert.equal(
      aiSettingsSchema.parse(await call('ai', 'settings')).providers.find((p) => p.id === 'responses')?.models
        ?.length,
      2,
    )
    assert.equal(await js("return document.getElementById('ai-context').value"), '96000')
    await chooseSetting('ai-source', '合成 chat')
    assert.equal(await js("return document.getElementById('ai-model').textContent"), 'synthetic-ai')
    await chooseSetting('ai-source', '合成 responses')
    assert.equal(await js("return document.getElementById('ai-model').textContent"), '合成备用模型')
    assert.equal(directoryRequests, catalogRequests + 1)
    await chooseSetting('ai-model', 'synthetic-ai')
    await js(
      "[...document.querySelectorAll('.ai-settings button')].find(b=>b.textContent==='保存并使用').click()",
    )
    await wait("return !document.getElementById('ai-enabled').disabled")
    await captureSetting('ai-settings-provider.png')
    await chooseSetting('ai-source', '新增供应商')
    assert.equal(await js("return document.getElementById('ai-protocol').textContent"), 'Responses')
    await js(
      "for(const [id,value] of Object.entries(d)){const input=document.getElementById(id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))}",
      { 'ai-endpoint': 'http://127.0.0.1:' + httpPort + '/responses/v1', 'ai-key': 'synthetic-ai-api-key' },
    )
    const beforeValidation = { directoryRequests, inferenceRequests }
    for (const action of ['测试连接', '保存并使用']) {
      await js(
        "[...document.querySelectorAll('.ai-settings button')].find(b=>b.textContent===d).click()",
        action,
      )
      await wait(
        "return !!document.querySelector('.ai-settings [role=status]')?.textContent.includes('从模型列表中选择')&&!document.getElementById('ai-enabled').disabled",
      )
      assert.equal(await js('return document.activeElement.id'), 'ai-model-manage')
    }
    assert.deepEqual({ directoryRequests, inferenceRequests }, beforeValidation)
    await probeModels()
    assert.equal(directoryRequests, beforeValidation.directoryRequests + 1)
    assert.equal(await js("return document.querySelectorAll('#ai-discovered-model li').length"), 2)
    await checkDetected('合成模型')
    await js("document.getElementById('ai-add-detected').click()")
    await manageModels(false)
    await chooseSetting('ai-model', '合成模型')
    await js(
      "[...document.querySelectorAll('.ai-settings button')].find(b=>b.textContent==='测试连接').click()",
    )
    await wait(
      "return !!document.querySelector('.ai-settings [role=status]')?.textContent.includes('连接与工具调用测试通过')&&!document.getElementById('ai-enabled').disabled",
    )
    assert.equal(inferenceRequests, beforeValidation.inferenceRequests + 1)
    assert.equal((await call<{ providers: unknown[] }>('ai', 'settings')).providers.length, 3)
    await captureSetting('ai-settings-model-discovery.png')
    mode = 'test-text'
    await js(
      "[...document.querySelectorAll('.ai-settings button')].find(b=>b.textContent==='测试连接').click()",
    )
    await wait(
      "return !!document.querySelector('.ai-settings [role=status]')?.textContent.includes('工具兼容性尚未验证')&&!document.getElementById('ai-enabled').disabled",
    )
    assert.equal(inferenceRequests, beforeValidation.inferenceRequests + 2)
    await captureSetting('ai-settings-connection-tools-unverified.png')
    mode = 'normal'
    await chooseSetting('ai-platform', 'DeepSeek')
    assert.equal(await js("return document.getElementById('ai-endpoint').value"), 'https://api.deepseek.com')
    assert.equal(await js("return document.getElementById('ai-protocol').textContent"), 'Chat Completions')
    assert.equal(await js("return document.getElementById('ai-key').value"), '')
    assert.equal(await js("return document.getElementById('ai-model').disabled"), true)
    assert.equal(await js("return document.querySelector('.ai-settings-advanced').open"), false)
    assert.equal(await js("return document.getElementById('ai-protocol').checkVisibility()"), false)
    assert.equal((await call<{ providers: unknown[] }>('ai', 'settings')).providers.length, 3)
    await captureSetting('ai-settings-platform-deepseek.png')
    await js("document.getElementById('ai-platform').click()")
    await wait("return !!document.querySelector('[role=listbox]')")
    assert.equal(await js("return document.querySelectorAll('[role=option]').length"), 12)
    await captureSetting('ai-settings-platform-options.png')
    await js(
      "[...document.querySelectorAll('[role=option]')].find(e=>e.textContent==='Anthropic（Claude）').click()",
    )
    await wait("return document.getElementById('ai-protocol').textContent==='Anthropic Messages'")
    assert.equal(
      await js("return document.getElementById('ai-endpoint').value"),
      'https://api.anthropic.com/v1',
    )
    window.setContentSize(900, 760)
    await captureSetting('ai-settings-platform-narrow.png')
    await js("document.querySelector('.ai-settings-advanced summary').click()")
    await wait("return document.querySelector('.ai-settings-advanced').open")
    await js("document.getElementById('ai-protocol').scrollIntoView({block:'center'})")
    await captureSetting('ai-settings-protocol-advanced.png')
    window.setContentSize(1280, 900)
    await chooseSetting('ai-source', '合成 responses')
    await chooseSetting('ai-engine', 'Codex')
    await wait("return !!document.querySelector('#ai-cli-path')&&!document.querySelector('#ai-key')")
    for (const dark of [false, true]) {
      await js("document.documentElement.classList.toggle('dark',d)", dark)
      await captureSetting(dark ? 'ai-settings-agent-dark.png' : 'ai-settings-agent-light.png')
    }
    window.setContentSize(900, 760)
    await captureSetting('ai-settings-agent-narrow.png')
    await js("document.getElementById('ai-enabled').click()")
    await wait("return !document.querySelector('#ai-engine')")
    assert.equal((await call<{ enabled: boolean }>('ai', 'settings')).enabled, false)
    await assert.rejects(
      call('ai', 'send', { conversationId: proposed.id, sessionId: targetIds[0], text: '关闭时不得运行', attachments: [] }),
    )
    assert.equal((await call<{ providers: unknown[] }>('ai', 'settings')).providers.length, 3)
    await captureSetting('ai-settings-disabled.png')
    await js("document.getElementById('ai-enabled').click()")
    await wait("return !!document.querySelector('#ai-engine')")
    await chooseSetting('ai-engine', '内置助手')
    await chooseSetting('ai-source', '合成 responses')
    await wait("return !!document.querySelector('#ai-key')")
    await js("document.querySelector('.settings-page-back').click()")
    for (const name of await readdir(root, { recursive: true })) {
      if (!/\.(sqlite|db)(-wal)?$/.test(name)) continue
      const bytes = await readFile(join(root, name))
      assert.ok(!bytes.includes(Buffer.from('synthetic-ai-api-key')))
      assert.ok(!bytes.includes(Buffer.from('合成验收：检查当前连接')))
      assert.ok(!bytes.includes(Buffer.from('合成备用模型')))
    }
    const historyChat = aiConversationSchema.parse(
      await call('ai', 'open', {
        sessionId: targetIds[0],
        backend: { kind: 'custom', providerId: 'responses', model: 'synthetic-ai' },
      }),
    )
    conversations.push(historyChat.id)
    await wait("return !document.querySelector('[aria-label=对话历史]').disabled")
    await js("document.querySelector('[aria-label=对话历史]').click()")
    await wait(
      "return [...document.querySelectorAll('.ai-history-row')].some(row=>row.dataset.conversationId===" +
        JSON.stringify(historyChat.id) +
        ")&&!document.querySelector('.ai-history-delete').disabled",
    )
    assert.equal(
      await js(
        "return !document.querySelector('.ai-inspector .ai-history-delete')&&!document.querySelector('.ai-scope-summary')",
      ),
      true,
    )
    const searchHistory = (query: string) => js(
      "const input=document.querySelector('[aria-label=搜索对话标题]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,d);input.dispatchEvent(new Event('input',{bubbles:true}))", query,
    )
    await wait("return document.activeElement?.getAttribute('aria-label')==='搜索对话标题'")
    await searchHistory('合成验收：无匹配标题')
    await wait("return document.querySelector('.ai-history-empty')?.textContent==='没有匹配的对话'")
    await searchHistory('')
    await wait("return !!document.querySelector('.ai-history-row')")
    for (const dark of [false, true]) {
      await js(
        "document.documentElement.classList.toggle('dark',d);await document.fonts.ready;await new Promise(r=>setTimeout(r,150))",
        dark,
      )
      assert.equal(
        await js(
          "const e=document.querySelector('.ai-history-dialog'),r=e.getBoundingClientRect();return e.scrollWidth<=e.clientWidth+1&&r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1",
        ),
        true,
      )
      const name = dark ? 'ai-history-dark.png' : 'ai-history-light.png'
      await writeFile(
        join(root, name),
        (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
      )
      screenshots.push(name)
    }
    await js(
      "[...document.querySelectorAll('.ai-history-row')].find(row=>row.dataset.conversationId===d).querySelector('button').click()",
      historyChat.id,
    )
    await wait(
      "return !document.querySelector('.ai-history-dialog')&&!!document.querySelector('.ai-composer textarea')",
    )
    await js("document.querySelector('[aria-label=对话历史]').click()")
    await wait(
      "return [...document.querySelectorAll('.ai-history-row')].some(row=>row.dataset.conversationId===" +
        JSON.stringify(historyChat.id) +
        ")&&!document.querySelector('.ai-history-delete').disabled",
    )
    await js(
      "[...document.querySelectorAll('.ai-history-row')].find(row=>row.dataset.conversationId===d).querySelector('.ai-history-delete').click()",
      historyChat.id,
    )
    await wait("return !!document.querySelector('[role=alertdialog]')")
    assert.ok((await call<Array<{ id: string }>>('ai', 'history', { sessionId: targetIds[0] })).some((h) => h.id === historyChat.id))
    await js("document.querySelector('[data-slot=alert-dialog-action]').click()")
    await wait(
      "return ![...document.querySelectorAll('.ai-history-row')].some(row=>row.dataset.conversationId===" +
        JSON.stringify(historyChat.id) +
        ")&&!document.querySelector('[aria-label=对话历史]').disabled",
    )
    assert.ok(!(await call<Array<{ id: string }>>('ai', 'history', { sessionId: targetIds[0] })).some((h) => h.id === historyChat.id))
    const connected = await call<Array<{ id: string; status: string }>>('session', 'list')
    assert.equal(
      connected.filter((s) => targetIds.includes(s.id) && s.status === 'connected').length,
      targetIds.length,
    )
    conversations.splice(conversations.indexOf(historyChat.id), 1)
    await js("document.querySelector('.ai-history-dialog [aria-label=关闭对话历史]').click()")
    await wait(
      "return !document.querySelector('.ai-history-dialog')&&document.querySelector('.ai-inspector').checkVisibility()",
    )
    await wait("return document.activeElement?.getAttribute('aria-label')==='对话历史'")
    assert.equal(
      await js(
        "return ![...document.querySelectorAll('.ai-inspector button')].some(b=>(b.getAttribute('aria-label')||b.textContent).startsWith('删除对话'))",
      ),
      true,
    )
    const saved = aiConversationSchema.parse(await call('ai', 'read', { conversationId: proposed.id, sessionId: targetIds[0] }))
    assert.equal(saved.id, proposed.id)
    let previousModeChat = proposed.id
    for (const [permission, label] of [
      ['observer', '只读观察'],
      ['auto', '自动执行'],
    ] as const) {
      await wait("return !document.querySelector('[aria-label=新建AI对话]').disabled")
      await js("document.querySelector('[aria-label=新建AI对话]').click()")
      await wait(
        "return document.getElementById('ai-permission-picker').dataset.permission==='confirm'&&!document.getElementById('ai-permission-picker').disabled",
      )
      await js(
        "document.getElementById('ai-permission-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
      )
      await wait("return document.querySelectorAll('.ai-permission-menu [role=menuitemradio]').length===3")
      await js(
        "[...document.querySelectorAll('.ai-permission-menu [role=menuitemradio]')].find(e=>e.dataset.permission===d).click()",
        permission,
      )
      await wait(
        "return !document.querySelector('.ai-permission-menu')&&document.getElementById('ai-permission-picker').dataset.permission===" +
          JSON.stringify(permission),
      )
      if (permission === 'auto') {
        await js(
          "document.getElementById('ai-permission-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
        )
        await wait("return document.querySelectorAll('.ai-permission-menu [role=menuitemradio]').length===3")
        await js('await document.fonts.ready;await new Promise(r=>setTimeout(r,150))')
        await writeFile(
          join(root, 'ai-new-chat-auto-mode.png'),
          (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG(),
        )
        screenshots.push('ai-new-chat-auto-mode.png')
        await js(
          "document.querySelector('.ai-permission-menu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))",
        )
        await wait("return !document.querySelector('.ai-permission-menu')")
      }
      const beforeModeCommands: number = commands.length
      await js(
        "const input=document.querySelector('.ai-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,d);input.dispatchEvent(new Event('input',{bubbles:true}))",
        '首次' + label + '模式验证',
      )
      await wait("return !document.querySelector('.ai-composer [aria-label=发送]').disabled")
      await js("document.querySelector('.ai-composer [aria-label=发送]').click()")
      await wait(
        'return window.__aiV2?.id!==' +
          JSON.stringify(previousModeChat) +
          '&&window.__aiV2?.permission===' +
          JSON.stringify(permission) +
          "&&window.__aiV2?.status==='idle'&&window.__aiV2?.messages.at(-1)?.text.includes('检查完成')",
      )
      const modeChat = await read()
      conversations.push(modeChat.id)
      assert.equal(modeChat.permission, permission)
      assert.ok(!modeChat.messages.some((m) => m.tool?.state === 'pending'))
      assert.equal(commands.length - beforeModeCommands, permission === 'auto' ? 2 : 0)
      previousModeChat = modeChat.id
    }
    mode = 'interrupted'
    holdModelResponse = true
    await call('ai', 'send', { conversationId: previousModeChat, sessionId: targetIds[0], text: '验证固定异常提醒', attachments: [] })
    await wait("return window.__aiV2?.status==='thinking'&&!!document.querySelector('[aria-label=停止Agent]')")
    await fillPrompt('模型失败后保留这条补充')
    await js("document.querySelector('[aria-label=排队发送]').click()")
    await wait("return document.querySelector('.ai-queued-text')?.textContent==='模型失败后保留这条补充'")
    await resumeModel()
    await wait("return document.querySelector('.ai-fixed-notice')?.textContent.includes('重试回复')")
    await wait("return document.querySelector('.ai-queue-status')?.textContent.includes('已保留为草稿')")
    assert.equal(await js("return document.querySelector('[aria-label=AI需求]').value"), '模型失败后保留这条补充')
    assert.ok(!(await read()).messages.some((m) => m.role === 'user' && m.text === '模型失败后保留这条补充'))
    await js("document.querySelector('.ai-inspector').style.width='320px'")
    for (const dark of [false, true]) {
      await js("document.documentElement.classList.toggle('dark',d)", dark)
      assert.equal(await js("const el=document.querySelector('.ai-fixed-notice');return el.nextElementSibling?.classList.contains('ai-composer')&&el.scrollWidth<=el.clientWidth+1&&!document.querySelector('[role=dialog]')"), true)
      const name = dark ? 'ai-fixed-notice-dark.png' : 'ai-fixed-notice-light.png'
      await writeFile(join(root, name), (await window.webContents.capturePage(undefined, { stayAwake: true })).toPNG())
      screenshots.push(name)
    }
    mode = 'test-text'
    await js("[...document.querySelectorAll('.ai-fixed-notice button')].find(b=>b.textContent==='重试回复').click()")
    await wait("return window.__aiV2?.status==='idle'&&!document.querySelector('.ai-fixed-notice')")
    assert.equal((await read()).messages.filter(m=>m.role==='user'&&m.text==='验证固定异常提醒').length, 1)
    assert.ok(fingerprint.startsWith('SHA256:'))
    return {
      passed: true,
      toolsetVersion: 2,
      protocols: ['responses', 'chat', 'anthropic'],
      singleTabTarget: true,
      approvalRemainsOnOwningTab: true,
      hostHistoryIsolated: true,
      approvalRequired: true,
      duplicateRejected: true,
      currentTerminalExecution: true,
      pendingTerminalInputBlocked: true,
      finalAnswerRetained: true,
      continuousAssistantTurn: true,
      liveActivityStatus: true,
      persistedTurnElapsedTime: true,
      stopCancelsLongTasks: true,
      incompleteStreamRejected: true,
      fixedNoticeAndReplyRetry: true,
      encryptedStorage: true,
      settingsSelectedConfiguration: true,
      composerAgentSelection: true,
      reconnectWhileInspectorHidden: true,
      sameIdReconnectScopeRefresh: true,
      scopeReadOnly: true,
      scopeHidden: true,
      conversationHistoryDialog: true,
      deleteOnlyInHistory: true,
      commandPaletteOpensAi: true,
      historyTitleSearch: true,
      historyDeleteConfirmation: true,
      returnToLatestMessage: true,
      executionModeExplained: true,
      initialPermissionBeforeSend: true,
      initialObserverReadOnly: true,
      initialAutoNoApproval: true,
      executionModeInsideComposer: true,
      compactIconOnlyControls: true,
      compactSingleToolbarRow: true,
      compactKeyboardTooltips: true,
      permissionPopupLayout: true,
      composerCliAvailabilityFiltered: true,
      composerCandidateModelSelection: true,
      approvalReplacesComposerAndStopPreservesDraft: true,
      terminalSelectionQuote: true,
      owningTabApprovalIndicator: true,
      queuedFollowUpSendsOnce: true,
      queuedMessageSeparateFromComposerAndApproval: true,
      failedTurnPreservesQueueDraft: true,
      nonzeroExitVisible: true,
      composerContextMenu: true,
      composer320And560Themes: true,
      settingsDefaultOnlyNewConversations: true,
      settingsProviderPresets: true,
      settingsProtocolCollapsed: true,
      settingsDiscoveryWithoutModel: true,
      settingsRequiredFieldFeedback: true,
      settingsConnectionTestAutomaticTools: true,
      settingsConnectionTextUnverified: true,
      settingsContextPresetsAndCustom: true,
      settingsCachedModelSwitch: true,
      settingsCandidatePool: true,
      settingsEditableContextInput: true,
      settingsEnableSwitch: true,
      settingsResponsiveLayout: true,
      remoteFileConflictAndEdit: Boolean(sftpServer),
      sftp: sftpServer ? 'installed-openssh-subsystem' : 'unavailable',
      model: 'loopback-synthetic',
      ssh: 'loopback-synthetic',
      screenshots,
    }
  } finally {
    mode = 'normal'
    releaseModelResponse?.()
    for (const conversationId of conversations) await call('ai', 'remove', { conversationId, sessionId: targetIds[0] })
    for (const s of await runtime.call<Array<{ id: string; profile_id: string }>>('session.list'))
      if (profiles.includes(s.profile_id)) await call('session', 'close', { id: s.id })
    for (const id of profiles) await call('profile', 'delete', { id })
    for (const providerId of ['responses', 'chat', 'anthropic'])
      await call('ai', 'removeProvider', { providerId })
    await call('ai', 'setDefault', { kind: 'official', model: '' })
    for (const client of clients) client.end()
    await Promise.all([
      new Promise<void>((resolve) => ssh.close(() => resolve())),
      new Promise<void>((resolve) => http.close(() => resolve())),
    ])
    window.setContentSize(size[0], size[1])
    const loaded = once(window.webContents, 'did-finish-load')
    window.webContents.reload()
    await loaded
    await wait("return !!document.querySelector('.desktop-shell')")
    window.webContents.backgroundThrottling = throttling
  }
}

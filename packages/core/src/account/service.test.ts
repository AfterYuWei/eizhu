import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { DesktopError, offlineWorkspace } from '@eizhu/contracts'
import type { AccountStatus, WorkspaceIdentity } from '@eizhu/contracts'
import type { AccountSession } from './repository.ts'
import type { AccountStorage } from './storage.ts'
import type { Transport } from '../archive/network.ts'
import { masterCrypto } from './crypto.ts'
import type { WorkerClient } from '../workers/client.ts'
import { AccountService } from './service.ts'
import { accountWorkspace } from './workspace.ts'

const compute: Pick<WorkerClient, 'call'> = {
  call: async <T>(operation: string, input: unknown) => (await masterCrypto(operation, input)) as T,
}
const user = {
  id: 42,
  email: 'synthetic@example.invalid',
  storageUsed: 0,
  storageQuota: 1024,
  emailVerified: false,
  verificationRequired: true,
}
const response = (status: number, body?: unknown) => ({
  status,
  headers: {},
  body: new TextEncoder().encode(body === undefined ? '' : JSON.stringify(body)),
})
const session = (): AccountSession => ({
  user,
  syncEnabled: false,
  tokens: { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: 1 },
  cachedSyncKey: { key: '09'.repeat(32), revision: 1 },
})
const code = (expected: string) => (cause: unknown) =>
  cause instanceof DesktopError && cause.error.code === expected
function storage(identity: WorkspaceIdentity, initial?: AccountSession) {
  const rows = new Map<string, AccountSession>()
  if (initial) rows.set(identity.id, structuredClone(initial))
  const api: AccountStorage = {
    status: async (): Promise<AccountStatus> =>
      identity.id === 'offline'
        ? { loggedIn: false, sessionState: 'anonymous', syncEnabled: false }
        : {
            loggedIn: true,
            sessionState: rows.get(identity.id)?.tokens ? 'authenticated' : 'reauth_required',
            syncEnabled: false,
            user: rows.get(identity.id)!.user,
          },
    session: async (workspace) => {
      if (workspace.id === 'offline') return null
      if (!rows.has(workspace.id))
        throw new DesktopError({ code: 'ACCOUNT_NOT_FOUND', message: 'missing synthetic account' })
      return structuredClone(rows.get(workspace.id)!)
    },
    acceptLogin: async (workspace, user, tokens) => {
      const current = rows.get(workspace.id),
        next = { ...current, user, tokens, syncEnabled: current?.syncEnabled ?? false }
      rows.set(workspace.id, structuredClone(next))
      return structuredClone(next)
    },
    save: async (workspace, value) => {
      rows.set(workspace.id, structuredClone(value))
    },
    update: async (workspace, expected, patch) => {
      const current = rows.get(workspace.id)!
      if (!current.tokens || current.tokens.refreshToken !== expected)
        throw new DesktopError({ code: 'ACCOUNT_SESSION_CHANGED', message: 'changed' })
      const next = { ...current, ...patch }
      rows.set(workspace.id, structuredClone(next))
      return structuredClone(next)
    },
  }
  return { rows, api }
}

test('initialization blocks registration and lost authentication responses never replay writes', async () => {
  const store = storage(offlineWorkspace)
  let initialized = false,
    writes = 0
  const transport: Transport = async (request) => {
    if (request.url.endsWith('/setup'))
      return response(200, { required: !initialized, passwordMinLength: 16 })
    writes++
    throw new Error('synthetic lost response')
  }
  const service = new AccountService(store.api, transport, offlineWorkspace, () => {}, compute)
  try {
    await assert.rejects(
      service.authenticate('account.register', {
        email: user.email,
        password: 'Password123!',
        ticket: 't'.repeat(64),
      }),
      code('ACCOUNT_SETUP_REQUIRED'),
    )
    assert.equal(writes, 0)
    initialized = true
    await assert.rejects(
      service.authenticate('account.register', {
        email: user.email,
        password: 'Password123!',
        ticket: 't'.repeat(64),
      }),
      code('ACCOUNT_UNAVAILABLE'),
    )
    assert.equal(writes, 1)
    assert.equal(store.rows.size, 0)
  } finally {
    await service.close()
  }
})

test('a rejected public registration explains server access limits without invalidating an existing session', async () => {
  const identity = accountWorkspace(42),
    initial = session(),
    store = storage(identity, initial),
    paths: string[] = []
  const service = new AccountService(
    store.api,
    async (request) => {
      const path = new URL(request.url).pathname
      paths.push(path)
      return path.endsWith('/setup')
        ? response(200, { required: false, passwordMinLength: 16 })
        : response(401, { code: 'UNAUTHENTICATED', message: 'SYNTHETIC-RAW-SECRET' })
    },
    identity,
    () => {},
    compute,
  )
  try {
    await assert.rejects(
      service.authenticate('account.register', {
        email: user.email,
        password: 'Synthetic-password1!',
        ticket: 't'.repeat(64),
      }),
      (cause: unknown) =>
        cause instanceof DesktopError &&
        cause.error.code === 'ACCOUNT_ACCESS_DENIED' &&
        cause.error.message.includes('注册权限') &&
        !cause.error.message.includes('SYNTHETIC-RAW-SECRET'),
    )
    assert.deepEqual(store.rows.get(identity.id), initial)
    assert.deepEqual(paths, ['/api/auth/setup', '/api/auth/master/register'])
    await assert.rejects(
      service.authenticate('account.login', { email: user.email, password: 'synthetic-password' }),
      code('ACCOUNT_NOT_LOGGED_IN'),
    )
    assert.deepEqual(store.rows.get(identity.id), initial)
  } finally {
    await service.close()
  }
})

test('concurrent expiry refreshes once, persists rotation and exposes only public account status', async () => {
  const identity = accountWorkspace(42),
    store = storage(identity, { ...session(), user: { ...user, username: '保留用户名', avatar: '' } })
  let refreshed = 0
  const service = new AccountService(
    store.api,
    async (request) => {
      if (request.url.endsWith('/refresh')) {
        refreshed++
        await new Promise((resolve) => setTimeout(resolve, 5))
        return response(200, {
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          expiresIn: 1800,
          user,
        })
      }
      assert.equal(request.headers.authorization, 'Bearer new-access')
      assert.equal(store.rows.get(identity.id)?.user.username, '保留用户名')
      return response(200, { ...user, username: '保留用户名', avatar: '', role: 'USER' })
    },
    identity,
    () => {},
  )
  try {
    await Promise.all([service.execute('account.me', undefined), service.execute('account.me', undefined)])
    assert.equal(refreshed, 1)
    assert.equal(store.rows.get(identity.id)?.tokens?.refreshToken, 'new-refresh')
    assert.ok(store.rows.get(identity.id)?.cachedSyncKey)
    assert.equal(
      JSON.stringify(await service.execute('account.status', undefined)).includes('new-refresh'),
      false,
    )
  } finally {
    await service.close()
  }
})

test('background renewal refreshes short-lived tokens before expiry without repeatedly rotating them on use', async (context) => {
  const now = Date.now()
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const identity = accountWorkspace(42),
    initial = session()
  initial.tokens!.expiresAt = now + 20_000
  const store = storage(identity, initial)
  let requests = 0
  const service = new AccountService(
    store.api,
    async (request) => {
      assert.ok(request.url.endsWith('/refresh'))
      requests++
      return response(200, {
        accessToken: `access-${requests}`,
        refreshToken: `refresh-${requests}`,
        expiresIn: 20,
        user,
      })
    },
    identity,
    () => {},
  )
  try {
    service.start()
    await setImmediate()
    assert.equal((await service.syncToken()).token, 'old-access')
    context.mock.timers.tick(15_999)
    await setImmediate()
    assert.equal(requests, 0)
    context.mock.timers.tick(1)
    await setImmediate()
    assert.equal((await service.syncToken()).token, 'access-1')
    assert.equal(store.rows.get(identity.id)?.tokens?.refreshToken, 'refresh-1')
    context.mock.timers.tick(16_000)
    await setImmediate()
    assert.equal((await service.syncToken()).token, 'access-2')
    assert.equal(requests, 2)
  } finally {
    await service.close()
  }
})

test('offline refresh keeps the session, bounds retries and resumes automatically after reconnecting', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const identity = accountWorkspace(42),
    initial = session(),
    store = storage(identity, initial),
    statuses: AccountStatus[] = []
  let requests = 0,
    offline = true
  const service = new AccountService(
    store.api,
    async () => {
      requests++
      if (offline) throw new Error('synthetic offline refresh')
      return response(200, {
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresIn: 1800,
        user,
      })
    },
    identity,
    (status) => statuses.push(status),
  )
  try {
    service.start()
    await setImmediate()
    context.mock.timers.tick(1000)
    await setImmediate()
    assert.deepEqual(store.rows.get(identity.id), initial)
    assert.equal((await store.api.status()).sessionState, 'authenticated')
    await Promise.all([
      assert.rejects(service.execute('account.me', undefined), code('ACCOUNT_UNAVAILABLE')),
      assert.rejects(service.execute('account.me', undefined), code('ACCOUNT_UNAVAILABLE')),
    ])
    assert.equal(requests, 1)
    context.mock.timers.tick(4999)
    await setImmediate()
    assert.equal(requests, 1)
    offline = false
    context.mock.timers.tick(1)
    await setImmediate()
    assert.equal(requests, 2)
    assert.equal(store.rows.get(identity.id)?.tokens?.refreshToken, 'new-refresh')
    assert.deepEqual(store.rows.get(identity.id)?.cachedSyncKey, initial.cachedSyncKey)
    assert.equal(statuses.at(-1)?.sessionState, 'authenticated')
  } finally {
    await service.close()
  }
})

test('refresh rate limits, server errors and generic 401s preserve credentials and respect the retry delay', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  for (const status of [429, 503, 401]) {
    const identity = accountWorkspace(42),
      initial = session(),
      store = storage(identity, initial)
    let requests = 0
    const service = new AccountService(
      store.api,
      async () => {
        requests++
        return { ...response(status), headers: { 'retry-after': '120' } }
      },
      identity,
      () => {},
    )
    try {
      await assert.rejects(
        service.execute('account.me', undefined),
        code(status === 429 ? 'RATE_LIMITED' : 'ACCOUNT_UNAVAILABLE'),
      )
      assert.deepEqual(store.rows.get(identity.id), initial)
      context.mock.timers.tick((status === 429 ? 120000 : 5000) - 1)
      await setImmediate()
      assert.equal(requests, 1)
      context.mock.timers.tick(1)
      await setImmediate()
      assert.equal(requests, 2)
      assert.deepEqual(store.rows.get(identity.id), initial)
    } finally {
      await service.close()
    }
  }
})

test('a resource rejecting a renewed access token cannot clear the refresh token', async () => {
  const identity = accountWorkspace(42),
    initial = session()
  initial.tokens!.expiresAt = Date.now() + 3600000
  const store = storage(identity, initial)
  let rejected = 0,
    refreshed = 0
  const service = new AccountService(
    store.api,
    async (request) => {
      if (request.url.endsWith('/refresh')) {
        refreshed++
        return response(200, {
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          expiresIn: 1800,
          user,
        })
      }
      assert.equal(request.headers.authorization, rejected === 0 ? 'Bearer old-access' : 'Bearer new-access')
      if (rejected++ < 2) return response(401, { code: 'UNAUTHENTICATED' })
      return response(200, user)
    },
    identity,
    () => {},
  )
  try {
    await assert.rejects(
      service.execute('account.me', undefined),
      (error: unknown) =>
        error instanceof DesktopError && error.error.code === 'ACCOUNT_UNAVAILABLE' && error.retryable,
    )
    assert.equal((await store.api.status()).sessionState, 'authenticated')
    assert.equal(store.rows.get(identity.id)?.tokens?.refreshToken, 'new-refresh')
    await service.execute('account.me', undefined)
    assert.equal(refreshed, 1)
  } finally {
    await service.close()
  }
})

test('a lost refresh response keeps credentials until the server explicitly rejects the old token', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const identity = accountWorkspace(42),
    initial = session(),
    store = storage(identity, initial),
    statuses: AccountStatus[] = []
  let requests = 0
  const service = new AccountService(
    store.api,
    async () => {
      if (++requests === 1) throw new Error('synthetic lost refresh response after rotation')
      return response(401, { code: 'INVALID_REFRESH_TOKEN' })
    },
    identity,
    (status) => statuses.push(status),
  )
  try {
    await assert.rejects(service.execute('account.me', undefined), code('ACCOUNT_UNAVAILABLE'))
    assert.deepEqual(store.rows.get(identity.id), initial)
    assert.equal((await store.api.status()).sessionState, 'authenticated')
    context.mock.timers.tick(5000)
    await setImmediate()
    assert.equal(requests, 2)
    assert.equal(store.rows.get(identity.id)?.tokens, null)
    assert.ok(store.rows.get(identity.id)?.cachedSyncKey)
    assert.equal(statuses.at(-1)?.sessionState, 'reauth_required')
  } finally {
    await service.close()
  }
})

test('a delayed unauthorized response reuses a completed refresh instead of rotating again', async () => {
  const identity = accountWorkspace(42),
    initial = session()
  initial.tokens!.expiresAt = Date.now() + 3600000
  const store = storage(identity, initial)
  const replies: Array<() => void> = []
  let arrived!: () => void,
    refreshed = 0
  const allArrived = new Promise<void>((resolve) => {
    arrived = resolve
  })
  const service = new AccountService(
    store.api,
    async (request) => {
      if (request.url.endsWith('/refresh')) {
        refreshed++
        return response(200, {
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          expiresIn: 1800,
          user,
        })
      }
      if (request.headers.authorization === 'Bearer old-access')
        return new Promise((resolve) => {
          replies.push(() => resolve(response(401, { code: 'UNAUTHENTICATED' })))
          if (replies.length === 2) arrived()
        })
      return response(200, user)
    },
    identity,
    () => {},
    compute,
  )
  try {
    const first = service.execute('account.me', undefined),
      second = service.execute('account.me', undefined)
    await allArrived
    replies[0]()
    await first
    replies[1]()
    await second
    assert.equal(refreshed, 1)
  } finally {
    await service.close()
  }
})

test('logout never refreshes expired credentials and leaves key deletion to the atomic space commit', async () => {
  const identity = accountWorkspace(42),
    store = storage(identity, session())
  const paths: string[] = []
  const service = new AccountService(
    store.api,
    async (request) => {
      paths.push(request.url)
      throw new Error('synthetic lost logout')
    },
    identity,
    () => {},
    compute,
  )
  try {
    await service.prepareLogout()
    assert.equal(paths.length, 1)
    assert.ok(paths[0].endsWith('/logout'))
    assert.equal(store.rows.get(identity.id)?.tokens, null)
    assert.ok(store.rows.get(identity.id)?.cachedSyncKey)
  } finally {
    await service.close()
  }
})

test('closing cancels and waits for in-flight refresh without emitting a late account event', async () => {
  const identity = accountWorkspace(42),
    initial = session(),
    store = storage(identity, initial),
    statuses: AccountStatus[] = []
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const service = new AccountService(
    store.api,
    async (_request, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('synthetic aborted')), { once: true })
        started()
      }),
    identity,
    (status) => statuses.push(status),
  )
  const rejected = assert.rejects(service.execute('account.me', undefined), code('CANCELLED'))
  await ready
  await service.close()
  await rejected
  assert.equal(statuses.length, 0)
  assert.deepEqual(store.rows.get(identity.id), initial)
  await assert.rejects(service.execute('account.me', undefined), code('RUNTIME_CLOSED'))
})

test('a late refresh cannot overwrite or invalidate a more recent successful login', async () => {
  const identity = accountWorkspace(42),
    store = storage(identity, session())
  const service = new AccountService(
    store.api,
    async () => {
      await store.api.save(identity, {
        ...session(),
        tokens: {
          accessToken: 'later-login-access',
          refreshToken: 'later-login-refresh',
          expiresAt: Date.now() + 3600000,
        },
      })
      return response(200, {
        accessToken: 'stale-access',
        refreshToken: 'stale-refresh',
        expiresIn: 1800,
        user,
      })
    },
    identity,
    () => {},
  )
  try {
    await assert.rejects(service.execute('account.me', undefined), code('ACCOUNT_SESSION_CHANGED'))
    assert.equal(store.rows.get(identity.id)?.tokens?.refreshToken, 'later-login-refresh')
  } finally {
    await service.close()
  }
})

test('wrong identity and raw server errors never replace the local account or expose response bodies', async () => {
  const identity = accountWorkspace(42),
    current = session(),
    store = storage(identity, { ...current, tokens: { ...current.tokens!, expiresAt: Date.now() + 3600000 } })
  let mode = 'wrong-user'
  const service = new AccountService(
    store.api,
    async () =>
      mode === 'wrong-user'
        ? response(200, { ...user, id: 43, role: 'USER' })
        : response(401, { code: 'INVALID_CREDENTIALS', message: 'SYNTHETIC-SECRET' }),
    identity,
    () => {},
  )
  try {
    await assert.rejects(service.execute('account.me', undefined), code('ACCOUNT_PROTOCOL'))
    assert.equal(store.rows.get(identity.id)?.user.id, 42)
    mode = 'bad-password'
    await assert.rejects(
      service.authenticate('account.login', { email: user.email, password: 'wrong' }),
      (cause: unknown) => !String(cause).includes('SYNTHETIC-SECRET'),
    )
  } finally {
    await service.close()
  }
})

test('profile updates persist only the authenticated identity and do not replay a lost write', async () => {
  const identity = accountWorkspace(42),
    initial = session()
  initial.tokens!.expiresAt = Date.now() + 3600000
  const store = storage(identity, initial)
  let writes = 0,
    mode = 'ok'
  const service = new AccountService(
    store.api,
    async (request) => {
      assert.ok(request.url.endsWith('/profile'))
      assert.equal(request.headers.authorization, 'Bearer old-access')
      writes++
      if (mode === 'lost') throw new Error('synthetic lost profile response')
      return response(200, {
        ...user,
        id: mode === 'wrong-user' ? 43 : 42,
        username: '新用户名',
        avatar: '',
        role: 'USER',
      })
    },
    identity,
    () => {},
  )
  try {
    const updated = await service.execute('account.updateProfile', { username: '新用户名', avatar: '' })
    assert.deepEqual(updated, { ...user, username: '新用户名', avatar: '' })
    assert.equal(store.rows.get(identity.id)?.user.username, '新用户名')
    mode = 'wrong-user'
    await assert.rejects(
      service.execute('account.updateProfile', { username: 'other', avatar: '' }),
      code('ACCOUNT_PROTOCOL'),
    )
    assert.equal(store.rows.get(identity.id)?.user.id, 42)
    mode = 'lost'
    await assert.rejects(
      service.execute('account.updateProfile', { username: 'pending', avatar: '' }),
      code('ACCOUNT_UNAVAILABLE'),
    )
    assert.equal(writes, 3)
    assert.equal(store.rows.get(identity.id)?.user.username, '新用户名')
  } finally {
    await service.close()
  }
})

test('authentication reads display metadata separately from the compatible token response', async () => {
  const store = storage(offlineWorkspace)
  const paths: string[] = []
  const service = new AccountService(
    store.api,
    async (request) => {
      const path = new URL(request.url).pathname
      paths.push(path)
      if (path.endsWith('/setup')) return response(200, { required: false, passwordMinLength: 8 })
      if (path.endsWith('/master/register')) {
        const body = JSON.parse(new TextDecoder().decode(request.body))
        return response(200, {
          tokens: {
            accessToken: 'registered-access',
            refreshToken: 'registered-refresh',
            expiresIn: 1800,
            user,
          },
          keys: { ...body.keys, revision: 1 },
        })
      }
      assert.ok(path.endsWith('/me'))
      assert.equal(request.headers.authorization, 'Bearer registered-access')
      return response(200, { ...user, username: '展示用户名', avatar: '', role: 'USER' })
    },
    offlineWorkspace,
    () => {},
    compute,
  )
  try {
    const result = await service.authenticate('account.register', {
      email: user.email,
      password: 'Abcdef1!',
      ticket: 't'.repeat(64),
    })
    assert.equal(result.account.user?.username, '展示用户名')
    assert.equal(store.rows.get(result.workspace.id)?.user.username, '展示用户名')
    assert.deepEqual(paths, ['/api/auth/setup', '/api/auth/master/register', '/api/auth/me'])
    assert.equal(JSON.stringify(result.account).includes('registered-access'), false)
  } finally {
    await service.close()
  }
})

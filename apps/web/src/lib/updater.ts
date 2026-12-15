import { create } from 'zustand'
import { workspaceGeneration } from './workspaceScope'
import { bridge, desktopBootstrap } from './bridge'
import type { UpdateCandidate, UpdateProgress, UpdateChannel } from '@eizhu/contracts'
export type { UpdateChannel }
export const isLocalBuild = import.meta.env.VITE_EIZHU_CHANNEL === 'dev'
export const buildChannel: UpdateChannel =
  isLocalBuild || import.meta.env.VITE_EIZHU_CHANNEL === 'test' ||
  (!import.meta.env.VITE_EIZHU_CHANNEL && import.meta.env.DEV)
    ? 'test'
    : 'stable'
export function releasePage(channel: UpdateChannel): string {
  return `https://github.com/AfterYuWei/eizhu/releases${channel === 'stable' ? '/latest' : ''}`
}
export function isTestBuild(): boolean {
  return buildChannel === 'test'
}
export async function appVersion(): Promise<string> {
  return desktopBootstrap()?.version ?? import.meta.env.VITE_EIZHU_VERSION ?? ''
}
export interface UpdateCheckResult {
  available: boolean
  version: string
  newVersion: string
  notes: string
}
export type UpdateDownloadProgress = Omit<UpdateProgress, 'token'>
export function formatUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** unit
  return `${value.toFixed(unit === 0 || value >= 100 ? 0 : 1)} ${units[unit]}`
}

interface UpdateState {
  candidate: UpdateCandidate | null
  generation?: number
  phase: 'available' | 'downloading' | 'ready' | 'installing'
  progress?: UpdateDownloadProgress
}
const useUpdate = create<UpdateState>(() => ({ candidate: null, phase: 'available' }))
export function useAvailableUpdate(channel: UpdateChannel) {
  return useUpdate((state) =>
    state.generation === workspaceGeneration() && state.candidate?.channel === channel ? state : null)
}

let pending: { channel: UpdateChannel; generation?: number; request: Promise<UpdateCheckResult> } | undefined
let timer: ReturnType<typeof setTimeout> | undefined

export function checkForUpdates(channel: UpdateChannel = buildChannel): Promise<UpdateCheckResult> {
  clearTimeout(timer)
  const { phase } = useUpdate.getState()
  if (phase === 'downloading' || phase === 'installing') return Promise.reject(new Error('请等待更新操作完成'))
  const generation = workspaceGeneration()
  if (pending?.channel === channel && pending.generation === generation) return pending.request
  useUpdate.setState({ candidate: null, phase: 'available', progress: undefined })
  // The native updater owns a single feed. Wait for an earlier channel's check to settle.
  const request: Promise<UpdateCheckResult> = Promise.allSettled([pending?.request]).then(async () => {
    const { candidate } = await bridge().update.check({ channel })
    const version = await appVersion()
    if (pending?.request === request && generation === workspaceGeneration())
      useUpdate.setState({ candidate, generation })
    return { available: Boolean(candidate), version, newVersion: candidate?.version ?? '', notes: candidate?.notes ?? '' }
  }).finally(() => {
    if (pending?.request === request) pending = undefined
  })
  pending = { channel, generation, request }
  return request
}
export async function runUpdate(
  channel: UpdateChannel,
  action: 'download' | 'install',
  onProgress?: (progress: UpdateDownloadProgress) => void,
): Promise<void> {
  const { candidate, generation, phase } = useUpdate.getState()
  if (generation !== workspaceGeneration() || !candidate || candidate.channel !== channel)
    throw new Error('更新候选已失效，请重新检查')
  if (phase === 'downloading' || phase === 'installing') throw new Error('请等待更新操作完成')
  clearTimeout(timer)
  const api = bridge()
  const { token } = candidate
  const stop = api.events.on('eizhu-update-progress', (progress) => {
    if (progress.token !== token || generation !== workspaceGeneration()) return
    useUpdate.setState({ progress })
    onProgress?.(progress)
  })
  try {
    if (phase !== 'ready') {
      useUpdate.setState({ phase: 'downloading' })
      await api.update.download({ token })
      useUpdate.setState({ phase: 'ready', progress: undefined })
    }
    if (action === 'install') {
      useUpdate.setState({ phase: 'installing' })
      await api.update.install({ token })
    }
  } catch (error) {
    if (useUpdate.getState().phase === 'installing') useUpdate.setState({ phase: 'ready' })
    else useUpdate.setState({ candidate: null, phase: 'available', progress: undefined })
    throw error
  } finally {
    stop()
  }
}

export function downloadAndInstallUpdate(channel: UpdateChannel = buildChannel, onProgress?: (progress: UpdateDownloadProgress) => void) {
  return runUpdate(channel, 'install', onProgress)
}
export function scheduleSilentUpdateCheck(channel: UpdateChannel) {
  clearTimeout(timer)
  timer = setTimeout(() => {
    void checkForUpdates(channel).catch(() => console.warn('自动检查更新失败，可在「关于」中手动重试'))
  }, 3000)
  return () => clearTimeout(timer)
}

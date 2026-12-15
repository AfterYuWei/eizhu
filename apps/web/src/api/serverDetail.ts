import { bridge } from '@/lib/bridge'
import { sftpApi } from './sftp'
import type { SftpEntry, SftpListResponse } from '@/types/sftp'
import type { ServerSessionResponse } from '@eizhu/contracts/models/api'

// --- Types ---

export type { ServerSessionResponse } from '@eizhu/contracts/models/api'

export type { ServerInfo } from '@eizhu/contracts/models/api'



export type { ServerMetricsSummary, ServerMetricKind, ServerMetricDetail } from '@eizhu/contracts'
import type { ServerMetricKind } from '@eizhu/contracts'

// Re-export unified types from sftp (backend returns SftpEntry format)
export type { SftpEntry, SftpListResponse }

// --- API ---

export const serverDetailApi = {
  createSession: (profileId: string, terminalId: string): Promise<ServerSessionResponse> =>
    bridge().serverDetail.create({ profileId, terminalId }),

  closeSession: (sessionId: string) => bridge().serverDetail.close({ sessionId }),

  getInfo: (sessionId: string) => bridge().serverDetail.getInfo({ sessionId }),

  listFiles: (sessionId: string, path: string, showHidden = false) =>
    bridge().serverDetail.listFiles({ sessionId, path, showHidden }),

  mkdir: (sessionId: string, path: string) => sftpApi.mkdir(sessionId, path),

  rename: (sessionId: string, oldPath: string, newPath: string) =>
    sftpApi.rename(sessionId, oldPath, newPath),

  delete: (sessionId: string, paths: string[]) => sftpApi.delete(sessionId, paths),

  getSummary: (sessionId: string) => bridge().serverDetail.getSummary({ sessionId }),

  getMetricDetail: (sessionId: string, kind: ServerMetricKind) => bridge().serverDetail.getMetricDetail({ sessionId, kind }),
}

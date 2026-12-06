import { create } from 'zustand'
import { syncApi } from '@/api/sync'
import { workspaceGeneration } from '@/lib/workspaceScope'
import type { SyncStatus, SyncConflict } from '@/types/sync'
interface SyncStore {
  status: SyncStatus | null
  conflicts: SyncConflict[]
  focusItem: { type: string; id: string } | null
  focusConflict: (type: string, id: string) => void
  refresh: () => Promise<void>
}
let refreshVersion = 0
export const useSyncStore = create<SyncStore>((set) => ({
  status: null,
  conflicts: [],
  focusItem: null,
  focusConflict: (type, id) => set({ focusItem: { type, id } }),
  refresh: async () => {
    const version = ++refreshVersion
    const generation = workspaceGeneration()
    try {
      const [status, conflicts] = await Promise.all([syncApi.status(), syncApi.conflicts()])
      if (version === refreshVersion && generation === workspaceGeneration()) set({ status, conflicts })
    } catch {
      /* A workspace transition invalidates older results. */
    }
  },
}))

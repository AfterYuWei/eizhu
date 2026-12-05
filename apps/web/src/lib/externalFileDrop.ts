import type { DragEvent } from 'react'
import { toast } from 'sonner'
import { normalizeCommandError } from '@eizhu/contracts'
import { bridge } from '@/lib/bridge'
import { localFilePath } from '@/lib/localFilePath'
import { getPlatformCapabilities } from '@/lib/platform'

/** Electron needs an accepted dragover before it can deliver the native files on drop. */
export function externalFileDropHandlers<T>(
  targetAt: (element: Element) => T | null,
  setHover: (target: T | null, count: number) => void,
  upload: (paths: string[], target: T) => Promise<unknown>,
) {
  const carriesFiles = (event: DragEvent<HTMLElement>) => getPlatformCapabilities().nativeFilePaths
    && (event.dataTransfer.types.includes('Files') || event.dataTransfer.files.length > 0)
  const targetFor = (event: DragEvent<HTMLElement>) => event.target instanceof Element ? targetAt(event.target) : null

  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!carriesFiles(event)) return
      event.preventDefault()
      const target = targetFor(event)
      event.dataTransfer.dropEffect = target === null ? 'none' : 'copy'
      const count = Array.from(event.dataTransfer.items).filter((item) => item.kind === 'file').length
        || event.dataTransfer.files.length
      setHover(target, count)
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
      setHover(null, 0)
    },
    async onDrop(event: DragEvent<HTMLElement>) {
      if (!carriesFiles(event)) return
      event.preventDefault()
      event.stopPropagation()
      setHover(null, 0)
      const target = targetFor(event)
      if (target === null) return
      try {
        const paths = Array.from(event.dataTransfer.files, (file) => localFilePath(bridge().files.pathForFile(file)))
        if (!paths.length || paths.some((path) => !path)) {
          toast.error('无法读取拖入项的本机路径，请从系统文件管理器拖入')
          return
        }
        await upload(paths, target)
      } catch (cause) {
        toast.error(normalizeCommandError(cause).message)
      }
    },
  }
}

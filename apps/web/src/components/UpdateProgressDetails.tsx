import { Progress } from '@/components/ui/progress'
import { formatUpdateBytes, type UpdateDownloadProgress } from '@/lib/updater'

export function UpdateProgressDetails({ progress }: { progress: UpdateDownloadProgress }) {
  const percent = progress.percent ?? 0
  const size = progress.totalBytes
    ? `${formatUpdateBytes(progress.downloadedBytes)} / ${formatUpdateBytes(progress.totalBytes)}`
    : formatUpdateBytes(progress.downloadedBytes)
  const speed = progress.bytesPerSecond > 0
    ? `${formatUpdateBytes(progress.bytesPerSecond)}/s`
    : '正在计算速度…'
  const downloaded = progress.percent === null
    ? size
    : `${Math.round(progress.percent)}% · ${size}`

  return (
    <div className="mt-2 w-[280px] space-y-2.5">
      <Progress value={progress.percent} />
      <div className="flex items-center justify-between gap-4 text-xs tabular-nums text-fg-2">
        <span>{progress.phase === 'installing' ? '下载完成' : downloaded}</span>
        <span className="shrink-0 font-medium text-fg-1">
          {progress.phase === 'installing' ? '正在准备安装…' : speed}
        </span>
      </div>
      <span className="sr-only">下载进度 {Math.round(percent)}%</span>
    </div>
  )
}

import { useEffect } from 'react'
import { ArrowDown } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getPlatformCapabilities } from '@/lib/platform'
import { formatUpdateBytes, isLocalBuild, runUpdate, scheduleSilentUpdateCheck, useAvailableUpdate, type UpdateChannel } from '@/lib/updater'

export function SidebarUpdate({ channel, generation }: { channel: UpdateChannel; generation?: number }) {
  const supported = !isLocalBuild && getPlatformCapabilities().appUpdates
  const update = useAvailableUpdate(channel)
  useEffect(() => {
    if (supported) return scheduleSilentUpdateCheck(channel)
  }, [supported, channel, generation])

  if (!supported || !update?.candidate) return null
  const { phase, progress, candidate } = update
  const downloading = phase === 'downloading'
  const busy = downloading || phase === 'installing'
  const percent = progress?.percent
  const amount = percent != null ? `${Math.floor(percent)}%` : formatUpdateBytes(progress?.downloadedBytes ?? 0)
  const speed = progress ? `${formatUpdateBytes(progress.bytesPerSecond)}/s` : '正在计算速度…'
  const label = phase === 'ready' ? '重启更新' : phase === 'installing' ? '正在重启' : '更新'
  const detail = downloading ? `正在下载 ${amount} · ${speed}` : `${label}至 ${candidate.version}`
  const handleClick = async () => {
    if (busy) return
    try {
      await runUpdate(channel, phase === 'ready' ? 'install' : 'download')
    } catch (error) {
      toast.error('更新未完成', { description: error instanceof Error ? error.message : String(error) })
    }
  }

  return <Tooltip>
    <TooltipTrigger asChild>
      <Button size="xs" className="shell-update" aria-label={detail} aria-disabled={busy} onClick={handleClick}>
        {downloading ? (
          <span className="shell-update-progress" role="progressbar" aria-label="更新下载进度" aria-valuenow={percent ?? undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true" className={percent == null ? 'animate-spin' : undefined}>
              <circle cx="12" cy="12" r="10" opacity=".2" />
              <circle cx="12" cy="12" r="10" pathLength="100" strokeDasharray={`${percent ?? 25} 100`} transform="rotate(-90 12 12)" />
            </svg>
            <ArrowDown className="size-3" />
          </span>
        ) : (
          <>
            {phase === 'available' && <span className="shell-update-wave" aria-hidden="true"><ArrowDown className="size-3" /></span>}
            {label}
          </>
        )}
      </Button>
    </TooltipTrigger>
    <TooltipContent side="bottom" sideOffset={6}>{detail}</TooltipContent>
  </Tooltip>
}

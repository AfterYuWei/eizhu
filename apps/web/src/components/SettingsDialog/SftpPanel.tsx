import { useEffect, useState } from 'react'
import { sftpApi } from '@/api/sftp'
import { Button } from '@/components/ui/button'
import { InlineError } from '@/components/ui/inline-error'
import { Loading } from '@/components/ui/loading'
import { normalizeCommandError } from '@eizhu/contracts'

export function SftpPanel() {
  const [location, setLocation] = useState<Awaited<ReturnType<typeof sftpApi.getDownloadDirectory>> | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void sftpApi.getDownloadDirectory().then((value) => {
      if (active) setLocation(value)
    }, (cause: unknown) => {
      if (active) setError(normalizeCommandError(cause).message)
    })
    return () => { active = false }
  }, [])

  async function changeDirectory(action: 'choose' | 'reset') {
    setBusy(true)
    setError('')
    try {
      setLocation(await sftpApi.setDownloadDirectory(action))
    } catch (cause) {
      setError(normalizeCommandError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-section">
      <div className="settings-card">
        <div className="settings-field">
          <div className="settings-field-info">
            <span className="settings-field-label">下载目录</span>
            {location && <span className="settings-field-desc break-all" title={location.directory}>{location.directory}</span>}
            <InlineError message={error} />
          </div>
          {!location && !error && <Loading inline />}
          {location && <div className="flex shrink-0 items-center gap-2">
            {!location.isDefault && <Button variant="ghost" disabled={busy} onClick={() => void changeDirectory('reset')}>恢复默认</Button>}
            <Button variant="outline" disabled={busy} onClick={() => void changeDirectory('choose')}>更改目录</Button>
          </div>}
        </div>
      </div>
    </div>
  )
}

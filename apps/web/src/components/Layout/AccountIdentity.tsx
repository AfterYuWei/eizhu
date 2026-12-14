import { Cloud, Monitor, UserRound } from 'lucide-react'
import { useAccountStore } from '@/store/account'

export function AccountIdentity() {
  const account = useAccountStore((s) => s.status)
  const cloud = account?.loggedIn === true
  const ModeIcon = cloud ? Cloud : Monitor
  const mode = cloud ? '云端' : '本地'
  const name = cloud ? account.user.username || account.user.email.split('@')[0] || '云端用户' : '本地用户'
  return (
    <>
      <span className="shell-avatar" aria-hidden="true">
        {cloud && account.user.avatar ? (
          <img src={account.user.avatar} alt="" />
        ) : cloud ? (
          name.slice(0, 1).toUpperCase()
        ) : (
          <UserRound size={17} />
        )}
      </span>
      <span className="shell-account-name">{name}</span>
      <span className="shell-mode" role="img" aria-label={mode} title={mode}>
        <ModeIcon size={14} aria-hidden="true" />
      </span>
    </>
  )
}

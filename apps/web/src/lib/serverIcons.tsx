import {
Server,
Terminal,
Database,
Cloud,
HardDrive,
Cpu,
Globe,
Box,
Network,
Shield,
Container,
Router,
MemoryStick,
Layers,
Gauge,
ServerCog,
Blocks,
Bot,
Hand,
ShieldAlert,
type LucideProps,
} from 'lucide-react'
import type { AiBackend, AiProvider } from '@eizhu/contracts'
import { createElement,forwardRef,type ComponentType } from 'react'
import {
siAlmalinux,
siAlibabacloud,
siAnthropic,
siClaudecode,
siDeepseek,
siGooglegemini,
siMoonshotai,
siOllama,
siOpenrouter,
siQwen,
siAlpinelinux,
siArchlinux,
siCentos,
siDebian,
siDeepin,
siElementary,
siEndeavouros,
siFedora,
siFreebsd,
siGentoo,
siKalilinux,
siLinux,
siLinuxmint,
siMacos,
siManjaro,
siMikrotik,
siNetbsd,
siNixos,
siOpenmediavault,
siOpenbsd,
siOpnsense,
siOpensuse,
siOpenwrt,
siPfsense,
siPhoton,
siPopos,
siProxmox,
siQnap,
siRaspberrypi,
siRedhat,
siRockylinux,
siSlackware,
siSynology,
siTruenas,
siUbuntu,
siUmbrel,
siUnraid,
siVoidlinux,
siYunohost,
} from 'simple-icons'

import amazonLinuxIcon from '@/assets/server-icons/amazon-linux.png'
import casaOsIcon from '@/assets/server-icons/casaos.svg'
import fnOsLogo from '@/assets/server-icons/fnos.png'
import oracleLinuxIcon from '@/assets/server-icons/oracle-linux.png'
import { aiProviderMarks } from '@/assets/ai-provider-icons'
import { DEFAULT_SERVER_ICON } from '@/lib/serverIconKeys'

type ServerIconComponent = ComponentType<LucideProps>

export { CircleHelp as HelpIcon, Check as AiModeCheckIcon, Trash2 as AiDeleteIcon } from 'lucide-react'

export const AiIcon = forwardRef<SVGSVGElement, LucideProps>(({ size = 24, color = 'currentColor', ...props }, ref) => (
  <svg
    aria-hidden="true"
    {...props}
    ref={ref}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={color}
    stroke="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path d="M10 6C10 12 8 14 2 14C8 14 10 16 10 22C10 16 12 14 18 14C12 14 10 12 10 6ZM19 2C19 4.25 18.25 5 16 5C18.25 5 19 5.75 19 8C19 5.75 19.75 5 22 5C19.75 5 19 4.25 19 2Z" />
  </svg>
))
AiIcon.displayName = 'AiIcon'

function simpleIcon(icon: {
  title: string
  hex?: string
  path: string | readonly { d: string; fillOpacity?: number }[]
  fillRule?: LucideProps['fillRule']
}): ServerIconComponent {
  const Component = forwardRef<SVGSVGElement, LucideProps>(({ size = 24, color = 'currentColor', ...props }, ref) => (
    <svg
      {...props}
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={color}
      data-brand-color={icon.hex && `#${icon.hex}`}
      fillRule={icon.fillRule}
      stroke="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {typeof icon.path === 'string' ? (
        <path d={icon.path} />
      ) : (
        icon.path.map((path, index) => <path key={index} {...path} />)
      )}
    </svg>
  ))
  Component.displayName = `${icon.title}ServerIcon`
  return Component
}

export const AI_PERMISSION_ICONS = { observer: Bot, confirm: Hand, auto: ShieldAlert }

const AI_PROVIDER_ICONS = [
  { match: /deepseek/i, key: 'deepseek', Icon: simpleIcon(siDeepseek) },
  { match: /anthropic|claude/i, key: 'anthropic', Icon: simpleIcon(siAnthropic) },
  { match: /dashscope|qwen|通义|百炼/i, key: 'qwen', Icon: simpleIcon(siQwen) },
  { match: /aliyun|阿里云/i, key: 'aliyun', Icon: simpleIcon(siAlibabacloud) },
  { match: /gemini|generativelanguage\.googleapis/i, key: 'gemini', Icon: simpleIcon(siGooglegemini) },
  { match: /moonshot|kimi/i, key: 'moonshot', Icon: simpleIcon(siMoonshotai) },
  { match: /openrouter/i, key: 'openrouter', Icon: simpleIcon(siOpenrouter) },
  { match: /ollama/i, key: 'ollama', Icon: simpleIcon(siOllama) },
  {
    match: /siliconflow|siliconcloud|硅基/i,
    key: 'siliconflow',
    Icon: simpleIcon(aiProviderMarks.siliconflow),
  },
  { match: /bigmodel|zhipu|z\.ai|智谱|\bglm\b/i, key: 'zhipu', Icon: simpleIcon(aiProviderMarks.zhipu) },
  {
    match: /volces|volcengine|doubao|火山|豆包/i,
    key: 'volcengine',
    Icon: simpleIcon(aiProviderMarks.volcengine),
  },
  { match: /openai/i, key: 'openai', Icon: simpleIcon(aiProviderMarks.openai) },
]
const ClaudeCodeIcon = simpleIcon(siClaudecode)

/** Provider marks are bundled locally and inherit the interface foreground. */
export function AiAgentIcon({
  kind,
  provider,
  ...props
}: LucideProps & {
  kind?: AiBackend['kind']
  provider?: Pick<AiProvider, 'name' | 'endpoint'>
}) {
  if (kind === 'official') return <AiIcon {...props} data-ai-brand="eizhu" />
  if (kind === 'codex') return <Terminal {...props} data-ai-brand="codex" />
  if (kind === 'claude') return <ClaudeCodeIcon {...props} data-ai-brand="claude-code" />
  const brand =
    kind === 'deepseek'
      ? AI_PROVIDER_ICONS.find((entry) => entry.key === 'deepseek')
      : (AI_PROVIDER_ICONS.find((entry) => entry.match.test(provider?.endpoint ?? '')) ??
        AI_PROVIDER_ICONS.find((entry) => entry.match.test(provider?.name ?? '')))
  const attributes = { ...props, 'aria-hidden': true, 'data-ai-brand': brand?.key ?? 'custom' }
  return createElement(brand?.Icon ?? Blocks, attributes)
}

function officialImageIcon(
  displayName: string,
  source: string,
  viewBox: string,
  imageWidth: number,
  imageHeight: number
): ServerIconComponent {
  const Component = forwardRef<SVGSVGElement, LucideProps>(({ size = 24, ...props }, ref) => (
    <svg
      {...props}
      ref={ref}
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <image href={source} width={imageWidth} height={imageHeight} />
    </svg>
  ))
  Component.displayName = `${displayName}ServerIcon`
  return Component
}

const FnOsIcon = officialImageIcon('FnOS', fnOsLogo, '0 0 175 175', 373, 175)
const CasaOsIcon = officialImageIcon('CasaOS', casaOsIcon, '0 0 267 267', 267, 267)
const AmazonLinuxIcon = officialImageIcon('AmazonLinux', amazonLinuxIcon, '0 0 256 256', 256, 256)
const OracleLinuxIcon = officialImageIcon('OracleLinux', oracleLinuxIcon, '0 0 96 96', 96, 96)

/**
 * Built-in semantic and product icons. Each entry maps a stable string key
 * stored on the profile to a theme-aware icon component.
 */
export interface ServerIconDef {
  key: string
  label: string
  Icon: ServerIconComponent
}

export const SERVER_ICONS: ServerIconDef[] = [
  { key: 'server', label: '服务器', Icon: Server },
  { key: 'os-fnos', label: '飞牛 fnOS', Icon: FnOsIcon },
  { key: 'os-proxmox', label: 'Proxmox VE', Icon: simpleIcon(siProxmox) },
  { key: 'os-truenas', label: 'TrueNAS', Icon: simpleIcon(siTruenas) },
  { key: 'os-synology', label: 'Synology DSM', Icon: simpleIcon(siSynology) },
  { key: 'os-qnap', label: 'QNAP QTS', Icon: simpleIcon(siQnap) },
  { key: 'os-unraid', label: 'Unraid', Icon: simpleIcon(siUnraid) },
  { key: 'os-openmediavault', label: 'OpenMediaVault', Icon: simpleIcon(siOpenmediavault) },
  { key: 'os-openwrt', label: 'OpenWrt / LEDE', Icon: simpleIcon(siOpenwrt) },
  { key: 'os-opnsense', label: 'OPNsense', Icon: simpleIcon(siOpnsense) },
  { key: 'os-pfsense', label: 'pfSense', Icon: simpleIcon(siPfsense) },
  { key: 'os-mikrotik', label: 'MikroTik RouterOS', Icon: simpleIcon(siMikrotik) },
  { key: 'os-vyos', label: 'VyOS', Icon: Router },
  { key: 'os-casaos', label: 'CasaOS', Icon: CasaOsIcon },
  { key: 'os-umbrel', label: 'Umbrel', Icon: simpleIcon(siUmbrel) },
  { key: 'os-yunohost', label: 'YunoHost', Icon: simpleIcon(siYunohost) },
  { key: 'os-ubuntu', label: 'Ubuntu', Icon: simpleIcon(siUbuntu) },
  { key: 'os-debian', label: 'Debian', Icon: simpleIcon(siDebian) },
  { key: 'os-linuxmint', label: 'Linux Mint', Icon: simpleIcon(siLinuxmint) },
  { key: 'os-popos', label: 'Pop!_OS', Icon: simpleIcon(siPopos) },
  { key: 'os-elementary', label: 'elementary OS', Icon: simpleIcon(siElementary) },
  { key: 'os-deepin', label: 'deepin', Icon: simpleIcon(siDeepin) },
  { key: 'os-raspberrypi', label: 'Raspberry Pi OS', Icon: simpleIcon(siRaspberrypi) },
  { key: 'os-kali', label: 'Kali Linux', Icon: simpleIcon(siKalilinux) },
  { key: 'os-rocky', label: 'Rocky Linux', Icon: simpleIcon(siRockylinux) },
  { key: 'os-almalinux', label: 'AlmaLinux', Icon: simpleIcon(siAlmalinux) },
  { key: 'os-centos', label: 'CentOS', Icon: simpleIcon(siCentos) },
  { key: 'os-redhat', label: 'Red Hat', Icon: simpleIcon(siRedhat) },
  { key: 'os-fedora', label: 'Fedora', Icon: simpleIcon(siFedora) },
  { key: 'os-alpine', label: 'Alpine Linux', Icon: simpleIcon(siAlpinelinux) },
  { key: 'os-manjaro', label: 'Manjaro', Icon: simpleIcon(siManjaro) },
  { key: 'os-archlinux', label: 'Arch Linux', Icon: simpleIcon(siArchlinux) },
  { key: 'os-endeavouros', label: 'EndeavourOS', Icon: simpleIcon(siEndeavouros) },
  { key: 'os-gentoo', label: 'Gentoo', Icon: simpleIcon(siGentoo) },
  { key: 'os-nixos', label: 'NixOS', Icon: simpleIcon(siNixos) },
  { key: 'os-voidlinux', label: 'Void Linux', Icon: simpleIcon(siVoidlinux) },
  { key: 'os-slackware', label: 'Slackware', Icon: simpleIcon(siSlackware) },
  { key: 'os-opensuse', label: 'openSUSE', Icon: simpleIcon(siOpensuse) },
  { key: 'os-amazonlinux', label: 'Amazon Linux', Icon: AmazonLinuxIcon },
  { key: 'os-oraclelinux', label: 'Oracle Linux', Icon: OracleLinuxIcon },
  { key: 'os-photon', label: 'VMware Photon OS', Icon: simpleIcon(siPhoton) },
  { key: 'os-freebsd', label: 'FreeBSD', Icon: simpleIcon(siFreebsd) },
  { key: 'os-openbsd', label: 'OpenBSD', Icon: simpleIcon(siOpenbsd) },
  { key: 'os-netbsd', label: 'NetBSD', Icon: simpleIcon(siNetbsd) },
  { key: 'os-macos', label: 'macOS', Icon: simpleIcon(siMacos) },
  { key: 'os-linux', label: 'Linux', Icon: simpleIcon(siLinux) },
  { key: 'terminal', label: '终端', Icon: Terminal },
  { key: 'database', label: '数据库', Icon: Database },
  { key: 'cloud', label: '云主机', Icon: Cloud },
  { key: 'harddrive', label: '存储', Icon: HardDrive },
  { key: 'cpu', label: '计算', Icon: Cpu },
  { key: 'globe', label: '网络站点', Icon: Globe },
  { key: 'box', label: '容器', Icon: Box },
  { key: 'container', label: '集群', Icon: Container },
  { key: 'network', label: '网络', Icon: Network },
  { key: 'router', label: '路由', Icon: Router },
  { key: 'shield', label: '安全', Icon: Shield },
  { key: 'memory', label: '内存', Icon: MemoryStick },
  { key: 'layers', label: '分层', Icon: Layers },
  { key: 'gauge', label: '监控', Icon: Gauge },
  { key: 'server-cog', label: '运维', Icon: ServerCog },
]

/** Product/OS icons are managed by connection detection, not manual selection. */
export const SELECTABLE_SERVER_ICONS = SERVER_ICONS.filter(({ key }) => !key.startsWith('os-'))

const ICON_MAP: Record<string, ServerIconComponent> = Object.fromEntries(
  SERVER_ICONS.map((d) => [d.key, d.Icon])
)

/**
 * Resolve a profile's icon key to a Lucide component, falling back to the
 * default server icon for unknown / empty keys.
 */
export function resolveServerIcon(key?: string): ServerIconComponent {
  if (key && ICON_MAP[key]) return ICON_MAP[key]
  return ICON_MAP[DEFAULT_SERVER_ICON]
}

export function ServerIcon({ iconKey, ...props }: LucideProps & { iconKey?: string }) {
  return createElement(resolveServerIcon(iconKey), props)
}

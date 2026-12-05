/** The file domain uses slash paths; Windows drives and UNC shares have explicit roots. */
export function localFilePath(path: string): string {
  if (/^[a-z]:[\\/]/i.test(path)) return '/' + path.replace(/\\/g, '/')
  if (path.startsWith('\\\\')) return '/UNC/' + path.slice(2).replace(/\\/g, '/')
  return path
}

/** The drive or share represented by a Windows path in the file domain. */
export function windowsFileRoot(path: string): string | undefined {
  const drive = /^\/[a-z]:(?=\/|$)/i.exec(path)
  if (drive) return drive[0]
  const share = /^\/UNC\/([^/]+)\/([^/]+)/.exec(path)
  if (share && !['.', '..', '?'].includes(share[1]) && !['.', '..'].includes(share[2])) return share[0]
}

export function parseWindowsFilePath(path: string): string | undefined {
  if (path === '/') return path
  if (path.startsWith('//')) path = '\\\\' + path.slice(2)
  if (/^\/?[a-z]:$/i.test(path)) path += '/'
  const normalized = localFilePath(path).replaceAll('\\', '/')
  const root = windowsFileRoot(normalized)
  if (!root) return undefined

  const parts: string[] = []
  for (const part of normalized.slice(root.length).split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  if (parts.length) return `${root}/${parts.join('/')}`
  return root.startsWith('/UNC/') ? root : `${root}/`
}

export function windowsFilePath(path: string): string {
  if (/^\/[a-z]:$/i.test(path)) return path.slice(1) + '\\'
  if (/^\/[a-z]:\//i.test(path)) return path.slice(1).replaceAll('/', '\\')
  if (path.startsWith('/UNC/')) return '\\\\' + path.slice(5).replaceAll('/', '\\')
  return path
}

import { expect, it } from 'vitest'
import { localFilePath, parseWindowsFilePath, windowsFilePath } from './localFilePath'
it('外部文件路径保留 Windows 驱动器、UNC 共享和 POSIX 绝对路径', () => {
  expect(localFilePath('C:\\Users\\a\\文档.txt')).toBe('/C:/Users/a/文档.txt')
  expect(localFilePath('\\\\server\\share\\a.txt')).toBe('/UNC/server/share/a.txt')
  expect(localFilePath('/home/u/a.txt')).toBe('/home/u/a.txt')
})

it('Windows 本机 SFTP 盘符和 UNC 可以在原生格式与应用路径之间往返', () => {
  expect(parseWindowsFilePath('C:')).toBe('/C:/')
  expect(parseWindowsFilePath('D:\\工作\\资料')).toBe('/D:/工作/资料')
  expect(parseWindowsFilePath('/D:/工作/')).toBe('/D:/工作')
  expect(parseWindowsFilePath('D:\\..\\资料')).toBe('/D:/资料')
  expect(parseWindowsFilePath('\\\\server\\share\\..\\项目')).toBe('/UNC/server/share/项目')
  expect(parseWindowsFilePath('//server/share')).toBe('/UNC/server/share')
  expect(windowsFilePath('/D:')).toBe('D:\\')
  expect(windowsFilePath('/D:/工作/资料')).toBe('D:\\工作\\资料')
  expect(windowsFilePath('/UNC/server/share/项目')).toBe('\\\\server\\share\\项目')
})

it('Windows 本机输入拒绝盘符相对路径、不完整的共享和设备命名空间', () => {
  for (const input of ['C:Windows', '\\Windows', '\\\\server', '\\\\?\\C:\\Users', '\\\\.\\C:\\Users']) {
    expect(parseWindowsFilePath(input)).toBeUndefined()
  }
})

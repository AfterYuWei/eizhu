import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sftp, sftpEventSchema, SFTP_TRANSFER_CHUNK_BYTES } from '../sftp.ts'
import { foundation, SFTP_DOWNLOAD_DIRECTORY_KEY } from '../foundation.ts'
test('文件 IPC 拒绝越界分块、NUL、遍历文件名及伪造事件', () => {
  assert.equal(
    sftp['sftp.uploadChunk'].input.safeParse({
      uploadId: 'x',
      sequence: 0,
      data: new Uint8Array(SFTP_TRANSFER_CHUNK_BYTES + 1),
    }).success,
    false,
  )
  assert.equal(sftp['sftp.uploadChunk'].input.safeParse({
    uploadId: 'x', sequence: 0, data: new Uint8Array(SFTP_TRANSFER_CHUNK_BYTES),
  }).success, true)
  assert.equal(sftp['sftp.downloadChunk'].input.safeParse({
    taskId: 'x', offset: 0, maxBytes: SFTP_TRANSFER_CHUNK_BYTES + 1,
  }).success, false)
  assert.equal(sftp['sftp.downloadChunk'].output.safeParse(new Uint8Array(SFTP_TRANSFER_CHUNK_BYTES + 1)).success, false)
  assert.equal(
    sftp['sftp.uploadBegin'].input.safeParse({
      sessionId: 'x',
      name: '../a',
      destDir: '/',
      overwrite: false,
      size: 1,
      lastModified: 1,
    }).success,
    false,
  )
  assert.equal(sftp['sftp.stat'].input.safeParse({ sessionId: 'x', path: '/a\0b' }).success, false)
  assert.equal(
    sftpEventSchema.safeParse({
      type: 'transfer_progress',
      workspaceGeneration: 1,
      payload: { task_id: 'x' },
    }).success,
    false,
  )
  assert.equal(
    sftp['sftp.downloadChunk'].input.safeParse({ taskId: 'x', offset: -1, maxBytes: 10 }).success,
    false,
  )
})

test('下载目录由桌面端选择，下载请求仅接受会话和所选远端路径', () => {
  const selection = { sessionId: 'remote', localSessionId: 'local', paths: ['/test.txt'] }
  assert.ok(sftp['sftp.downloadToLocal'].input.safeParse(selection).success)
  assert.equal(sftp['sftp.downloadToLocal'].input.safeParse({ ...selection, destDir: '/arbitrary' }).success, false)
  assert.equal(sftp['sftp.setDownloadDirectory'].input.safeParse({ action: 'choose', directory: '/arbitrary' }).success, false)
  assert.equal(foundation['settings.write'].input.safeParse({ key: SFTP_DOWNLOAD_DIRECTORY_KEY, value: '/arbitrary' }).success, false)
})

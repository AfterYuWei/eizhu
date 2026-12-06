import type { AiToolCall } from '@eizhu/contracts'

const labels: Record<AiToolCall['name'], string> = {
  session_info: '查看连接',
  terminal_read_context: '读取终端',
  terminal_execute: '执行命令',
  terminal_start: '启动任务',
  terminal_poll: '查看任务输出',
  terminal_stop: '停止任务',
  file_list: '列出目录',
  file_stat: '查看文件信息',
  file_read: '读取文件',
  file_write: '写入文件',
  file_edit: '编辑文件',
  file_mkdir: '新建目录',
  file_rename: '重命名文件',
  file_delete: '删除文件',
  output_read: '读取完整输出',
}

export function aiToolTitle(call: AiToolCall) {
  if (typeof call.args.purpose === 'string') return call.args.purpose
  return labels[call.name] + (typeof call.args.path === 'string' ? ' · ' + call.args.path : '')
}

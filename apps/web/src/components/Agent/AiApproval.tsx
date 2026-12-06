import type { AiToolCall, AiTarget } from '@eizhu/contracts'
import { Square } from 'lucide-react'
import { ShellIconButton } from '@/components/Layout/ShellControls'
import { Button } from '@/components/ui/button'
import { AiCodeBlock } from './AiCodeBlock'
import { aiToolTitle } from './aiToolTitle'
export function AiApproval({
  call,
  target,
  hostName,
  disabled,
  onDecide,
  stopDisabled,
  onStop,
  onError,
}: {
  call: AiToolCall
  target?: AiTarget
  hostName?: string
  disabled: boolean
  onDecide: (decision: 'once' | 'conversation' | 'reject') => void
  stopDisabled: boolean
  onStop: () => void
  onError: (message: string) => void
}) {
  const commandCall = call.name === 'terminal_execute' || call.name === 'terminal_start'
  const command = commandCall && typeof call.args.command === 'string' ? call.args.command : undefined
  const cwd = commandCall && typeof call.args.cwd === 'string' ? call.args.cwd : undefined
  const impact = commandCall && typeof call.args.impact === 'string' ? call.args.impact : undefined
  return (
    <section className="ai-approval" aria-label="工具操作审批">
      <div className="ai-approval-heading">
        <span>{commandCall ? '执行此命令？' : '允许此操作？'}</span>
        <ShellIconButton label="停止Agent" disabled={stopDisabled} onClick={onStop}>
          <Square size={13} />
        </ShellIconButton>
      </div>
      <div className="ai-approval-content">
        <div className="ai-approval-purpose">{aiToolTitle(call)}</div>
        {target && (
          <div className="ai-command-target">
            {hostName && <>{hostName} · </>}
            {target.username}@{target.host}:{target.port}
            {cwd && <> · {cwd}</>}
          </div>
        )}
        {impact && <p className="ai-impact">预计影响 · {impact}</p>}
        <AiCodeBlock
          label={commandCall ? '命令' : '操作预览'}
          language={call.name === 'file_edit' || call.name === 'file_write' ? 'Diff' : undefined}
          content={command ?? call.preview}
          wrap
          onError={onError}
        />
      </div>
      <div className="ai-approval-footer">
        <div className="ai-inline-actions">
          <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onDecide('reject')}>
            拒绝
          </Button>
          <Button size="sm" variant="ghost" disabled={disabled}
            title="本对话在当前连接后续调用同一工具时将跳过审批"
            onClick={() => onDecide('conversation')}>
            对话内允许此工具
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => onDecide('once')}>
            允许本次
          </Button>
        </div>
      </div>
    </section>
  )
}

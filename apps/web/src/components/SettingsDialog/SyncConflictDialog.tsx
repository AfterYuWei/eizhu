import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, Circle, Copy, TriangleAlert, X } from 'lucide-react'
import { normalizeCommandError, SYNC_MERGE_FIELDS } from '@eizhu/contracts'
import type {
  SyncConflict,
  SyncMergeField,
  SyncResolution,
  SyncResolveBatch,
  SyncRevealCredentials,
  SyncConflictCredentials,
} from '@eizhu/contracts'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { syncApi } from '@/api/sync'
import { vaultApi } from '@/api/vault'
import { useSyncStore } from '@/store/sync'
import { useProfileStore } from '@/store/profile'
import { useAccountStore } from '@/store/account'
import { conflictDependencies } from '@/lib/syncExperience'
import {
  SYNC_FIELD_LABELS,
  SYNC_CREDENTIAL_FIELD_LABELS,
  syncChangedFields,
  syncResolutionLabel,
  syncCredentialDescription,
} from '@/lib/syncMerge'
import { SYNC_ITEM_LABELS } from '@/types/sync'
import { SyncCredentialComparison } from './SyncCredentialComparison'

type Draft = { choice: SyncResolution['choice']; fields: NonNullable<SyncResolution['fields']> }
type Decision = { version: string; draft: Draft; staged: boolean } | { version: null }
type Staged = { conflict: SyncConflict; draft: Draft }
const keyOf = (c: SyncConflict) => `${c.itemType}:${c.itemId}`
const versionOf = (c: SyncConflict) => `${c.localRevision}:${c.remoteRevision}:${c.remoteSource ?? 'cloud'}`
const emptyDraft: Draft = { choice: 'merge', fields: {} }
const sides = ['local', 'cloud'] as const
type Side = (typeof sides)[number]
const deletionSummaryFields: Record<SyncConflict['itemType'], readonly SyncMergeField[]> = {
  group: ['name', 'parent_id'],
  profile: ['name', 'host', 'port', 'username', 'note', 'credential_changed'],
  snippet: ['name', 'content', 'description'],
  vault: ['name', 'username', 'remark', 'credential_changed'],
}

function sourceName(c: SyncConflict, side: Side = 'cloud') {
  if (side === 'local') return '本机'
  return c.remoteSource === 'offline' ? '离线副本' : '云端'
}

function selectedSide(draft: Draft, field: SyncMergeField): Side | undefined {
  if (draft.choice === 'keep_local') return 'local'
  if (draft.choice === 'use_cloud') return 'cloud'
  if (draft.choice === 'merge') return draft.fields[field]
}

function survivingFields(c: SyncConflict, side: Side) {
  const summary = side === 'local' ? c.local : c.remote
  return deletionSummaryFields[c.itemType].filter(
    (field) => field === 'credential_changed' || (summary?.[field] != null && summary[field] !== ''),
  )
}

export function SyncConflictDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (value: boolean) => void
}) {
  const { conflicts, focusItem } = useSyncStore()
  const groups = useProfileStore((s) => s.groups),
    profiles = useProfileStore((s) => s.profiles)
  const enabled = useAccountStore((s) => s.status?.syncEnabled ?? false)
  const [vaultNames, setVaultNames] = useState<Record<string, string>>({})
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    let active = true
    void vaultApi
      .list()
      .then((items) => {
        if (active) {
          setVaultNames(Object.fromEntries(items.map((item) => [item.id, item.name])))
          setLoadError(null)
        }
      })
      .catch(() => {
        if (active) setLoadError('凭据名称读取失败，关联条目暂时显示标识。')
      })
    return () => {
      active = false
    }
  }, [open])
  return (
    <SyncConflictWorkbench
      open={open}
      onOpenChange={(value) => {
        if (!value) useSyncStore.setState({ focusItem: null })
        onOpenChange(value)
      }}
      conflicts={conflicts}
      focusItem={focusItem}
      groups={groups}
      profiles={profiles}
      enabled={enabled}
      vaultNames={vaultNames}
      loadError={loadError}
      revealCredentials={syncApi.revealConflictCredentials}
      resolveConflicts={async (input) => {
        try {
          await syncApi.resolveConflicts(input)
        } finally {
          await useSyncStore.getState().refresh()
        }
      }}
    />
  )
}

/** Both live and mock dialogs provide their own data and effects; this view owns only local choices. */
export function SyncConflictWorkbench({
  open,
  onOpenChange,
  conflicts,
  focusItem,
  groups,
  profiles,
  enabled,
  vaultNames,
  loadError,
  revealCredentials,
  resolveConflicts,
  mock = false,
}: {
  open: boolean
  onOpenChange: (value: boolean) => void
  conflicts: SyncConflict[]
  focusItem: { type: string; id: string } | null
  groups: readonly { id: string; name: string }[]
  profiles: readonly { id: string; name: string }[]
  enabled: boolean
  vaultNames: Record<string, string>
  loadError?: string | null
  revealCredentials: (input: SyncRevealCredentials) => Promise<SyncConflictCredentials>
  resolveConflicts: (input: SyncResolveBatch) => Promise<void>
  mock?: boolean
}) {
  const [selected, setSelected] = useState<{ key: string; focus: typeof focusItem } | null>(null)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [review, setReview] = useState<Staged[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const lock = useRef(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const detailHeading = useRef<HTMLHeadingElement>(null)
  const reviewButton = useRef<HTMLButtonElement>(null)
  const activeItem = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const focusAfter = useRef<'title' | 'detail' | 'review' | null>(null)
  const valueId = useId()

  const conflictsByKey = new Map(conflicts.map((c) => [keyOf(c), c]))
  const focused = focusItem ? `${focusItem.type}:${focusItem.id}` : ''
  const selectedKey = selected?.focus === focusItem ? selected?.key : undefined
  const current =
    (selectedKey ? conflictsByKey.get(selectedKey) : undefined) ?? conflictsByKey.get(focused) ?? conflicts[0]
  const currentKey = current ? keyOf(current) : ''
  const currentVersion = current ? versionOf(current) : ''
  const currentDecision = decisions[currentKey]
  const draft = currentDecision?.version === currentVersion ? currentDecision.draft : emptyDraft
  const changed = current ? syncChangedFields(current) : []
  const canCompare = Boolean(current && !current.localDeleted && !current.remoteDeleted)
  const same =
    current && canCompare
      ? (SYNC_MERGE_FIELDS[current.itemType] as readonly SyncMergeField[]).filter(
          (field) =>
            !changed.includes(field) && !field.endsWith('_changed') && current.local?.[field] != null,
        )
      : []
  const chosenCount = changed.filter((field) => selectedSide(draft, field)).length
  const complete =
    draft.choice !== 'merge' || (canCompare && changed.length > 0 && changed.length === chosenCount)
  const staged = conflicts.flatMap((c): Staged[] => {
    const decision = decisions[keyOf(c)]
    return decision?.version === versionOf(c) && decision.staged
      ? [{ conflict: c, draft: decision.draft }]
      : []
  })
  const currentStaged = currentDecision?.version === currentVersion && currentDecision.staged
  const outdatedCount = conflicts.filter((c) => {
    const decision = decisions[keyOf(c)]
    return decision && decision.version !== versionOf(c)
  }).length
  const reviewStale =
    review?.some(({ conflict: c }) => {
      const key = keyOf(c)
      const live = conflictsByKey.get(key)
      return !live || versionOf(c) !== versionOf(live) || decisions[key]?.version !== versionOf(c)
    }) ?? false

  useEffect(() => {
    const versions = new Map(conflicts.map((c) => [keyOf(c), versionOf(c)]))
    setDecisions((previous) => {
      let next = previous
      for (const [key, decision] of Object.entries(previous)) {
        const version = versions.get(key)
        if (version && (decision.version === version || decision.version === null)) continue
        if (next === previous) next = { ...previous }
        if (version) next[key] = { version: null }
        else delete next[key]
      }
      return next
    })
  }, [conflicts])

  useLayoutEffect(() => {
    if (!open) return
    activeItem.current?.scrollIntoView?.({ block: 'nearest' })
    if (focusAfter.current === 'detail') (detailHeading.current ?? titleRef.current)?.focus()
    if (focusAfter.current === 'title') titleRef.current?.focus()
    if (focusAfter.current === 'review') reviewButton.current?.focus()
    focusAfter.current = null
  }, [open, currentKey, currentStaged, review])

  function display(c: SyncConflict, field: SyncMergeField, side: Side): string {
    const value = side === 'local' ? c.local : c.remote
    if (field === 'credential_changed') return syncCredentialDescription(value, vaultNames)
    if (field === 'options_changed') {
      const id = value?.jump_profile_id
      return id ? `跳板服务器 · ${profiles.find((p) => p.id === id)?.name ?? id}` : '无跳板服务器'
    }
    const raw = value?.[field]
    if ((field === 'group_id' || field === 'parent_id') && typeof raw === 'string')
      return groups.find((g) => g.id === raw)?.name ?? raw
    if (raw === undefined || raw === null || raw === '') return '未设置'
    if (Array.isArray(raw)) return raw.join('、') || '未设置'
    if (typeof raw === 'boolean') return raw ? '是' : '否'
    return String(raw)
  }

  function change(next: Draft) {
    setDecisions((previous) => ({
      ...previous,
      [currentKey]: { version: currentVersion, draft: next, staged: false },
    }))
    setError(null)
    setMessage('')
  }

  function chooseField(field?: SyncMergeField, side?: Side) {
    const fields: Draft['fields'] = {}
    for (const changedField of changed) {
      const source = selectedSide(draft, changedField)
      if (source) fields[changedField] = source
    }
    if (field && side) fields[field] = side
    change({ choice: 'merge', fields })
  }

  function select(c: SyncConflict, moveFocus = false) {
    if (moveFocus && currentKey !== keyOf(c)) focusAfter.current = 'detail'
    setSelected({ key: keyOf(c), focus: focusItem })
    setMessage('')
    setError(null)
  }

  function result(c: SyncConflict, choice: Draft) {
    if (choice.choice === 'keep_both') {
      const suffix = '（云端副本）'
      return (
        <>
          <p className="sync-conflict-help">保留本机条目，另存{sourceName(c)}版本。</p>
          <dl className="sync-conflict-result-fields">
            <div className="sync-conflict-result-field">
              <dt>新增副本</dt>
              <dd>
                {(c.remote?.name ?? c.name).slice(0, 512 - suffix.length)}
                {suffix}
              </dd>
            </div>
          </dl>
        </>
      )
    }
    const side =
      choice.choice === 'keep_local' ? 'local' : choice.choice === 'use_cloud' ? 'cloud' : undefined
    const versionSide = c.localDeleted || c.remoteDeleted ? side : undefined
    if (versionSide && (versionSide === 'local' ? c.localDeleted : c.remoteDeleted)) {
      return (
        <p className="sync-conflict-danger">
          {c.localDeleted ? '本机条目将保持删除。' : '此条目将从本机移除。'}
        </p>
      )
    }
    const fields = versionSide
      ? survivingFields(c, versionSide).map((field) => ({ field, side: versionSide } as const))
      : syncChangedFields(c).flatMap((field) => {
          const chosen = selectedSide(choice, field)
          return chosen ? [{ field, side: chosen }] : []
        })
    if (!fields.length && !versionSide) {
      return (
        <p className="sync-conflict-help">
          {side ? syncResolutionLabel(c, choice.choice) : '选择后在这里查看结果。'}
        </p>
      )
    }
    return (
      <>
        {versionSide && <p>{c.localDeleted ? `从${sourceName(c)}恢复到本机。` : '保留本机现有条目。'}</p>}
        {fields.length > 0 && (
          <dl className="sync-conflict-result-fields">
            {fields.map(({ field, side }) => (
              <div className="sync-conflict-result-field" key={field}>
                <dt>
                  {SYNC_FIELD_LABELS[field]} <span>{sourceName(c, side)}</span>
                </dt>
                <dd data-field={field}>{display(c, field, side)}</dd>
              </div>
            ))}
          </dl>
        )}
      </>
    )
  }

  function stage() {
    if (!current || !complete || currentStaged) return
    setDecisions((previous) => ({
      ...previous,
      [currentKey]: { version: currentVersion, draft, staged: true },
    }))
    const pending = conflicts.find((c) => {
      if (keyOf(c) === currentKey) return false
      const decision = decisions[keyOf(c)]
      return decision?.version !== versionOf(c) || !decision.staged
    })
    if (pending) select(pending, true)
    else focusAfter.current = 'review'
  }

  async function apply() {
    const first = review?.[0]?.conflict
    if (lock.current || reviewStale || !review || !first) return
    const resolutions = review.map(({ conflict: c, draft }): SyncResolution => ({
      itemType: c.itemType,
      itemId: c.itemId,
      remoteRevision: c.remoteRevision,
      remoteSource: c.remoteSource ?? 'cloud',
      choice: draft.choice,
      ...(draft.choice === 'merge' ? { fields: draft.fields } : {}),
    }))
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      await resolveConflicts({ localRevision: first.localRevision, resolutions })
      setMessage(
        mock
          ? `已模拟应用 ${review.length} 项选择。`
          : `已应用 ${review.length} 项选择。${enabled ? '需上传的修改将继续同步。' : '自动同步已暂停，需上传的修改保留在本机。'}`,
      )
      setDecisions((previous) => {
        const next = { ...previous }
        for (const { conflict } of review) delete next[keyOf(conflict)]
        return next
      })
      focusAfter.current = 'title'
      setReview(null)
    } catch (cause) {
      const failure = normalizeCommandError(cause).error
      setError(
        failure.code === 'SYNC_DEPENDENCY'
          ? '这些选择无法一起应用。请返回检查关联分组、凭据或跳板服务器，并将关联冲突一起暂存。'
          : failure.message,
      )
      if (failure.code === 'CONFLICT_CHANGED') {
        setDecisions((previous) => {
          const next = { ...previous }
          for (const { conflict: c } of review) {
            const key = keyOf(c)
            if (next[key]?.version === versionOf(c)) next[key] = { version: null }
          }
          return next
        })
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function openReview(next: Staged[] | null) {
    focusAfter.current = next ? 'title' : 'detail'
    setError(null)
    setMessage('')
    setReview(next)
  }

  function close(value: boolean) {
    if (lock.current) return
    if (!value) {
      setReview(null)
      setError(null)
      setMessage('')
    }
    onOpenChange(value)
  }

  const dependencies = current
    ? conflictDependencies(current).map((dep) => {
        const key = `${dep.type}:${dep.id}`
        const target = conflictsByKey.get(key)
        const name =
          target?.name ??
          (dep.type === 'group'
            ? groups.find((g) => g.id === dep.id)?.name
            : dep.type === 'vault'
              ? vaultNames[dep.id]
              : profiles.find((p) => p.id === dep.id)?.name) ??
          dep.id
        return { key, name, target }
      })
    : []
  // Removing a group, credential or jump host can also affect entries that reference it.
  if (
    current &&
    current.itemType !== 'snippet' &&
    (current.localDeleted || current.remoteDeleted || current.reason === 'dependency')
  ) {
    const related = new Set(dependencies.map(({ key }) => key))
    for (const c of conflicts) {
      const key = keyOf(c)
      if (key === currentKey || related.has(key)) continue
      if (conflictDependencies(c).some((dep) => dep.type === current.itemType && dep.id === current.itemId))
        dependencies.push({ key, name: c.name, target: c })
    }
  }
  const deletionCount =
    review?.filter(
      ({ conflict, draft }) =>
        (draft.choice === 'keep_local' && conflict.localDeleted) ||
        (draft.choice === 'use_cloud' && conflict.remoteDeleted),
    ).length ?? 0

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        className="sync-conflict-dialog"
        data-empty={!current && !review}
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          titleRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          if (!opener.current?.isConnected || opener.current === document.body) return
          event.preventDefault()
          opener.current.focus()
        }}
        onEscapeKeyDown={(event) => {
          if (lock.current) event.preventDefault()
          else if (review) {
            event.preventDefault()
            openReview(null)
          }
        }}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <header className="sync-conflict-heading">
          <DialogTitle ref={titleRef} tabIndex={-1}>
            {review ? '确认合并结果' : '合并工作台'}
            {mock ? ' · Mock' : ''}
          </DialogTitle>
          <DialogDescription>
            {mock
              ? '示例数据仅用于演示。'
              : review
                ? '确认后将已暂存的选择应用到本机。'
                : '比较两个版本，为每项冲突选择保留的内容。'}
          </DialogDescription>
        </header>
        <Button
          size="icon"
          variant="ghost"
          className="sync-conflict-close"
          aria-label="关闭合并工作台"
          disabled={busy}
          onClick={() => close(false)}
        >
          <X size={16} />
        </Button>
        {(error || loadError || message || (reviewStale && !busy) || (!review && outdatedCount > 0)) && (
          <div className="sync-conflict-feedback">
            {error && (
              <p role="alert" className="sync-conflict-error">
                {error}
              </p>
            )}
            {loadError && <p role="status">{loadError}</p>}
            {reviewStale && !busy && <p role="alert">预览中的数据已变化，请返回核对后重新预览。</p>}
            {!review && outdatedCount > 0 && (
              <p role="status">{outdatedCount} 项冲突的数据已变化，请重新核对标记的条目。</p>
            )}
            {message && <p role="status">{message}</p>}
          </div>
        )}
        <div className="sync-conflict-body">
          {review ? (
            reviewStale && !busy ? (
              <div className="sync-conflict-empty">
                <TriangleAlert size={20} aria-hidden="true" />
                <h3>请重新核对冲突</h3>
              </div>
            ) : (
              <div className="sync-conflict-preview" aria-busy={busy}>
                <p className="sync-conflict-review-summary">
                  应用 {review.length} 项
                  {deletionCount > 0 && (
                    <span className="sync-conflict-danger"> · 保留删除 {deletionCount} 项</span>
                  )}
                  {conflicts.length > review.length && ` · 仍有 ${conflicts.length - review.length} 项待处理`}
                </p>
                {review.map(({ conflict: c, draft }) => {
                  const choice = draft.choice
                  const deletes =
                    (choice === 'keep_local' && c.localDeleted) || (choice === 'use_cloud' && c.remoteDeleted)
                  return (
                    <section key={keyOf(c)}>
                      <header>
                        <h3>{c.name}</h3>
                        <p>
                          {SYNC_ITEM_LABELS[c.itemType]} ·{' '}
                          <span className={deletes ? 'sync-conflict-danger' : undefined}>
                            {syncResolutionLabel(c, choice)}
                          </span>
                        </p>
                      </header>
                      {result(c, draft)}
                    </section>
                  )
                })}
              </div>
            )
          ) : current ? (
            <div className="sync-conflict-workspace">
              <aside className="sync-conflict-rail">
                <div className="sync-conflict-list-heading">
                  <span>冲突条目</span>
                  <span>{conflicts.length}</span>
                </div>
                <nav className="sync-conflict-list" aria-label="冲突条目">
                  {conflicts.map((c) => {
                    const key = keyOf(c)
                    const decision = decisions[key]
                    const outdated = decision && decision.version !== versionOf(c)
                    const ready = !outdated && decision?.staged
                    return (
                      <Tooltip key={key}>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            ref={key === currentKey ? activeItem : undefined}
                            aria-pressed={key === currentKey}
                            onClick={() => select(c)}
                          >
                            <span className="sync-conflict-item-line">
                              <span className="sync-conflict-item-name">{c.name}</span>
                              {ready && <Check size={13} aria-hidden="true" />}
                              {outdated && <TriangleAlert size={13} aria-hidden="true" />}
                            </span>
                            <small>
                              {SYNC_ITEM_LABELS[c.itemType]}
                              {outdated ? ' · 需重新核对' : ready ? ' · 已暂存' : decision ? ' · 选择中' : ''}
                            </small>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="right">{c.name}</TooltipContent>
                      </Tooltip>
                    )
                  })}
                </nav>
              </aside>
              <div className="sync-conflict-panels" key={currentKey}>
                <section className="sync-conflict-detail" aria-label="字段差异">
                  <header className="sync-conflict-detail-heading">
                    <h3 ref={detailHeading} tabIndex={-1}>
                      {current.name}
                    </h3>
                    <p className="sync-conflict-help">
                      {canCompare
                        ? changed.length
                          ? `${changed.length} 个字段存在差异`
                          : '请选择需要保留的版本'
                        : '删除与修改冲突'}
                    </p>
                  </header>
                  {dependencies.length > 0 && (
                    <div className="sync-conflict-dependencies">
                      <span>关联条目</span>
                      {dependencies.map(({ key, name, target }) =>
                        target ? (
                          <Button key={key} size="xs" variant="outline" onClick={() => select(target, true)}>
                            {name} · 查看冲突
                          </Button>
                        ) : (
                          <span className="sync-conflict-reference" key={key}>
                            {name}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                  {canCompare ? (
                    <>
                      <div className="sync-conflict-shortcuts" role="group" aria-label="选择处理方式">
                        {sides.map((side) => {
                          const choice = side === 'local' ? 'keep_local' : 'use_cloud'
                          const pressed = draft.choice === choice
                          return (
                            <Button
                              key={side}
                              size="sm"
                              variant="outline"
                              aria-pressed={pressed}
                              onClick={() => {
                                if (!pressed) change({ choice, fields: {} })
                              }}
                            >
                              {pressed && <Check size={13} />}
                              整条用{sourceName(current, side)}
                            </Button>
                          )
                        })}
                        {changed.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-pressed={draft.choice === 'merge'}
                            onClick={() => {
                              if (draft.choice !== 'merge') chooseField()
                            }}
                          >
                            按字段选择
                          </Button>
                        )}
                        {current.itemType === 'profile' && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-pressed={draft.choice === 'keep_both'}
                            onClick={() => {
                              if (draft.choice !== 'keep_both') change({ choice: 'keep_both', fields: {} })
                            }}
                          >
                            {draft.choice === 'keep_both' ? <Check size={13} /> : <Copy size={13} />}
                            保留双方
                          </Button>
                        )}
                      </div>
                      {changed.length > 0 && (
                        <div className="sync-conflict-comparison">
                          <div className="sync-conflict-sources" aria-hidden="true">
                            <span>本机</span>
                            <span>{sourceName(current)}</span>
                          </div>
                          {changed.map((field) => (
                            <div
                              className="sync-conflict-field"
                              key={field}
                              role="group"
                              aria-label={SYNC_FIELD_LABELS[field]}
                            >
                              <span className="sync-conflict-field-label">{SYNC_FIELD_LABELS[field]}</span>
                              {field === 'credential_changed' && (
                                <p className="sync-conflict-help">
                                  差异：
                                  {current.local?.credential_differences
                                    ?.map((key) => SYNC_CREDENTIAL_FIELD_LABELS[key])
                                    .join('、') || '凭据内容'}
                                  。选择时会采用整组凭据。
                                </p>
                              )}
                              {field === 'options_changed' && (
                                <p className="sync-conflict-help">
                                  这里显示跳板摘要。选择时会采用整组高级配置。
                                </p>
                              )}
                              <div className="sync-conflict-options">
                                {sides.map((side) => {
                                  const pressed = selectedSide(draft, field) === side
                                  const id = `${valueId}-${field}-${side}`
                                  return (
                                    <div className="sync-conflict-value" key={side} data-selected={pressed}>
                                      <span id={id} data-field={field}>
                                        {display(current, field, side)}
                                      </span>
                                      {draft.choice !== 'keep_both' && (
                                        <Button
                                          variant="ghost"
                                          aria-pressed={pressed}
                                          aria-describedby={id}
                                          aria-label={`${SYNC_FIELD_LABELS[field]}：采用${sourceName(current, side)}`}
                                          onClick={() => {
                                            if (!pressed) chooseField(field, side)
                                          }}
                                        >
                                          {pressed ? <Check size={14} /> : <Circle size={14} />}
                                        </Button>
                                      )}
                                    </div>
                                  )
                                })}
                              </div>
                              {field === 'credential_changed' && open && (
                                <SyncCredentialComparison
                                  key={currentVersion}
                                  conflict={current}
                                  busy={busy}
                                  revealCredentials={revealCredentials}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {same.length > 0 && (
                        <details className="sync-conflict-same">
                          <summary>查看相同字段（{same.length}）</summary>
                          <dl className="sync-conflict-result-fields">
                            {same.map((field) => (
                              <div className="sync-conflict-result-field" key={field}>
                                <dt>{SYNC_FIELD_LABELS[field]}</dt>
                                <dd data-field={field}>{display(current, field, 'local')}</dd>
                              </div>
                            ))}
                          </dl>
                        </details>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="sync-conflict-deletion">
                        {sides.map((side) => {
                          const deleted = side === 'local' ? current.localDeleted : current.remoteDeleted
                          const choice = side === 'local' ? 'keep_local' : 'use_cloud'
                          const label = deleted
                            ? syncResolutionLabel(current, choice)
                            : side === 'local'
                              ? '保留本机条目'
                              : `恢复${sourceName(current)}条目`
                          const pressed = draft.choice === choice
                          return (
                            <Button
                              key={side}
                              variant="ghost"
                              className="sync-conflict-deletion-option"
                              data-deleted={deleted}
                              aria-label={label}
                              aria-pressed={pressed}
                              onClick={() => {
                                if (!pressed) change({ choice, fields: {} })
                              }}
                            >
                              <span className="sync-conflict-source">
                                {sourceName(current, side)}
                                <span>{deleted ? '已删除' : '有可保留的版本'}</span>
                              </span>
                              <span className="sync-conflict-deletion-title">
                                {pressed ? <Check size={14} /> : <Circle size={14} />}
                                {label}
                              </span>
                              {deleted ? (
                                <span className="sync-conflict-help">
                                  {side === 'local' ? '本机条目保持删除。' : '从本机移除此条目。'}
                                </span>
                              ) : (
                                <span className="sync-conflict-version-fields">
                                  {survivingFields(current, side).map((field) => (
                                    <span className="sync-conflict-version-field" key={field}>
                                      <span>{SYNC_FIELD_LABELS[field]}</span>
                                      <span data-field={field}>{display(current, field, side)}</span>
                                    </span>
                                  ))}
                                </span>
                              )}
                            </Button>
                          )
                        })}
                      </div>
                      {open && (current.itemType === 'vault' || current.itemType === 'profile') && (
                        <SyncCredentialComparison
                          key={currentVersion}
                          conflict={current}
                          busy={busy}
                          revealCredentials={revealCredentials}
                        />
                      )}
                    </>
                  )}
                </section>
                <aside className="sync-conflict-result" aria-label="合并结果">
                  <div className="sync-conflict-result-heading">
                    <h3>合并结果</h3>
                    <span>
                      {currentStaged
                        ? '已暂存'
                        : complete
                          ? '可暂存'
                          : changed.length && canCompare
                            ? `已选 ${chosenCount} / ${changed.length} 个字段`
                            : '待选择'}
                    </span>
                  </div>
                  {result(current, draft)}
                </aside>
              </div>
            </div>
          ) : (
            <div className="sync-conflict-empty">
              <Check size={20} aria-hidden="true" />
              <h3>本次冲突已处理</h3>
            </div>
          )}
        </div>
        <footer className="sync-conflict-footer">
          <p aria-live="polite">
            {review
              ? mock
                ? '应用后更新示例。'
                : enabled
                  ? '自动同步已开启。'
                  : '自动同步已暂停。'
              : conflicts.length
                ? `已暂存 ${staged.length} / ${conflicts.length} 项 · 尚未应用`
                : ''}
          </p>
          <div>
            {review ? (
              <>
                <Button variant="outline" disabled={busy} onClick={() => openReview(null)}>
                  {reviewStale ? '返回核对' : '返回修改'}
                </Button>
                <Button disabled={busy || reviewStale} onClick={() => void apply()}>
                  {busy ? '正在应用…' : mock ? '模拟应用' : '应用至本机'}
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={() => close(false)}>
                  {conflicts.length ? '稍后处理' : '完成'}
                </Button>
                {current && (
                  <>
                    {!currentStaged && (
                      <Button disabled={!complete} onClick={stage}>
                        暂存此项
                      </Button>
                    )}
                    <Button
                      ref={reviewButton}
                      variant={complete && !currentStaged ? 'outline' : 'default'}
                      disabled={!staged.length}
                      onClick={() => openReview(staged)}
                    >
                      预览已选（{staged.length}）
                    </Button>
                  </>
                )}
              </>
            )}
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

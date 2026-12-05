import { Loading,LoadingBar } from '@/components/ui/loading'
import { InlineError } from '@/components/ui/inline-error'
import { LocalNetworkHelp } from '@/components/ConnectionDialog/LocalNetworkHelp'
import { useState } from 'react';
import { toast } from 'sonner';
import { writeClipboardText } from '@/lib/clipboard';
import { Server,FolderOpen,Inbox,FilePlus,FolderPlus,RefreshCw,Pencil,Trash2,Copy,FileEdit,FolderInput,Download } from 'lucide-react';
import { Breadcrumb } from './Breadcrumb';
import { FileRow } from './FileRow';
import { FileTree } from './FileTree';
import { PaneTabs } from './PaneTabs';
import { PaneActions } from './PaneActions';
import { SftpContextMenu,type MenuItem } from './SftpContextMenu';
import { Button } from '@/components/ui/button';
import { useSftpStore,useSftpStoreApi } from './storeContext';
import { LOCAL_SERVER,parentPath,flattenEntries,dropAction,validateDrop,matchesDropTarget,normalizeDraggedEntries,type SftpDragSession,type SftpDropTarget,type PaneSide,} from '@/store/sftp';
import { usePointerDrag } from '@/hooks/usePointerDrag';
import { dropPayloadAttr,hitTestDropTarget,parseDropPayloadAttr } from '@/lib/dragRegistry';
import { externalFileDropHandlers } from '@/lib/externalFileDrop';
import { sftpDragOut,startNativeFileDrag } from '@/lib/desktop';
import { getPlatformCapabilities,isDesktopRuntime } from '@/lib/platform';
import { parseWindowsFilePath, windowsFilePath } from '@/lib/localFilePath';
import type { SftpEntry } from '@/types/sftp';
interface FilePaneProps {
    pane: PaneSide;
    onPickServer: () => void;
}
interface ExternalDropState {
    target: SftpDropTarget;
    count: number;
}
/** 拖出准备的 toast id（loading/错误复用同一 id 以便覆盖更新）。 */
const DRAG_OUT_TOAST = 'sftp-drag-out';
export function FilePane({ pane, onPickServer }: FilePaneProps) {
    const store = useSftpStore();
    // store API（非响应式）：事件回调中读取最新状态，替代渲染期写 ref
    const api = useSftpStoreApi();
    const [ctx, setCtx] = useState<{
        x: number;
        y: number;
        entry: SftpEntry | null;
    } | null>(null);
    const [externalDrop, setExternalDrop] = useState<ExternalDropState | null>(null);




    const tabs = pane === 'left' ? store.leftTabs : store.rightTabs;
    const activeId = pane === 'left' ? store.activeLeftTabId : store.activeRightTabId;
    const activeTab = tabs.find((t) => t.id === activeId);
    /** 桌面端拖出到系统：物化远程文件（业务进程）→ 原生拖拽（插件）。 */
    const runDragOut = async (sourceSessionId: string, paths: string[]) => {
        const state = api.getState();
        const localSessionId = [...state.leftTabs, ...state.rightTabs]
            .find((tab) => tab.server.id === 'local' && tab.sessionId)?.sessionId;
        if (!localSessionId) {
            toast.error('本机文件会话尚未连接，无法拖出远程文件');
            return;
        }
        toast.loading('正在准备远程文件…', { id: DRAG_OUT_TOAST });
        const controller=new AbortController();
        const cancel=()=>controller.abort();
        const key=(event:KeyboardEvent)=>{if(event.key==='Escape')cancel()};
        window.addEventListener('pointerup',cancel);window.addEventListener('pointercancel',cancel);window.addEventListener('blur',cancel);window.addEventListener('keydown',key);
        const detach=()=>{window.removeEventListener('pointerup',cancel);window.removeEventListener('pointercancel',cancel);window.removeEventListener('blur',cancel);window.removeEventListener('keydown',key)};
        try {
            const { files, icon } = await sftpDragOut(sourceSessionId, localSessionId, paths,controller.signal);
            toast.dismiss(DRAG_OUT_TOAST);
            detach();
            await startNativeFileDrag(files, icon);
        }
        catch (err) {
            if(controller.signal.aborted)toast.dismiss(DRAG_OUT_TOAST);
            else toast.error(err instanceof Error ? err.message : '拖出文件准备失败', { id: DRAG_OUT_TOAST });
        }
        finally {
            detach();
        }
    };
    // ─── 指针拖拽引擎（替代 HTML5 DnD） ──────────────────────────────────────
    // 注意：hook 必须在下方 early return 之前调用；回调经 stateRef 空安全
    const drag = usePointerDrag<SftpDragSession>({
        ghostLabel: (session) => session.entries.length === 1
            ? session.entries[0].name
            : `${session.entries[0].name} 等 ${session.entries.length} 项`,
        onActivate: (session) => api.getState().beginDrag(session),
        onOver: (_session, payload, copyModifier) => {
            const state = api.getState();
            if (!state.dragSession)
                return;
            const target = payload?.kind === 'sftp' ? payload.target : null;
            if (!target) {
                if (state.dropTarget)
                    state.setDropTarget(null);
                return;
            }
            const invalid = validateDrop(state.dragSession, target, copyModifier);
            state.setDropTarget(invalid ? null : { ...target, copyModifier: copyModifier });
        },
        onDrop: async (_session, payload, copyModifier) => {
            const state = api.getState();
            if (payload.kind !== 'sftp') {
                state.cancelDrag();
                return;
            }
            state.setDropTarget(payload.target);
            await state.commitDrop(copyModifier);
        },
        onCancel: () => api.getState().cancelDrag(),
        // 光标拖出窗口：桌面端移交原生文件拖拽（浏览器忽略，维持内部拖拽语义）
        onLeaveWindow: (session) => {
            if (!getPlatformCapabilities().dragOut)
                return false;
            api.getState().cancelDrag();
            void runDragOut(session.sourceSessionId, session.entries.map((entry) => entry.path));
            return true;
        },
    });
    // --- Empty state: no server connected yet in this pane. ---
    if (!activeTab) {
        return (<div className="sftp-pane sftp-pane-empty">
        <div className="sftp-pane-empty-body">
          <div className="sftp-pane-empty-icon">
            <Server size={28}/>
          </div>
          <div className="sftp-pane-empty-title">未连接服务器</div>
          <div className="sftp-pane-empty-desc">点击下方按钮选择一台服务器，即可浏览其文件系统</div>
          <Button type="button" variant="outline" className="sftp-pane-empty-btn" onClick={onPickServer}>
            <Server size={14}/> 选择服务器
          </Button>
        </div>
      </div>);
    }
    const server = activeTab.server;
    const windowsLocal = server.id === 'local' && getPlatformCapabilities().platform === 'windows';
    const formatPath = (value: string) => windowsLocal ? windowsFilePath(value) : value;
    const path = activeTab.path;
    const view = activeTab.view;
    const selected = activeTab.selected;
    const rawEntries = activeTab.entries;
    const treeRoot = activeTab.tree;
    const connectionPrompt = store.pendingHostKey?.tabId === activeTab.id
        ? '等待确认主机指纹'
        : store.pendingAuth?.sessionId === activeTab.sessionId
            ? '等待身份验证'
            : '正在连接';
    const navigate = (p: string) => store.navigate(pane, p);
    const selectFn = (p: string, opts?: {
        additive?: boolean;
    }) => store.select(pane, p, opts);
    const clearSel = () => store.clearSelection(pane);
    // List view: folders first then files, alphabetical. Prepend ".." when not
    // at root so users can double-click to go up.
    const sorted = [...rawEntries].sort((a, b) => {
        if (a.is_dir !== b.is_dir)
            return a.is_dir ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh');
    });
    const parent = parentPath(path);
    const upEntry: SftpEntry | null = path !== '/' && path !== ''
        ? { name: '..', path: windowsLocal ? parseWindowsFilePath(parent) ?? '/' : parent, is_dir: true, size: 0, mod_time: '' }
        : null;
    const openEntry = (entry: SftpEntry) => {
        if (entry.is_dir) {
            navigate(entry.path);
        }
        else {
            store.openEditor(pane, entry.path);
        }
    };
    const makeTarget = (destDir: string, kind: SftpDropTarget['kind']): SftpDropTarget | null => activeTab.sessionId ? {
        pane,
        tabId: activeTab.id,
        sessionId: activeTab.sessionId,
        destDir,
        serverName: server.name,
        kind,
    } : null;
    /** 由拖拽条目构造会话（选中集优先，单个未选中项拖动时仅含自身）。 */
    const buildDragSession = (entry: SftpEntry, candidates: SftpEntry[]): SftpDragSession | null => {
        if (!activeTab.sessionId)
            return null;
        const entries = selected.has(entry.path)
            ? candidates.filter((item) => selected.has(item.path))
            : [entry];
        return {
            sourcePane: pane,
            sourceTabId: activeTab.id,
            sourceSessionId: activeTab.sessionId,
            entries: normalizeDraggedEntries(entries),
        };
    };
    const desktopDrop = externalFileDropHandlers(
        (element) => {
            const payload = parseDropPayloadAttr(element.closest('[data-drag-payload]')?.getAttribute('data-drag-payload') ?? null);
            if (payload?.kind !== 'sftp' || payload.target.pane !== pane) return null;
            const target = payload.target;
            const state = api.getState();
            const tab = (pane === 'left' ? state.leftTabs : state.rightTabs).find((item) => item.id === target.tabId);
            return tab?.sessionId === target.sessionId && tab.server.id !== LOCAL_SERVER.id
                && !tab.connectionLost && !tab.loading && !tab.error ? target : null;
        },
        store.setExternalHover,
        (paths, target) => api.getState().importExternalPaths(paths, target, target),
    );

    // 浏览器预览通过 File 传输，Electron 通过预加载接口读取本机路径。
    const carriesNativeFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
    const externalOver = (e: React.DragEvent) => {
        if (isDesktopRuntime() || !carriesNativeFiles(e))
            return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        const hit = hitTestDropTarget(e.clientX, e.clientY);
        if (hit?.kind !== 'sftp') {
            setExternalDrop(null);
            return;
        }
        const count = Array.from(e.dataTransfer.items).filter((item) => item.kind === 'file').length
            || e.dataTransfer.files.length;
        setExternalDrop((current) => matchesDropTarget(current?.target ?? null, hit.target.pane, hit.target.tabId, hit.target.kind, hit.target.destDir)
            && current?.count === count
            ? current
            : { target: hit.target, count });
    };
    const externalDropHandler = async (e: React.DragEvent) => {
        if (isDesktopRuntime() || !carriesNativeFiles(e))
            return;
        e.preventDefault();
        e.stopPropagation();
        setExternalDrop(null);
        const droppedFiles = Array.from(e.dataTransfer.files);
        if (droppedFiles.length === 0)
            return;
        const hit = hitTestDropTarget(e.clientX, e.clientY);
        const target = hit?.kind === 'sftp' ? hit.target : makeTarget(path, 'current');
        if (!target)
            return;
        const containsDirectory = Array.from(e.dataTransfer.items).some((item) => {
            const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
            return entry?.isDirectory === true;
        });
        if (containsDirectory) {
            toast.warning('当前环境无法读取拖入的文件夹，请使用桌面版');
            return;
        }
        await store.uploadExternalFiles(droppedFiles, target);
    };
    const leaveList = (e: React.DragEvent) => {
        if (e.target !== e.currentTarget)
            return;
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))
            return;
        setExternalDrop(null);
    };
    const externalVisual = store.externalHover ?? externalDrop;
    const visualDropTarget = store.dragSession ? store.dropTarget : externalVisual?.target ?? null;
    // --- Context menu builders ---
    const fileMenuItems = (entry: SftpEntry): MenuItem[] => [
        ...(entry.is_dir || !isDesktopRuntime()
            ? [{
                    id: 'open',
                    label: entry.is_dir ? '打开文件夹' : '打开',
                    icon: <FolderOpen size={13}/>,
                    onClick: () => openEntry(entry),
                }]
            : []),
        ...(!entry.is_dir && !isDesktopRuntime()
            ? [{
                    id: 'edit',
                    label: '编辑',
                    icon: <FileEdit size={13}/>,
                    onClick: () => store.openEditor(pane, entry.path),
                }]
            : []),
        ...(isDesktopRuntime() && server.id !== LOCAL_SERVER.id && activeTab.sessionId && !activeTab.connectionLost
            ? [
                {
                    id: 'download',
                    label: '下载到本机',
                    icon: <Download size={13}/>,
                    onClick: () => {
                        if (!activeTab.sessionId) return;
                        const paths = selected.has(entry.path) ? Array.from(selected) : [entry.path];
                        void store.downloadToLocal(activeTab.sessionId, paths).then((queued) => {
                            if (queued) toast.success('已加入下载队列');
                        });
                    },
                },
            ]
            : []),
        { id: 'd1', label: '', divider: true },
        { id: 'newFile', label: '新建文件', icon: <FilePlus size={13}/>, onClick: () => store.openNewFileDialog(pane) },
        { id: 'newFolder', label: '新建文件夹', icon: <FolderPlus size={13}/>, onClick: () => store.openNewFolderDialog(pane) },
        { id: 'd2', label: '', divider: true },
        { id: 'rename', label: '重命名', icon: <Pencil size={13}/>, onClick: () => store.openRenameDialog(pane, entry) },
        { id: 'copy', label: '复制路径', icon: <Copy size={13}/>, onClick: () => void writeClipboardText(formatPath(entry.path)) },
        { id: 'd3', label: '', divider: true },
        { id: 'del', label: '删除', icon: <Trash2 size={13}/>, danger: true, onClick: () => store.openDeleteConfirm(pane, selected.has(entry.path) ? undefined : [entry]) },
    ];
    const blankMenuItems = (): MenuItem[] => [
        { id: 'newFile', label: '新建文件', icon: <FilePlus size={13}/>, onClick: () => store.openNewFileDialog(pane) },
        { id: 'newFolder', label: '新建文件夹', icon: <FolderPlus size={13}/>, onClick: () => store.openNewFolderDialog(pane) },
        { id: 'd1', label: '', divider: true },
        { id: 'refresh', label: '刷新', icon: <RefreshCw size={13}/>, onClick: () => store.refresh(pane) },
    ];
    const handleRefresh = () => store.refresh(pane);



    const currentTarget = makeTarget(path, 'current');
    const listContainerProps = {
        'data-drag-payload': currentTarget ? dropPayloadAttr({ kind: 'sftp', target: currentTarget }) : undefined,
        'data-upload-target': matchesDropTarget(externalVisual?.target ?? null, pane, activeTab.id, 'current') || undefined,
        onDragOver: externalOver,
        onDragLeave: leaveList,
        onDrop: externalDropHandler,
    };
    const renderListView = () => (<div className="sftp-list" {...listContainerProps} onClick={() => clearSel()} onContextMenu={(e) => {
            // Only show context menu when clicking on empty area (not on file rows)
            if (e.target === e.currentTarget || (e.target as HTMLElement).closest('.sftp-list-empty')) {
                e.preventDefault();
                setCtx({ x: e.clientX, y: e.clientY, entry: null });
            }
        }}>
      <div className="sftp-list-head">
        <span className="sftp-cell sftp-cell-icon"/>
        <span className="sftp-cell sftp-cell-name">名称</span>
        <span className="sftp-cell sftp-cell-size">大小</span>
        <span className="sftp-cell sftp-cell-date">修改时间</span>
      </div>

      {upEntry && (<FileRow key=".." entry={upEntry} selected={false} dragging={false} isDropTarget={matchesDropTarget(visualDropTarget, pane, activeTab.id, 'folder', upEntry.path)} onSelect={(e) => {
                e.stopPropagation();
            }} onOpen={() => navigate(upEntry.path)} onContextMenu={(e) => e.preventDefault()} onRowPointerDown={() => { }} dropTarget={makeTarget(upEntry.path, 'folder')}/>)}

      {sorted.length === 0 && !upEntry ? (<div className="sftp-list-empty">
          <Inbox size={20}/>
          <span>空文件夹</span>
        </div>) : (sorted.map((entry) => (<FileRow key={entry.path} entry={entry} selected={selected.has(entry.path)} dragging={store.dragSession?.sourceTabId === activeTab.id && store.dragSession.entries.some((item) => item.path === entry.path)} isDropTarget={entry.is_dir
                && matchesDropTarget(visualDropTarget, pane, activeTab.id, 'folder', entry.path)} onSelect={(e) => {
                e.stopPropagation();
                selectFn(entry.path, { additive: e.metaKey || e.ctrlKey });
            }} onOpen={() => openEntry(entry)} onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                // Don't select on right-click, only show context menu
                setCtx({ x: e.clientX, y: e.clientY, entry });
            }} onRowPointerDown={(e) => {
                const session = buildDragSession(entry, sorted);
                if (session)
                    drag.start(e, session);
            }} dropTarget={entry.is_dir ? makeTarget(entry.path, 'folder') : null}/>)))}
    </div>);
    const renderTreeView = () => (<div className="sftp-list sftp-list-tree" {...listContainerProps} onClick={() => clearSel()} onContextMenu={(e) => {
            // Only show context menu when clicking on empty area
            if (e.target === e.currentTarget || (e.target as HTMLElement).closest('.sftp-list-empty')) {
                e.preventDefault();
                setCtx({ x: e.clientX, y: e.clientY, entry: null });
            }
        }}>
      {treeRoot ? (<FileTree root={treeRoot} activePath={path} selected={selected} onSelect={(entry, additive) => selectFn(entry.path, { additive })} onActivate={(entry) => openEntry(entry)} onContextMenu={(e, entry) => {
                e.preventDefault();
                e.stopPropagation();
                setCtx({ x: e.clientX, y: e.clientY, entry });
            }} onRowPointerDown={(e, entry) => {
                const session = buildDragSession(entry, flattenEntries(treeRoot));
                if (session)
                    drag.start(e, session);
            }} dropTargetPath={matchesDropTarget(visualDropTarget, pane, activeTab.id, 'tree')
                ? visualDropTarget?.destDir
                : null} draggingPaths={store.dragSession?.sourceTabId === activeTab.id ? new Set(store.dragSession.entries.map((item) => item.path)) : undefined} makeDropTarget={(entry) => makeTarget(entry.path, 'tree')}/>) : (<div className="sftp-list-empty"><Inbox size={20}/><span>空文件夹</span></div>)}
    </div>);
    return (<div className="sftp-pane" {...desktopDrop}>
      {false}
      <PaneTabs pane={pane} onPickServer={onPickServer}/>

      <div className="sftp-crumb-row">
        <Breadcrumb path={path} windowsLocal={windowsLocal} onNavigate={navigate} dropTargetPath={matchesDropTarget(visualDropTarget, pane, activeTab.id, 'breadcrumb')
            ? visualDropTarget?.destDir
            : null} makeDropTarget={(segmentPath) => makeTarget(segmentPath, 'breadcrumb')}/>
        <PaneActions view={view} showHidden={activeTab.showHidden} hasSelection={selected.size > 0} selectedCount={selected.size} onToggleView={() => store.toggleView(pane)} onToggleShowHidden={() => store.toggleShowHidden(pane)} onRefresh={handleRefresh} onNewFile={() => store.openNewFileDialog(pane)} onNewFolder={() => store.openNewFolderDialog(pane)} onRename={() => {
            const selectedPath = Array.from(selected)[0];
            const entry = activeTab.entries.find((e) => e.path === selectedPath);
            if (entry)
                store.openRenameDialog(pane, entry);
        }} onDelete={() => store.openDeleteConfirm(pane)} onCopyPath={() => {
            const selectedPath = Array.from(selected)[0];
            if (selectedPath)
                void writeClipboardText(formatPath(selectedPath));
        }}/>
      </div>

      <div className="sftp-load-track">
        {activeTab.loading && <LoadingBar label={activeTab.connecting ? `${connectionPrompt} · ${server.name}` : '正在读取文件列表'} />}
      </div>
      {activeTab.error ? <div className="sftp-pane-error">
        <div className="flex min-w-0 max-w-md flex-col gap-2">
          <InlineError message={activeTab.error}/>
          <LocalNetworkHelp errorCode={activeTab.connectionErrorCode}/>
        </div>
        <Button variant="outline" size="sm" disabled={activeTab.loading} onClick={handleRefresh}>{activeTab.connectionLost ? '重新连接' : '重试'}</Button>
      </div> : activeTab.loading ? <div className="sftp-pane-loading" aria-busy="true">
        {activeTab.connecting ? <div className="sftp-connection-status" role="status">
          <Loading inline />
          <span>{connectionPrompt}<small>{server.name}</small></span>
        </div> : <Loading />}
      </div> : view === 'list' ? renderListView() : renderTreeView()}

      {store.dragSession && store.dropTarget?.pane === pane && (() => {
            const action = dropAction(store.dragSession, store.dropTarget, Boolean(store.dropTarget.copyModifier));
            const destinationType = store.dropTarget.kind === 'folder' || store.dropTarget.kind === 'tree'
                ? '放入文件夹'
                : store.dropTarget.kind === 'current'
                    ? '放入当前文件夹'
                    : '放入目录';
            return (<div className="sftp-drop-status" role="status" aria-live="polite">
            <span className="sftp-drop-status-action">
              {action === 'move' ? <FolderInput size={14}/> : <Copy size={14}/>}
              {action === 'move' ? '移动' : '复制'}
            </span>
            <span>{store.dragSession.entries.length} 项 · {destinationType}</span>
            <strong title={`${store.dropTarget.serverName}:${store.dropTarget.destDir}`}>
              {store.dropTarget.serverName}:{store.dropTarget.destDir}
            </strong>
          </div>);
        })()}

      {!store.dragSession && externalVisual?.target.pane === pane && (<div className="sftp-drop-status" role="status" aria-live="polite">
          <span className="sftp-drop-status-action"><Copy size={14}/>复制</span>
            <span>{externalVisual.count > 0 ? `${externalVisual.count} 项 · ` : ''}{externalVisual.target.kind === 'current' ? '放入当前文件夹' : '放入文件夹'}</span>
          <strong title={`${externalVisual.target.serverName}:${externalVisual.target.destDir}`}>
            {externalVisual.target.serverName}:{externalVisual.target.destDir}
          </strong>
        </div>)}



      {ctx && (<SftpContextMenu x={ctx.x} y={ctx.y} items={ctx.entry ? fileMenuItems(ctx.entry) : blankMenuItems()} onClose={() => setCtx(null)}/>)}
    </div>);
}

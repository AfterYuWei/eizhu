import { registerTerminalActions } from '@/lib/terminalActions';
import { TerminalFind } from './TerminalFind';
import { Button } from '@/components/ui/button';
import { AiIcon } from '@/lib/serverIcons';
import { ConnectionPicker } from './ConnectionPicker';
import { useCallback,useEffect,useMemo,useRef,useState,type CSSProperties } from 'react';
import { useTerminal } from '@/hooks/useTerminal';
import { useSessionChannel } from '@/hooks/useSessionChannel';
import { useSessionStore } from '@/store/session';
import { useWorkspaceViewStore } from '@/store/workspaceView';
import { useProfileStore } from '@/store/profile';
import { useHistoryStore } from '@/store/history';
import { DEFAULT_DESKTOP_TERMINAL_FONT_SIZE,useSettingsStore,useResolvedTheme,} from '@/store/settings';
import { resolveTerminalThemeId } from '@/lib/terminalThemes';
import { sessionApi } from '@/api/session';
import { ConnectionDialog } from '@/components/ConnectionDialog';
import { useCompletion } from '@/hooks/useCompletion';
import { CompletionPanel } from '@/components/Terminal/CompletionPanel';
import { AuthPromptDialog } from '@/components/Terminal/AuthPromptDialog';
import type { AuthenticationRequestPayload,CompleteResponsePayload,ConnectionLogEntry,ConnectionStatePayload,CwdPayload,DetectedIconPayload,DisconnectPayload,ErrorPayload,MetaPayload,SessionMessage,} from '@/types/sessionMessage';
import type { SessionApiError } from '@/types/session';
type ChannelStatus = 'connecting' | 'connected' | 'disconnected';
interface TerminalPaneProps {
    tab: {
        id: string;
        profileId: string;
        profileName: string;
        sessionId: string | null;
        status: 'connecting' | 'connected' | 'disconnected' | 'error' | 'reconnecting';
        host?: string;
        port?: number;
        username?: string;
        errorReason?: string;
        errorMessage?: string;
        reconnectAttempt?: number;
        nextRetryAt?: number;
        hostKeyFingerprint?: string;
        knownHostKeyFingerprint?: string;
    };
    isActive: boolean;
    isVisible?: boolean;
    onAskAi?: (tabId: string, text: string) => void;
}
export function TerminalPane({ tab, isActive, isVisible = isActive, onAskAi }: TerminalPaneProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const pickerInputRef = useRef<HTMLInputElement>(null);
    const { updateTabStatus, updateTabTarget, updateTabCwd, updateTabLatency, markTabError, markTabReconnecting, clearTabError, closeTab, clearTabHostKeyPrompt, } = useSessionStore();
    const { profiles, updateDetectedIcon } = useProfileStore();
    const { fontSize, fontFamily, fontFamilyCN, terminalTheme, terminalLogHighlight, terminalPopupMenu, setFontSize, } = useSettingsStore();
    const effectiveFontSize = fontSize;
    // 默认字体大小（用于显示相对变化）
    const DEFAULT_FONT_SIZE = DEFAULT_DESKTOP_TERMINAL_FONT_SIZE;
    // 'default' 终端主题跟随应用深浅色（浅色切 one-light），显式选择的主题固定
    const resolvedAppTheme = useResolvedTheme();
    const effectiveTerminalTheme = resolveTerminalThemeId(terminalTheme, resolvedAppTheme);
    const [showDialog, setShowDialog] = useState(false);
    const [connectionError, setConnectionError] = useState('');
    const [connectionErrorCode, setConnectionErrorCode] = useState('');
    const [findOpen, setFindOpen] = useState(false);
    const [hasSelection, setHasSelection] = useState(false);
    const [dialogStatus, setDialogStatus] = useState<'connecting' | 'connected' | 'error' | 'reconnecting' | 'hostkey'>('connecting');
    const [localStage, setLocalStage] = useState('submitting');
    const [backendStage, setBackendStage] = useState('');
    const [localLogs, setLocalLogs] = useState<ConnectionLogEntry[]>([]);
    const [backendLogs, setBackendLogs] = useState<ConnectionLogEntry[]>([]);
    const [hostKeyPrompt, setHostKeyPrompt] = useState<{
        requestId?: string;
        current?: string;
        known?: string;
    }>({});
    const [authRequest, setAuthRequest] = useState<AuthenticationRequestPayload>();
    const [fontSizeHint, setFontSizeHint] = useState<{
        show: boolean;
        size: number;
    }>({
        show: false,
        size: effectiveFontSize,
    });
    const hasSpecificError = useRef(false);
    const fontSizeHintTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const terminalFitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const channelStatusRef = useRef<ChannelStatus>('connecting');
    const sendInputRef = useRef<(data: string) => void>(() => { });
    const sendResizeRef = useRef<(cols: number, rows: number) => void>(() => { });
    const handleDataRef = useRef<(data: string) => boolean>(() => false);
    const handleCompleteResponseRef = useRef<(payload: CompleteResponsePayload) => void>(() => { });
    const handleOutputDataRef = useRef<(data: string) => void>(() => { });
    const isReconnectingRef = useRef(false);
    const reconnectRequestPendingRef = useRef(false);
    const connectionCancelledRef = useRef(false);
    const cancellationPendingRef = useRef(false);
    const connectionAttemptRef = useRef(0);
    const cwd = useSessionStore((state) => state.tabs.find((item) => item.id === tab.id)?.cwd);
    const cwdRef = useRef(cwd);
    useEffect(() => {
        cwdRef.current = cwd;
    }, [cwd]);
    const getCwd = useCallback(() => cwdRef.current, []);
    const beginLocalConnection = useCallback((message: string) => {
        setShowDialog(true);
        setDialogStatus('connecting');
        setConnectionError('');
        setConnectionErrorCode('');
        setLocalStage('submitting');
        setBackendStage('');
        setBackendLogs([]);
        setHostKeyPrompt({});
        setLocalLogs([
            {
                at: Date.now(),
                level: 'info',
                stage: 'submitting',
                message,
            },
        ]);
        hasSpecificError.current = false;
    }, []);
    const effectiveStage = backendStage || localStage || 'submitting';
    const connectionLogs = useMemo(() => [...localLogs, ...backendLogs].sort((a, b) => a.at - b.at), [backendLogs, localLogs]);
    const handleFontSizeChange = useCallback((delta: number) => {
        const newSize = Math.min(32, Math.max(8, effectiveFontSize + delta));
        setFontSize(newSize);
        // 显示字体大小提示
        if (fontSizeHintTimeoutRef.current) {
            clearTimeout(fontSizeHintTimeoutRef.current);
        }
        setFontSizeHint({ show: true, size: newSize });
        fontSizeHintTimeoutRef.current = setTimeout(() => {
            setFontSizeHint({ show: false, size: newSize });
        }, 1500);
    }, [effectiveFontSize, setFontSize]);
    // Last size reported to the backend. Skipping duplicate reports avoids
    // flooding the WS during font load / fit retries, where xterm fires
    // onResize multiple times with the same dimensions.
    const lastReportedSizeRef = useRef<{
        cols: number;
        rows: number;
    } | null>(null);
    const handleTerminalResize = useCallback((cols: number, rows: number) => {
        if (cols <= 0 || rows <= 0)
            return;
        if (!tab.sessionId || channelStatusRef.current !== 'connected')
            return;
        const last = lastReportedSizeRef.current;
        if (last && last.cols === cols && last.rows === rows)
            return;
        lastReportedSizeRef.current = { cols, rows };
        sendResizeRef.current(cols, rows);
    }, [tab.sessionId]);
    const { write, writeln, clear, reset, fit, getSize, getTerminal } = useTerminal({
        containerRef,
        fontSize: effectiveFontSize,
        fontFamily,
        fontFamilyCN,
        terminalTheme: effectiveTerminalTheme,
        logHighlight: terminalLogHighlight,
        onData: (data) => {
            if (useWorkspaceViewStore.getState().activePage !== 'terminal' || useSessionStore.getState().activeTabId !== tab.id || !tab.sessionId)
                return;
            if (tab.sessionId && tab.status === 'connected' && channelStatusRef.current === 'connected') {
                const consumed = handleDataRef.current(data);
                if (!consumed)
                    sendInputRef.current(data);
            }
        },
        onFontSizeChange: handleFontSizeChange,
        onResize: handleTerminalResize,
    });
    useEffect(() => {
        const terminal = getTerminal();
        if (!terminal || !onAskAi || !isActive || tab.status !== 'connected') return;
        const updateSelection = () => setHasSelection(Boolean(terminal.getSelection().trim()));
        updateSelection();
        const listener = terminal.onSelectionChange(updateSelection);
        return () => listener.dispose();
    }, [getTerminal, isActive, onAskAi, tab.status, tab.sessionId]);
    const resetReconnectState = useCallback(() => {
        isReconnectingRef.current = false;
        reconnectRequestPendingRef.current = false;
    }, []);
    const reconnectNow = useCallback(async () => {
        if (reconnectRequestPendingRef.current || cancellationPendingRef.current)
            return;
        const attempt = ++connectionAttemptRef.current;
        connectionCancelledRef.current = false;
        reconnectRequestPendingRef.current = true;
        isReconnectingRef.current = true;
        beginLocalConnection('正在恢复远程会话');
        updateTabStatus(tab.id, 'connecting');
        try {
            const { cols, rows } = getSize();
            const currentSessionId = useSessionStore.getState().tabs
                .find((candidate) => candidate.id === tab.id)?.sessionId;
            const response = currentSessionId
                ? await sessionApi.reconnect(currentSessionId)
                : await sessionApi.create({ profile_id: tab.profileId, cols, rows,
                    ...(tab.host !== undefined && tab.port !== undefined
                        ? { expected_target: { host: tab.host, port: tab.port } } : {}),
                });
            if (attempt !== connectionAttemptRef.current) {
                try {
                    await sessionApi.close(response.session_id);
                } catch (cause) {
                    console.error('Failed to release a cancelled session:', cause);
                }
                return;
            }
            // Same-ID readiness events can arrive before this RPC response.
            if (response.session_id !== currentSessionId)
                updateTabStatus(tab.id, 'connecting', response.session_id);
            reconnectRequestPendingRef.current = false;
        }
        catch (cause) {
            if (attempt !== connectionAttemptRef.current) return;
            resetReconnectState();
            const error = cause as SessionApiError;
            const message = error?.error?.message || '无法恢复远程会话';
            markTabError(tab.id, error?.error?.code || tab.errorReason || 'unknown', message);
            setConnectionError(message);
            setConnectionErrorCode(error?.error?.code || '');
            setDialogStatus('error');
        }
    }, [
        beginLocalConnection,
        getSize,
        markTabError,
        resetReconnectState,
        tab.errorReason,
        tab.id,
        tab.profileId,
        tab.host,
        tab.port,
        updateTabStatus,
    ]);
    useEffect(() => registerTerminalActions(tab.id, {
        selection: () => getTerminal()?.getSelection() ?? '',
        focus: () => { if (tab.profileId)
            getTerminal()?.focus();
        else
            pickerInputRef.current?.focus(); },
        reconnect: reconnectNow,
        search: () => setFindOpen(true),
        safeMultiline: () => !!getTerminal()?.modes.bracketedPasteMode,
        insert: (content, execute = false) => {
            if (tab.status !== 'connected')
                throw new Error('终端尚未连接');
            const terminal = getTerminal();
            if (!terminal)
                throw new Error('终端尚未就绪');
            if (/[\r\n]/.test(content) && !terminal.modes.bracketedPasteMode)
                throw new Error('远端尚未启用安全的多行粘贴，请使用复制入口');
            if (execute) {
                const text = content.replace(/\r?\n/g, '\r');
                const payload = terminal.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~\r` : `${text}\r`;
                terminal.input(payload, true);
            }
            else
                terminal.paste(content);
            terminal.focus();
        },
    }), [tab.id, tab.profileId, tab.status, getTerminal, reconnectNow]);
    const currentHostKeyFingerprint = hostKeyPrompt.current;
    const handleCancel = useCallback(async () => {
        if (cancellationPendingRef.current) return;
        cancellationPendingRef.current = true;
        connectionCancelledRef.current = true;
        connectionAttemptRef.current++;
        resetReconnectState();
        setAuthRequest(undefined);
        setHostKeyPrompt({});
        setShowDialog(false);
        try {
            await closeTab(tab.id);
        } catch (cause) {
            const error = cause as SessionApiError;
            const code = error?.error?.code || 'cancel_failed';
            const message = error?.error?.message || '取消连接失败，请重试';
            markTabError(tab.id, code, message);
            setConnectionError(message);
            setConnectionErrorCode(code);
            setDialogStatus('error');
            setShowDialog(true);
        } finally {
            cancellationPendingRef.current = false;
        }
    }, [closeTab, markTabError, resetReconnectState, tab.id]);
    const decideHostKey = useCallback(async (decision: 'trust_once' | 'trust_permanently' | 'reject') => {
        if (!tab.sessionId || !currentHostKeyFingerprint)
            return;
        try {
            await sessionApi.decideHostKey(hostKeyPrompt.requestId ?? tab.sessionId, currentHostKeyFingerprint, decision);
            if (connectionCancelledRef.current) return;
            clearTabHostKeyPrompt(tab.id);
            setHostKeyPrompt({});
            if (decision === 'reject') {
                await handleCancel();
                return;
            }
            setDialogStatus('connecting');
            setConnectionError('');
        }
        catch (err) {
            if (connectionCancelledRef.current) return;
            const apiErr = err as SessionApiError;
            setConnectionError(apiErr?.error?.message || '无法继续连接到服务器');
            setConnectionErrorCode(apiErr?.error?.code || '');
            setDialogStatus('error');
        }
    }, [clearTabHostKeyPrompt, currentHostKeyFingerprint, handleCancel, hostKeyPrompt.requestId, tab.id, tab.sessionId]);
    const handleSessionMessage = useCallback((msg: SessionMessage) => {
        if (connectionCancelledRef.current) return;
        const current = useSessionStore.getState().tabs.find((item) => item.id === tab.id);
        if (!current || current.sessionId !== tab.sessionId || current.profileId !== tab.profileId) return;
        switch (msg.type) {
            case 'output':
                if (msg.data) {
                    handleOutputDataRef.current(msg.data);
                    return write(msg.data);
                }
                break;
            case 'connection_state': {
                const payload = msg.payload as ConnectionStatePayload;
                if (payload.session_id !== tab.sessionId) return;
                if (payload.target) updateTabTarget(tab.id, payload.session_id, payload.target);
                if (payload?.stage)
                    setBackendStage(payload.stage);
                if (payload?.logs)
                    setBackendLogs(payload.logs);
                if (payload?.error)
                    setConnectionError(payload.error);
                if (payload?.error_code)
                    setConnectionErrorCode(payload.error_code);
                if (payload?.status !== 'error' && (payload?.waiting_for_host_key || payload?.stage === 'hostkey_confirm')) {
                    setHostKeyPrompt({
                        requestId: payload.host_key_request_id,
                        current: payload.host_key_fingerprint,
                        known: payload.known_host_key_fingerprint,
                    });
                    setDialogStatus('hostkey');
                    setShowDialog(true);
                    setConnectionError('');
                }
                else if (payload?.status === 'error') {
                    if (payload.error_code === 'PROFILE_CHANGED') void useProfileStore.getState().fetchProfiles();
                    hasSpecificError.current = true;
                    resetReconnectState();
                    setDialogStatus('error');
                    setShowDialog(true);
                    updateTabStatus(tab.id, 'disconnected');
                }
                else if (payload?.status === 'reconnecting') {
                    isReconnectingRef.current = true;
                    markTabReconnecting(tab.id, payload.retry_attempt || 1, payload.next_retry_at || Date.now());
                    setDialogStatus('reconnecting');
                    setShowDialog(true);
                }
                else if (payload?.status === 'connecting') {
                    setDialogStatus('connecting');
                    if (payload.stage === 'preparing') {
                        if (isReconnectingRef.current) setLocalLogs([]);
                        setConnectionError('');
                        setConnectionErrorCode('');
                    }
                }
                break;
            }
            case 'metadata': {
                const meta = msg.payload as MetaPayload;
                if (meta.session_id !== tab.sessionId || meta.profile_id !== tab.profileId) return;
                updateTabTarget(tab.id, meta.session_id, meta);
                updateTabStatus(tab.id, 'connected', meta.session_id);
                resetReconnectState();
                clearTabError(tab.id);
                clearTabHostKeyPrompt(tab.id);
                hasSpecificError.current = false;
                setConnectionError('');
                setConnectionErrorCode('');
                setBackendStage('ready');
                setDialogStatus('connected');
                // The session was created with the default 80x24 PTY (the real
                // terminal size is only known after mount). Push the actual size
                // once the shell is confirmed ready, after fonts have settled, so
                // vim/htop and friends render at the correct dimensions even if
                // the earlier resize raced with shell startup.
                lastReportedSizeRef.current = null;
                if (terminalFitTimeoutRef.current !== null) clearTimeout(terminalFitTimeoutRef.current);
                terminalFitTimeoutRef.current = setTimeout(() => {
                    terminalFitTimeoutRef.current = null;
                    fit();
                }, 100);
                break;
            }
            case 'cwd': {
                const payload = msg.payload as CwdPayload;
                if (payload?.path)
                    updateTabCwd(tab.id, payload.path);
                break;
            }
            case 'detected_icon': {
                const payload = msg.payload as DetectedIconPayload;
                if (tab.profileId && payload?.icon) {
                    void updateDetectedIcon(tab.profileId, payload.icon);
                }
                break;
            }
            case 'complete_response': {
                const payload = msg.payload as CompleteResponsePayload;
                if (payload)
                    handleCompleteResponseRef.current(payload);
                break;
            }
            case 'auth_request_closed': {
                const payload = msg.payload as {
                    request_id?: string;
                };
                setAuthRequest((current) => current?.request_id === payload?.request_id ? undefined : current);
                break;
            }
            case 'auth_request': {
                const payload = msg.payload as AuthenticationRequestPayload;
                if (payload?.request_id) {
                    setAuthRequest(payload);
                    setShowDialog(false);
                }
                break;
            }
            case 'exit':
                resetReconnectState();
                updateTabStatus(tab.id, 'disconnected');
                writeln('\r\n\x1b[33m[会话已结束]\x1b[0m');
                break;
            case 'disconnect': {
                const payload = msg.payload as DisconnectPayload;
                const message = payload?.message || '连接已断开';
                hasSpecificError.current = true;
                setConnectionError(message);
                setDialogStatus('reconnecting');
                setShowDialog(true);
                writeln(`\r\n\x1b[31m[连接已断开: ${message}]\x1b[0m`);
                markTabReconnecting(tab.id, 1, Date.now() + 1000);
                break;
            }
            case 'error': {
                const payload = msg.payload as ErrorPayload;
                hasSpecificError.current = true;
                setConnectionError(payload.message);
                setConnectionErrorCode(payload.code);
                setDialogStatus('error');
                setShowDialog(true);
                updateTabStatus(tab.id, 'disconnected');
                break;
            }
        }
    }, [
        clearTabError,
        clearTabHostKeyPrompt,
        fit,
        markTabReconnecting,
        tab.id,
        tab.profileId,
        tab.sessionId,
        resetReconnectState,
        updateTabCwd,
        updateDetectedIcon,
        updateTabStatus,
        updateTabTarget,
        write,
        writeln,
    ]);
    const { status: channelStatus, latency, sendInput, sendResize, sendComplete } = useSessionChannel({
        sessionId: tab.sessionId || '',
        onMessage: handleSessionMessage,
        onOpen: () => {
            // Live events remain queued until onOpen and the initial replay finish,
            // so this clears only the previous session, never the new login banner.
            reset();
            clear();
            // fit() reports the resulting size through onResize, which forwards
            // it to the backend. Delayed slightly so the container has settled.
            if (terminalFitTimeoutRef.current !== null) clearTimeout(terminalFitTimeoutRef.current);
            terminalFitTimeoutRef.current = setTimeout(() => {
                terminalFitTimeoutRef.current = null;
                fit();
            }, 50);
        },
        onClose: () => {
            if (connectionCancelledRef.current) return;
            if (channelStatusRef.current === 'connected' && !hasSpecificError.current && !isReconnectingRef.current) {
                hasSpecificError.current = true;
                setConnectionError('连接已断开');
                setDialogStatus('reconnecting');
                setShowDialog(true);
                writeln('\r\n\x1b[31m[连接已断开]\x1b[0m');
                markTabReconnecting(tab.id, 1, Date.now() + 1000);
            }
        },
        onError: () => {
            if (connectionCancelledRef.current) return;
            if (!hasSpecificError.current) {
                setConnectionError('无法连接到服务器');
            }
        },
    });
    const { popup, handleData, reset: resetCompletion, handleCompleteResponse, handleOutputData, hoverSelect, clickSelect, expandDirectory, } = useCompletion({
        getTerminal,
        sendInput,
        sendComplete,
        getCwd,
        enabled: terminalPopupMenu,
        profileId: tab.profileId,
        tabId: tab.id,
        connectionKey: `${tab.sessionId ?? ''}:${tab.status}`,
    });
    useEffect(() => {
        if (tab.profileId)
            void useHistoryStore.getState().load(tab.profileId).catch(() => { });
    }, [tab.profileId]);
    useEffect(() => {
        channelStatusRef.current = channelStatus;
        sendInputRef.current = sendInput;
        sendResizeRef.current = sendResize;
        handleDataRef.current = handleData;
        handleCompleteResponseRef.current = handleCompleteResponse;
        handleOutputDataRef.current = handleOutputData;
    }, [channelStatus, handleCompleteResponse, handleData, handleOutputData, sendInput, sendResize]);
    useEffect(() => {
        if (channelStatus === 'disconnected')
            resetCompletion();
    }, [channelStatus, resetCompletion]);
    useEffect(() => {
        if (latency !== null) {
            updateTabLatency(tab.id, latency);
        }
    }, [latency, tab.id, updateTabLatency]);
    useEffect(() => {
        if (tab.status === 'connecting' && !tab.sessionId && localLogs.length === 0 && backendLogs.length === 0) {
            beginLocalConnection('已发起连接请求，正在创建连接会话');
            return;
        }
        if (tab.status === 'connecting') {
            setShowDialog(true);
            if (!currentHostKeyFingerprint) {
                setDialogStatus('connecting');
            }
            setConnectionError('');
            hasSpecificError.current = false;
        }
    }, [backendLogs.length, beginLocalConnection, currentHostKeyFingerprint, localLogs.length, tab.sessionId, tab.status]);
    useEffect(() => {
        if (tab.hostKeyFingerprint) {
            setHostKeyPrompt({
                current: tab.hostKeyFingerprint,
                known: tab.knownHostKeyFingerprint,
            });
            setShowDialog(true);
            setDialogStatus('hostkey');
        }
    }, [tab.hostKeyFingerprint, tab.knownHostKeyFingerprint]);
    useEffect(() => {
        if (tab.status === 'error') {
            setShowDialog(true);
            setDialogStatus('error');
            setConnectionError(tab.errorMessage || '无法连接到服务器');
            setConnectionErrorCode(tab.errorReason || '');
        }
    }, [tab.errorMessage, tab.errorReason, tab.status]);
    useEffect(() => {
        if (channelStatus === 'disconnected' && tab.status === 'connecting' && tab.sessionId && !hasSpecificError.current) {
            setConnectionError('无法连接到服务器');
            setDialogStatus('error');
        }
    }, [channelStatus, tab.sessionId, tab.status]);
    // When the tab becomes active, immediately re-fit and report the size —
    // the container was zero-sized while hidden, so the backend may still
    // hold stale dimensions. Container resizes (sidebar collapse, window
    // drag, panel split) are debounced; fit() reports the size via onResize.
    useEffect(() => {
        if (!isVisible)
            return;
        fit();
        // 行列数没变时 fit 不触发重绘，切回可见窗格也要刷新整个视口。
        const terminal = getTerminal();
        terminal?.refresh(0, terminal.rows - 1);
        let observerTimer: ReturnType<typeof setTimeout> | null = null;
        const observer = new ResizeObserver(() => {
            if (observerTimer)
                clearTimeout(observerTimer);
            observerTimer = setTimeout(() => {
                observerTimer = null;
                fit();
            }, 100);
        });
        if (containerRef.current)
            observer.observe(containerRef.current);
        return () => {
            observer.disconnect();
            if (observerTimer)
                clearTimeout(observerTimer);
        };
    }, [fit, getTerminal, isVisible]);
    useEffect(() => { if (isActive && tab.profileId && tab.sessionId && !document.activeElement?.closest('[role="tablist"]'))
        getTerminal()?.focus(); }, [isActive, getTerminal, tab.profileId, tab.sessionId]);
    useEffect(() => {
        if (dialogStatus !== 'connected') return;
        const timer = setTimeout(() => setShowDialog(false), 500);
        return () => clearTimeout(timer);
    }, [dialogStatus]);
    useEffect(() => () => {
        if (terminalFitTimeoutRef.current !== null) {
            clearTimeout(terminalFitTimeoutRef.current);
            terminalFitTimeoutRef.current = null;
        }
    }, [tab.sessionId]);
    useEffect(() => {
        return () => {
            if (fontSizeHintTimeoutRef.current !== null) {
                clearTimeout(fontSizeHintTimeoutRef.current);
                fontSizeHintTimeoutRef.current = null;
            }
        };
    }, []);
    const profileIcon = profiles.find((item) => item.id === tab.profileId)?.icon;
    return (<div className="terminal-pane-root relative flex h-full w-full flex-col" style={{
            background: 'var(--term-bg)',
        } as CSSProperties}>
      {!tab.profileId && <ConnectionPicker tabId={tab.id} isActive={isActive} inputRef={pickerInputRef}/>}
      {findOpen && <TerminalFind getTerminal={getTerminal} onClose={() => { setFindOpen(false); getTerminal()?.focus(); }}/>}
      <div ref={containerRef} className="term-host relative min-h-0 flex-1">
        {false}
      </div>
      {hasSelection && onAskAi && isActive && !findOpen && !showDialog && tab.status === 'connected' && (
        <Button className="terminal-ask-ai" variant="outline" size="sm" onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            const terminal = getTerminal();
            const text = terminal?.getSelection();
            if (!text?.trim()) return;
            onAskAi(tab.id, text);
            terminal?.clearSelection();
          }}><AiIcon size={14} />交给 AI 分析</Button>
      )}

      {false}

      <CompletionPanel popup={popup} getTerminal={getTerminal} containerRef={containerRef} onHoverItem={hoverSelect} onClickItem={clickSelect} onExpandDir={expandDirectory}/>

      {/* 字体大小悬浮提示 */}
      {fontSizeHint.show && (<div style={{
                position: 'absolute',
                top: 12,
                right: 12,
                padding: '6px 12px',
                background: 'var(--bg-panel)',
                border: 0,
                borderRadius: 6,
                boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                fontFamily: 'ui-sans-serif, system-ui',
                fontSize: 12,
                color: 'var(--fg)',
                zIndex: 50,
                opacity: fontSizeHint.show ? 1 : 0,
                transition: 'opacity 0.15s ease',
            }}>
          <span style={{ fontWeight: 600 }}>{fontSizeHint.size}px</span>
          <span style={{ color: 'var(--fg-4)', marginLeft: 8 }}>
            {fontSizeHint.size === DEFAULT_FONT_SIZE
                ? '默认'
                : `${fontSizeHint.size > DEFAULT_FONT_SIZE ? '+' : ''}${fontSizeHint.size - DEFAULT_FONT_SIZE}`}
          </span>
        </div>)}

      <ConnectionDialog open={showDialog} onOpenChange={(open) => {
            if (!open && dialogStatus !== 'connected') void handleCancel();
            else setShowDialog(open);
        }} profileName={tab.profileName} host={tab.host || '未知'} port={tab.port || 22} username={tab.username || 'root'} icon={profileIcon} status={dialogStatus} currentStage={effectiveStage} logs={connectionLogs} errorMessage={connectionError} errorCode={connectionErrorCode} onCancel={handleCancel} reconnectAttempt={tab.reconnectAttempt} nextRetryAt={tab.nextRetryAt} onReconnectNow={reconnectNow} hostKeyFingerprint={hostKeyPrompt.current || tab.hostKeyFingerprint} knownHostKeyFingerprint={hostKeyPrompt.known || tab.knownHostKeyFingerprint} onHostKeyDecision={decideHostKey}/>
      <AuthPromptDialog request={authRequest} onCancel={handleCancel} onSubmit={(responses) => {
            if (!authRequest)
                return;
            void sessionApi.respondAuth(authRequest.request_id, responses).then(() => {
                if (connectionCancelledRef.current) return;
                setAuthRequest(undefined);
                setShowDialog(true);
            }).catch((error: SessionApiError) => {
                if (connectionCancelledRef.current) return;
                setConnectionError(error?.error?.message || '提交认证信息失败');
                setDialogStatus('error');
                setAuthRequest(undefined);
                setShowDialog(true);
            });
        }}/>
    </div>);
}

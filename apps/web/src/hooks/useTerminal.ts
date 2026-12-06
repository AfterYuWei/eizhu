import { useEffect,useRef,useCallback } from 'react';
import { Terminal,type IBufferRange,type IMarker } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { getTerminalTheme } from '@/lib/terminalThemes';
import { TerminalHighlighting } from '@/lib/terminalHighlighting';
import { openExternal } from '@/lib/desktop';
import { writeClipboardText,readClipboardText } from '@/lib/clipboard';
import { toast } from 'sonner';
/**
 * Normalize line endings for paste. xterm.js converts \n to \r (Enter key),
 * so Windows-style \r\n becomes \r\r — two Enters — producing a blank line
 * between every pasted line. Normalize \r\n → \n (and standalone \r → \n)
 * so the terminal emits a single \r per line regardless of the source.
 */
function normalizePasteLineEndings(text: string): string {
    return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}
interface UseTerminalOptions {
    containerRef: React.RefObject<HTMLDivElement | null>;
    fontSize?: number;
    fontFamily?: string;
    fontFamilyCN?: string;
    terminalTheme?: string;
    logHighlight?: boolean;
    onData?: (data: string) => void;
    onFontSizeChange?: (delta: number) => void; // Ctrl+滚轮缩放时调用，delta 为 ±1
    onResize?: (cols: number, rows: number) => void; // 终端尺寸变化时调用（字体变化、容器resize）
}
// 终端内链接仅在 Ctrl + 左键单击时通过系统默认浏览器打开。
const openLink = (event: MouseEvent, uri: string) => {
    if (!event.ctrlKey || event.button !== 0)
        return;
    if (/^https?:\/\//i.test(uri)) {
        void openExternal(uri).catch(() => { });
    }
};
export function useTerminal(options: UseTerminalOptions) {
    const { containerRef, fontSize = 14, fontFamily, fontFamilyCN, terminalTheme = 'default', logHighlight = false, onData, onFontSizeChange, onResize } = options;
    const terminalRef = useRef<Terminal | null>(null);
    const fitAddonRef = useRef<FitAddon | null>(null);
    const fontScrollAnchorRef = useRef<{ marker: IMarker; viewportY: number; frame: number } | null>(null);
    const highlightingRef = useRef<TerminalHighlighting | null>(null);
    const onDataRef = useRef(onData);
    const onFontSizeChangeRef = useRef(onFontSizeChange);
    const onResizeRef = useRef(onResize);
    // Build combined font-family string (EN first, then CN fallback)
    const buildFontFamily = useCallback(() => {
        const en = fontFamily || "'JetBrains Mono'";
        const cn = fontFamilyCN || "'Noto Sans SC'";
        return `${en}, ${cn}, ui-monospace, monospace`;
    }, [fontFamily, fontFamilyCN]);
    useEffect(() => {
        onDataRef.current = onData;
    });
    useEffect(() => {
        onFontSizeChangeRef.current = onFontSizeChange;
    }, [onFontSizeChange]);
    useEffect(() => {
        onResizeRef.current = onResize;
    }, [onResize]);
    // Create terminal once per container
    useEffect(() => {
        if (!containerRef.current)
            return;
        const terminal = new Terminal({
            fontSize,
            fontFamily: buildFontFamily(),
            theme: getTerminalTheme(terminalTheme),
            allowProposedApi: true,
            // We handle right-click copy/paste ourselves (Termius-style), so disable
            // xterm's built-in right-click word selection (defaults to true on macOS).
            rightClickSelectsWord: false,
            // Remote TUIs enable mouse reporting, which disables normal xterm
            // selection. Preserve their mouse controls while allowing macOS users to
            // hold Option and drag to force a local selection. Windows/Linux already
            // use Shift+drag for the same xterm behavior.
            macOptionClickForcesSelection: true,
            cursorBlink: true,
            scrollback: 10000,
            // xterm 6 uses this width for both the ruler and scrollbar geometry.
            overviewRuler: { width: 8 },
            linkHandler: {
                // 仅对 OSC 8 超链接生效；普通 URL 由下方 WebLinksAddon 的 handler 处理
                activate: openLink,
                hover: () => {
                    terminal.element?.classList.add('xterm-cursor-pointer');
                },
                leave: () => {
                    terminal.element?.classList.remove('xterm-cursor-pointer');
                },
            },
        });
        const fitAddon = new FitAddon();
        // 必须显式传 handler：默认实现会 window.open() 开空白窗口再改 location.href，
        // 在 Electron 中该空白窗口(about:blank)会被主进程 setWindowOpenHandler deny，
        // 导致链接无法打开。
        const webLinksAddon = new WebLinksAddon(openLink);
        const unicode11Addon = new Unicode11Addon();
        terminal.loadAddon(fitAddon);
        terminal.loadAddon(webLinksAddon);
        terminal.loadAddon(unicode11Addon);
        // Enable Unicode 11 character width for better CJK and emoji rendering
        terminal.unicode.activeVersion = '11';
        terminal.open(containerRef.current);
        const highlighting = new TerminalHighlighting({ theme: terminalTheme, logs: logHighlight });
        terminal.loadAddon(highlighting);
        highlightingRef.current = highlighting;
        // 尝试加载 WebGL 渲染器以提升高频更新性能（如进度条、实时日志）
        // 如果 WebGL 不可用，会自动回退到 Canvas 渲染器
        try {
            const webglAddon = new WebglAddon();
            terminal.loadAddon(webglAddon);
            // 监听 WebGL 上下文丢失（如 GPU 驱动崩溃、资源紧张）
            webglAddon.onContextLoss(() => {
                webglAddon.dispose();
                toast.warning('终端渲染降级', {
                    description: 'WebGL 加速已失效，已切换到 Canvas 渲染器',
                    duration: 8000,
                });
            });
        }
        catch {
            // WebGL 不支持（如无 GPU、驱动问题、虚拟机环境）
            toast.warning('终端渲染降级', {
                description: '当前环境不支持 WebGL，已使用 Canvas 渲染器',
                duration: 8000,
            });
        }
        fitAddon.fit();
        terminalRef.current = terminal;
        fitAddonRef.current = fitAddon;
        // Use ref so the callback is always current without re-creating the terminal
        terminal.onData((data) => onDataRef.current?.(data));
        // Forward xterm's own resize events (fired after fit()/terminal.resize)
        // so the parent can push the new size to the backend immediately.
        terminal.onResize(({ cols, rows }) => onResizeRef.current?.(cols, rows));
        // 键盘复制/粘贴（VS Code / Termius 语义）。TUI 程序（claude code、opencode
        // 等）开启鼠标上报后拖拽无法选区、Ctrl+C 被拦截为中断；而 Ctrl+V 只会向
        // PTY 发送 0x16，远端程序读不到本地剪贴板（OSC 52 读取 xterm 也不支持），
        // 因此粘贴必须由终端代读剪贴板写入。返回 false 阻止 xterm 把按键发往 PTY。
        const isMacPlatform = /mac/i.test(navigator.userAgent);
        terminal.attachCustomKeyEventHandler((event) => {
            if (event.type !== 'keydown' || !terminal.element)
                return true;
            const modifier = isMacPlatform ? event.metaKey : event.ctrlKey && !event.altKey;
            const key = event.key.toLowerCase();
            if (!modifier || key !== 'v' && key !== 'c')
                return true;
            // 粘贴：Ctrl+V / Ctrl+Shift+V（mac 为 Cmd+V），统一由终端写入剪贴板内容。
            if (key === 'v') {
                // 返回 false 只跳过 xterm 按键处理，仍需取消系统默认粘贴以免重复写入。
                event.preventDefault();
                event.stopPropagation();
                readClipboardText()
                    .then((clip) => {
                    if (clip)
                        terminal.paste(normalizePasteLineEndings(clip));
                })
                    .catch(() => { });
                return false;
            }
            // 复制：Ctrl+C / Cmd+C 仅在已有选区时接管为复制，无选区仍发送 ^C 中断。
            if (!event.shiftKey && terminal.hasSelection()) {
                const selection = terminal.getSelection();
                if (selection) {
                    void writeClipboardText(selection).catch(() => { });
                    return false;
                }
            }
            return true;
        });
        // Termius-style text selection and copy/paste:
        // - Drag to select (no auto-copy on release).
        // - Left-click on an existing selection copies it; left-click outside cancels.
        // - Right-click on an existing selection copies it and pastes into the shell.
        // - Right-click anywhere else pastes from the clipboard.
        //
        // xterm.js clears the selection inside its own mousedown handler (bubble
        // phase, registered on terminal.element during open()). We attach our
        // mousedown listener in the capture phase so it runs first, letting us
        // snapshot the selection before it gets cleared. We then do geometry-based
        // hit testing to tell "click on the selection" apart from "click outside".
        const terminalElement = terminal.element ?? containerRef.current;
        // Convert a mouse event into 0-based [column, bufferRow] cell coordinates.
        const getBufferCell = (event: MouseEvent): [
            number,
            number
        ] | undefined => {
            const screenEl = (terminal.element?.querySelector('.xterm-screen') as HTMLElement | null) ?? terminal.element;
            if (!screenEl)
                return undefined;
            const rect = screenEl.getBoundingClientRect();
            const cellWidth = rect.width / terminal.cols;
            const cellHeight = rect.height / terminal.rows;
            if (cellWidth <= 0 || cellHeight <= 0)
                return undefined;
            const style = window.getComputedStyle(screenEl);
            const leftPad = parseFloat(style.paddingLeft) || 0;
            const topPad = parseFloat(style.paddingTop) || 0;
            const cellX = Math.min(Math.max(Math.floor((event.clientX - rect.left - leftPad) / cellWidth), 0), terminal.cols - 1);
            const cellY = Math.min(Math.max(Math.floor((event.clientY - rect.top - topPad) / cellHeight), 0), terminal.rows - 1);
            return [cellX, cellY + terminal.buffer.active.viewportY];
        };
        // getSelectionPosition() returns selectionStart/End (a.k.a.
        // finalSelectionStart/End), which are 0-based buffer coordinates — the
        // IBufferCellPosition type claims 1-based, but the implementation is
        // actually 0-based (coords are decremented in _getMouseBufferCoords).
        // Normalize into 0-based [startX, startY, endX, endY] with start before end.
        const rangeToCells = (range: IBufferRange): [
            number,
            number,
            number,
            number
        ] => {
            const sx = range.start.x;
            const sy = range.start.y;
            const ex = range.end.x;
            const ey = range.end.y;
            if (ey < sy || (ey === sy && ex < sx))
                return [ex, ey, sx, sy];
            return [sx, sy, ex, ey];
        };
        // Test whether a 0-based buffer cell lies within a normalized selection range.
        const isCellInSelection = (cellX: number, cellY: number, startX: number, startY: number, endX: number, endY: number): boolean => {
            return (cellY > startY && cellY < endY) ||
                (startY === endY && cellY === startY && cellX >= startX && cellX < endX) ||
                (startY < endY && cellY === endY && cellX < endX) ||
                (startY < endY && cellY === startY && cellX >= startX);
        };
        let downX = 0;
        let downY = 0;
        let selectionOnDown = '';
        let selectionRangeOnDown: [
            number,
            number,
            number,
            number
        ] | undefined;
        const handleMouseDown = (event: MouseEvent) => {
            // Capture phase: runs before xterm.js clears the selection on a left click.
            if (event.button !== 0)
                return;
            downX = event.clientX;
            downY = event.clientY;
            const text = terminal.getSelection();
            const pos = terminal.getSelectionPosition();
            if (text && pos) {
                selectionOnDown = text;
                selectionRangeOnDown = rangeToCells(pos);
            }
            else {
                selectionOnDown = '';
                selectionRangeOnDown = undefined;
            }
        };
        const handleMouseUp = (event: MouseEvent) => {
            if (event.button !== 0)
                return;
            const dx = event.clientX - downX;
            const dy = event.clientY - downY;
            const wasClick = Math.sqrt(dx * dx + dy * dy) <= 5;
            const text = selectionOnDown;
            const range = selectionRangeOnDown;
            selectionOnDown = '';
            selectionRangeOnDown = undefined;
            // A drag created/extended a selection — keep it, no auto-copy on release.
            if (!wasClick)
                return;
            // Left-click on the existing selection -> copy. xterm.js already cleared
            // the highlight on mousedown, so there is nothing to clear here.
            if (text && range) {
                const cell = getBufferCell(event);
                if (cell) {
                    const [sx, sy, ex, ey] = range;
                    if (isCellInSelection(cell[0], cell[1], sx, sy, ex, ey)) {
                        void writeClipboardText(text).catch(() => { });
                    }
                }
            }
        };
        const handleContextMenu = (event: MouseEvent) => {
            // Take over right-click: suppress the native menu and xterm's own
            // right-click handler (which moves its hidden textarea and would, on
            // macOS, select the word under the cursor).
            event.preventDefault();
            event.stopImmediatePropagation();
            const text = terminal.getSelection();
            const pos = terminal.getSelectionPosition();
            const cell = getBufferCell(event);
            let inside = false;
            if (text && pos && cell) {
                const [sx, sy, ex, ey] = rangeToCells(pos);
                inside = isCellInSelection(cell[0], cell[1], sx, sy, ex, ey);
            }
            if (inside && text) {
                // Right-click on the selection: copy it and paste into the command line.
                void writeClipboardText(text).catch(() => { });
                // terminal.paste() automatically wraps with \x1b[200~...\x1b[201~ when
                // bracketed paste mode is enabled (the shell enables it and xterm.js
                // receives \x1b[?2004h), and sends raw text when it's not. This avoids
                // sending bracketed paste markers to shells that don't understand them.
                terminal.paste(normalizePasteLineEndings(text));
                terminal.clearSelection();
                return;
            }
            // Right-click elsewhere: drop any stale highlight, then paste.
            terminal.clearSelection();
            readClipboardText().then((clip) => {
                if (clip) {
                    terminal.paste(normalizePasteLineEndings(clip));
                }
            }).catch(() => { });
        };
        {
            terminalElement?.addEventListener('mousedown', handleMouseDown, true);
            terminalElement?.addEventListener('mouseup', handleMouseUp);
            terminalElement?.addEventListener('contextmenu', handleContextMenu, true);
        }
        // 在捕获阶段接管 Ctrl+滚轮，赶在 xterm 的滚动和鼠标上报之前。
        const handleWheel = (event: WheelEvent) => {
            if (!event.ctrlKey)
                return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.deltaY !== 0)
                onFontSizeChangeRef.current?.(event.deltaY > 0 ? -1 : 1);
        };
        terminalElement?.addEventListener('wheel', handleWheel, { capture: true, passive: false });
        // Debounce window resize: dragging the window edge fires dozens of
        // events per second; only the final size matters. onResize is forwarded
        // via terminal.onResize above, so fit() alone is enough here.
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;
        const handleResize = () => {
            if (resizeTimer)
                clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                resizeTimer = null;
                fitAddon.fit();
            }, 100);
        };
        window.addEventListener('resize', handleResize);
        return () => {
            if (resizeTimer)
                clearTimeout(resizeTimer);
            window.removeEventListener('resize', handleResize);
            terminalElement?.removeEventListener('mousedown', handleMouseDown, true);
            terminalElement?.removeEventListener('mouseup', handleMouseUp);
            terminalElement?.removeEventListener('contextmenu', handleContextMenu, true);
            terminalElement?.removeEventListener('wheel', handleWheel, true);
            const anchor = fontScrollAnchorRef.current;
            if (anchor) {
                window.cancelAnimationFrame(anchor.frame);
                anchor.marker.dispose();
                fontScrollAnchorRef.current = null;
            }
            terminal.dispose();
            highlightingRef.current = null;
            terminalRef.current = null;
            fitAddonRef.current = null;
        };
        // Terminal construction is intentionally tied only to the container.
        // Font and theme changes are applied by the effects below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [containerRef]);
    // Update font settings without recreating terminal
    useEffect(() => {
        const terminal = terminalRef.current;
        if (!terminal)
            return;
        const family = buildFontFamily();
        const updateFontAndFit = (updateFont: () => void) => {
            const buffer = terminal.buffer.active;
            const pending = fontScrollAnchorRef.current;
            if (pending)
                window.cancelAnimationFrame(pending.frame);
            // 用标记跟踪首个可见行，字体变化导致换行时也能找到原位置。
            const viewingHistory = buffer.type === 'normal' && buffer.viewportY < buffer.baseY;
            const keepPending = pending && !pending.marker.isDisposed && buffer.type === 'normal' && pending.viewportY === buffer.viewportY;
            const marker = keepPending ? pending.marker : viewingHistory
                ? terminal.registerMarker(buffer.viewportY - buffer.baseY - buffer.cursorY) : null;
            if (pending && !keepPending)
                pending.marker.dispose();
            fontScrollAnchorRef.current = null;
            updateFont();
            fitAddonRef.current?.fit();
            if (!marker)
                return;
            const viewportY = buffer.viewportY;
            // 等滚动条同步新行高。期间若用户滚动过，保留用户选中的位置。
            const frame = window.requestAnimationFrame(() => {
                fontScrollAnchorRef.current = null;
                if (!marker.isDisposed && terminal.buffer.active === buffer && buffer.viewportY === viewportY) {
                    // xterm 按滚动条的像素偏移计算相对位移。先同步到顶部，再定位标记行。
                    terminal.scrollLines(-buffer.length);
                    terminal.scrollToLine(marker.line);
                }
                marker.dispose();
            });
            fontScrollAnchorRef.current = { marker, viewportY, frame };
        };
        updateFontAndFit(() => {
            terminal.options.fontSize = fontSize;
            terminal.options.fontFamily = family;
        });
        // 字体变化后通知父组件新的终端尺寸
        onResizeRef.current?.(terminal.cols, terminal.rows);
        let cancelled = false;
        const refreshFontMetrics = () => {
            if (cancelled)
                return;
            // fit() reuses cached character metrics, and xterm ignores unchanged
            // options. Equivalent CSS whitespace forces a public-API remeasure
            // without changing the user's font size or resizing the buffer first.
            updateFontAndFit(() => {
                terminal.options.fontFamily = `${family} `;
                terminal.options.fontFamily = family;
                terminal.clearTextureAtlas();
            });
            terminal.refresh(0, terminal.rows - 1);
            onResizeRef.current?.(terminal.cols, terminal.rows);
        };
        // fonts.ready can already be resolved before the terminal first uses its
        // font. Explicitly load both weights before correcting metrics and glyphs.
        void Promise.all([
            document.fonts.load(`${fontSize}px ${family}`, 'W中'),
            document.fonts.load(`bold ${fontSize}px ${family}`, 'W中'),
        ]).then(refreshFontMetrics, () => {
            if (cancelled)
                return;
            refreshFontMetrics();
            toast.warning('终端字体加载失败，已使用备用字体');
        });
        return () => { cancelled = true; };
    }, [fontSize, fontFamily, fontFamilyCN, buildFontFamily]);
    // Update terminal theme without recreating terminal
    useEffect(() => {
        const terminal = terminalRef.current;
        if (!terminal)
            return;
        terminal.options.theme = getTerminalTheme(terminalTheme);
    }, [terminalTheme]);
    useEffect(() => {
        highlightingRef.current?.update({ theme: terminalTheme, logs: logHighlight });
    }, [terminalTheme, logHighlight]);
    const write = useCallback((data: string) => {
        return new Promise<void>((resolve) => { const terminal=terminalRef.current; if(terminal)terminal.write(data,resolve);else resolve() });
    }, []);
    const writeln = useCallback((data: string) => {
        terminalRef.current?.writeln(data);
    }, []);
    const clear = useCallback(() => {
        highlightingRef.current?.reset();
        terminalRef.current?.clear();
    }, []);
    const reset = useCallback(() => {
        highlightingRef.current?.reset();
        terminalRef.current?.reset();
    }, []);
    const fit = useCallback(() => {
        fitAddonRef.current?.fit();
        // Report the size after fit. terminal.onResize normally covers this,
        // but fit() on a zero-size / hidden container is a silent no-op and
        // font loading can leave stale measurements — reporting explicitly
        // guarantees the backend converges to the real size.
        const terminal = terminalRef.current;
        if (terminal) {
            onResizeRef.current?.(terminal.cols, terminal.rows);
        }
    }, []);
    const getSize = useCallback(() => {
        const terminal = terminalRef.current;
        if (!terminal)
            return { cols: 80, rows: 24 };
        return { cols: terminal.cols, rows: terminal.rows };
    }, []);
    // 暴露 terminal 实例供补全等外部逻辑读取 buffer/光标
    const getTerminal = useCallback(() => terminalRef.current, []);
    return {
        write,
        writeln,
        clear,
        reset,
        fit,
        getSize,
        getTerminal,
    };
}

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useBrowserStore, clampSplit, MIN_BROWSER_PX, MIN_TERMINAL_PX } from '../../store/browserStore';
import { useAppStore } from '../../store/appStore';
import { BrowserView } from './BrowserView';
import '../RelayPanes.css';

/**
 * Main card content: the terminals alone, the browser alone, or both side by
 * side with a draggable divider. Terminals stay mounted (and keep their size,
 * so xterm never refits to zero) while the browser covers them.
 */
export function BrowserWorkspace({ children }: { children: ReactNode }) {
  const open = useBrowserStore((s) => s.open);
  const layout = useBrowserStore((s) => s.layout);
  const splitPx = useBrowserStore((s) => s.splitPx);
  const setSplitPx = useBrowserStore((s) => s.setSplitPx);
  const gridLayout = useAppStore((s) => s.gridMode ? s.gridLayout : null);
  const gridTerminalCount = useAppStore((s) => s.gridTerminalIds.length);
  const extraBrowserChrome = useBrowserStore((s) =>
    (s.bookmarks.length ? 30 : 0) +
    (s.tabs.find((tab) => tab.id === s.activeTabId)?.notice ? 32 : 0) +
    (s.pickingTabId && s.pickingTabId === s.activeTabId ? 32 : 0));

  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [stackRatio, setStackRatio] = useState(0.45);
  const [resizing, setResizing] = useState(false);
  const dragRef = useRef<{ position: number; size: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const split = open && layout === 'split';
  const covered = open && !split;
  // Side rails can leave less space than the two horizontal minimums. Stack
  // only that split, without rewriting the user's saved layout or width.
  const stacked = split && size.width > 0 && size.width < MIN_TERMINAL_PX + MIN_BROWSER_PX + 7;
  const availableHeight = Math.max(0, size.height - 7);
  const [layoutRows, layoutCols] = (gridLayout ?? '1x1').split('x').map(Number);
  const gridRows = Math.max(layoutRows, Math.ceil(gridTerminalCount / layoutCols));
  // Match the grid's 84px toolbar, 14px padding, 6px gaps and 96px row floor.
  // Taller grids scroll their rows instead of squeezing terminal bodies away.
  const terminalMinimum = gridLayout ? 84 + 14 + gridRows * 96 + (gridRows - 1) * 6 : 132;
  const browserMinimum = 176 + (size.width <= 280 ? 31 : 0) + extraBrowserChrome;
  const maxStackTerminal = Math.round(availableHeight - Math.min(browserMinimum, availableHeight * 0.5));
  const minStackTerminal = Math.min(maxStackTerminal, Math.round(Math.min(terminalMinimum, availableHeight * 0.6)));
  const clampStack = (px: number) => Math.round(Math.max(minStackTerminal, Math.min(maxStackTerminal, px)));
  const terminalPx = stacked
    ? clampStack(availableHeight * stackRatio)
    : size.width ? clampSplit(splitPx, size.width - 7) : splitPx;

  useEffect(() => {
    dragRef.current = null;
    setResizing(false);
  }, [stacked]);

  // Covered terminals must not keep keyboard focus or be tabbable.
  const terminalsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = terminalsRef.current;
    if (!el) return;
    el.inert = covered;
    if (covered && el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }, [covered]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { position: stacked ? e.clientY : e.clientX, size: terminalPx };
    // Hides the native page (see BrowserView) so it can't swallow the drag.
    setResizing(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = dragRef.current;
    if (!start) return;
    const px = start.size + ((stacked ? e.clientY : e.clientX) - start.position);
    if (stacked) setStackRatio(availableHeight ? clampStack(px) / availableHeight : 0.45);
    else setSplitPx(px, size.width - 7);
  };
  const endDrag = () => {
    dragRef.current = null;
    setResizing(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 96 : 24;
    const decrease = stacked ? 'ArrowUp' : 'ArrowLeft';
    const increase = stacked ? 'ArrowDown' : 'ArrowRight';
    if (e.key !== decrease && e.key !== increase) return;
    const px = terminalPx + (e.key === decrease ? -step : step);
    if (stacked) setStackRatio(availableHeight ? clampStack(px) / availableHeight : 0.45);
    else setSplitPx(px, size.width - 7);
    e.preventDefault();
  };

  return (
    <div ref={containerRef} className={`relay-browser-workspace relative flex-1 min-h-0 min-w-0 flex ${stacked ? 'flex-col' : ''}`} data-stacked={stacked || undefined}>
      {/* Full-width browser covers the terminals instead of re-laying them
          out, so their PTYs are never resized just by opening the browser. */}
      <div
        ref={terminalsRef}
        className={split ? 'shrink-0 min-w-0 min-h-0' : 'flex-1 min-w-0 h-full'}
        style={split ? stacked ? { height: terminalPx, width: '100%' } : { width: terminalPx, height: '100%' } : undefined}
        aria-hidden={covered || undefined}
      >
        {children}
      </div>

      {split && (
        <div
          role="separator"
          aria-orientation={stacked ? 'horizontal' : 'vertical'}
          aria-label="Resize terminal and browser"
          aria-valuenow={terminalPx}
          aria-valuemin={stacked ? minStackTerminal : MIN_TERMINAL_PX}
          aria-valuemax={stacked ? maxStackTerminal : size.width ? Math.max(MIN_TERMINAL_PX, size.width - MIN_BROWSER_PX - 7) : undefined}
          aria-valuetext={`${terminalPx} pixels ${stacked ? 'high' : 'wide'}`}
          tabIndex={0}
          title={stacked ? 'Drag or use Up and Down to resize' : 'Drag or use Left and Right to resize'}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={onKeyDown}
          className={`relay-pane-splitter ${stacked ? 'relay-pane-splitter-stacked' : ''} ${resizing ? 'is-resizing' : ''}`}
          data-testid="browser-split-handle"
        >
          <span aria-hidden />
        </div>
      )}

      {open && (
        <div className={split ? 'relative flex-1 min-w-0 min-h-0' : 'absolute left-0 top-0 w-full h-full z-10'}>
          <BrowserView resizing={resizing} />
          {resizing && (
            <div className={`relay-pane-resize-overlay absolute inset-0 z-10 flex items-center justify-center ${stacked ? 'cursor-row-resize' : 'cursor-col-resize'}`}>
              <span className="relay-pane-size">
                {terminalPx} px <span aria-hidden>·</span> {Math.max(0, Math.round((stacked ? size.height : size.width) - terminalPx - 7))} px
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

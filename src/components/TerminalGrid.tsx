import { useEffect, useLayoutEffect, useRef, useState, memo, useCallback, useMemo, forwardRef } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence } from 'framer-motion';
import { X, Maximize2, Minimize2, Plus, Layers, Pin } from 'lucide-react';
import { useTerminalStore } from '../store/terminalStore';
import { focusTerminalInput } from '../lib/terminalFocus';
import { useAppStore, GridLayout } from '../store/appStore';
import { TerminalView } from './TerminalView';
import { setDragData, getDragData, isTerminalDrag } from '../utils/dragDrop';
import { computeGridNavTarget } from '../lib/gridNav';
import { computeEmptyCellCount } from '../lib/gridEmptyCells';
import { BrandIcon } from './BrandIcon';
import './RelayPanes.css';

// Grid layout configurations
const GRID_CONFIGS: Record<GridLayout, { cols: number; rows: number }> = {
  '1x1': { cols: 1, rows: 1 },
  '1x2': { cols: 2, rows: 1 },
  '2x1': { cols: 1, rows: 2 },
  '2x2': { cols: 2, rows: 2 },
  '1x3': { cols: 3, rows: 1 },
  '3x1': { cols: 1, rows: 3 },
  '2x3': { cols: 3, rows: 2 },
  '3x2': { cols: 2, rows: 3 },
  '2x4': { cols: 4, rows: 2 },
  '4x2': { cols: 2, rows: 4 },
};

/**
 * A miniature schematic of the actual grid layout, so the picker's icon
 * always matches the layout it applies. Replaces the earlier scheme where
 * '2x2' rendered a 3x3 lucide icon and '2x3'/'2x4' shared the same icon.
 */
function LayoutIcon({ rows, cols, size = 14 }: { rows: number; cols: number; size?: number }) {
  const cellW = 24 / cols;
  const cellH = 24 / rows;
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push(
        <rect
          key={`${r}-${c}`}
          x={c * cellW + 1.5}
          y={r * cellH + 1.5}
          width={cellW - 3}
          height={cellH - 3}
          rx="1"
          fill="currentColor"
        />
      );
    }
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      {cells}
    </svg>
  );
}

const LAYOUT_OPTIONS: { layout: GridLayout; label: string }[] = [
  { layout: '1x1', label: 'Single' },
  { layout: '1x2', label: '2 Columns' },
  { layout: '2x1', label: '2 Rows' },
  { layout: '2x2', label: '2x2 Grid' },
  { layout: '2x3', label: '2x3 Grid' },
  { layout: '2x4', label: '2x4 Grid' },
];

interface TerminalCellProps {
  terminalId: string;
  index: number;
  isFocused: boolean;
  onFocus: () => void;
  onRemove: () => void;
  onMaximize: () => void;
}

const TerminalCell = memo(function TerminalCell({ terminalId, index, isFocused, onFocus, onRemove, onMaximize }: TerminalCellProps) {
  const { terminals } = useTerminalStore();
  const { swapGridPositions, replaceInGrid, removeFromGrid } = useAppStore();
  const pinnedTabIds = useAppStore((s) => s.pinnedTabIds);
  const isPinned = pinnedTabIds.includes(terminalId);
  const [dropOver, setDropOver] = useState(false);
  const terminal = terminals.get(terminalId);

  // Grid cells hold onto ids that may become stale: a right-click restart
  // gives a terminal a new id, and app restart repopulates terminals with
  // fresh ids. Auto-prune those stale entries once the terminals map has
  // actually been populated (guards against pruning during first mount
  // before session restore lands). Without this, cells rendered forever
  // as "Terminal not found".
  useEffect(() => {
    if (!terminal && terminals.size > 0) {
      removeFromGrid(terminalId);
    }
  }, [terminal, terminals.size, terminalId, removeFromGrid]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (isTerminalDrag(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    }
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (isTerminalDrag(e)) {
      e.preventDefault();
      setDropOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    // Only clear if leaving the cell entirely
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDropOver(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDropOver(false);
    const payload = getDragData(e);
    if (!payload || payload.terminalId === terminalId) return;

    if (payload.source === 'grid' && payload.sourceIndex !== undefined) {
      swapGridPositions(payload.sourceIndex, index);
    } else {
      replaceInGrid(index, payload.terminalId);
    }
  }, [terminalId, index, swapGridPositions, replaceInGrid]);

  if (!terminal) {
    return (
      <div className="h-full flex items-center justify-center bg-bg-secondary border border-border rounded-md">
        <p className="text-text-tertiary text-[12px]">Terminal not found</p>
      </div>
    );
  }

  return (
    <div
      draggable
      onDragStart={(e) => {
        setDragData(e, { terminalId, source: 'grid', sourceIndex: index });
      }}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`relay-terminal-cell relative h-full min-w-0 min-h-0 flex flex-col overflow-hidden transition-colors ${
        dropOver
          ? 'ring-2 ring-accent-primary bg-accent-primary/5'
          : isFocused
            ? 'ring-1 ring-inset ring-accent-primary'
            : 'ring-1 ring-inset ring-seam'
      }`}
      onClick={onFocus}
    >
      {/* Drop overlay */}
      {dropOver && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-accent-primary/10 border-2 border-dashed border-accent-primary/40 rounded pointer-events-none">
          <span className="text-accent-primary text-[11px] font-medium">Drop to swap</span>
        </div>
      )}

      {/* Cell Header - sketch: pin + name + status dot + maximize + close */}
      <div className={`relay-terminal-cell-header flex items-center justify-between px-3 h-7 border-b gap-2 ${
        isFocused ? 'bg-fill-active border-seam-strong' : 'bg-elevation-1 border-seam'
      }`}>
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {isPinned && (
            <Pin size={10} strokeWidth={2} className="text-accent-primary flex-shrink-0" />
          )}
          <span className="opacity-70 flex-shrink-0 flex items-center" title={`Agent: ${terminal.config.agent}`}>
            <BrandIcon kind={terminal.config.agent} size={12} />
          </span>
          <span className={`text-[11px] truncate font-medium cursor-grab ${
            isFocused ? 'text-text-primary' : 'text-text-secondary'
          }`}>
            {terminal.config.nickname || terminal.config.label}
          </span>
          {terminal.sessionContext?.title && terminal.sessionContext.title !== (terminal.config.nickname || terminal.config.label) && (
            <span className="text-[11px] text-text-secondary truncate" title={terminal.sessionContext.title}>
              {'\u00b7'} {terminal.sessionContext.title}
            </span>
          )}
          {/* Status dot - pulses when running (matches sketch's cell head) */}
          <span
            className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${
              terminal.config.status === 'Running'
                ? 'bg-success'
                : terminal.config.status === 'Idle'
                ? 'bg-warning'
                : terminal.config.status === 'Error'
                ? 'bg-error'
                : 'bg-text-tertiary'
            }`}
            title={terminal.config.status}
          />
        </div>
        <div className="flex items-center gap-0.5 flex-shrink-0">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onMaximize();
            }}
            className="p-0.5 rounded hover:bg-fill-hover text-text-tertiary hover:text-text-secondary transition-colors"
            title="Maximize"
            aria-label="Maximize terminal"
          >
            <Maximize2 size={10} />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="p-0.5 rounded hover:bg-red-500/10 text-text-tertiary hover:text-red-400 transition-colors"
            title="Remove from grid"
            aria-label="Remove terminal from grid"
          >
            <X size={10} />
          </button>
        </div>
      </div>

      {/* Terminal Content */}
      <div className="flex-1 overflow-hidden">
        <TerminalView terminalId={terminalId} />
      </div>
    </div>
  );
});

/* forwardRef is load-bearing here, not ceremony: the empty cells render inside
 * AnimatePresence mode="popLayout", which measures each child through
 * PopChild's ref before pulling it out of flow. A plain function component
 * swallows that ref, so the pop-out never gets its measured size and React
 * warns on every layout change. Same reason ToastCard forwards its ref. */
const AddTerminalCell = forwardRef<HTMLDivElement>(function AddTerminalCell(_props, ref) {
  const { terminals } = useTerminalStore();
  const { gridTerminalIds, openNewTerminalModal, addToGrid } = useAppStore();
  const [showPicker, setShowPicker] = useState(false);
  const [dropOver, setDropOver] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const [pickerPosition, setPickerPosition] = useState({ left: 0, top: 0 });

  // Keyboard: focus the first choice when the picker opens.
  useLayoutEffect(() => {
    if (!showPicker) return;
    const place = () => {
      const anchor = addButtonRef.current?.getBoundingClientRect();
      const popup = pickerRef.current?.getBoundingClientRect();
      if (!anchor || !popup) return;
      setPickerPosition({
        left: Math.max(12, Math.min(window.innerWidth - popup.width - 12, anchor.left + (anchor.width - popup.width) / 2)),
        top: Math.max(12, Math.min(window.innerHeight - popup.height - 12, anchor.top + (anchor.height - popup.height) / 2)),
      });
    };
    place();
    pickerRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [showPicker]);

  const closePicker = () => {
    setShowPicker(false);
    addButtonRef.current?.focus();
  };

  const availableTerminals = useMemo(() =>
    Array.from(terminals.values())
      .filter(t => !gridTerminalIds.includes(t.config.id)),
    [terminals, gridTerminalIds]
  );

  return (
    <div
      ref={ref}
      className={`relay-grid-empty-cell h-full min-w-0 min-h-0 flex flex-col items-center justify-center transition-colors group relative ${
        dropOver
          ? 'ring-2 ring-accent-primary bg-accent-primary/5'
          : 'ring-1 ring-inset ring-seam hover:bg-fill-hover'
      }`}
      onDragOver={(e) => {
        if (isTerminalDrag(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }
      }}
      onDragEnter={(e) => {
        if (isTerminalDrag(e)) {
          e.preventDefault();
          setDropOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDropOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDropOver(false);
        const payload = getDragData(e);
        if (payload && !gridTerminalIds.includes(payload.terminalId)) {
          addToGrid(payload.terminalId);
        }
      }}
    >
      <button
        ref={addButtonRef}
        type="button"
        aria-label="Add a terminal to the grid"
        aria-expanded={showPicker}
        onClick={() => setShowPicker(true)}
        className="relay-grid-add absolute inset-0 flex flex-col items-center justify-center"
      >
        {dropOver ? (
          <span className="text-accent-primary text-[11px] font-medium">Drop here</span>
        ) : (
          <>
            <span className="relay-grid-add-icon" aria-hidden>
              <svg width="42" height="38" viewBox="0 0 42 38" fill="none">
                <rect x="3.5" y="3.5" width="31" height="25" rx="6" stroke="currentColor" />
                <path d="M4 11h30M10 7.5h1m3 0h1m-5 9 4 3-4 3m8 0h5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="32" cy="28" r="8" className="relay-grid-add-disc" />
                <path d="M32 24.5v7m-3.5-3.5h7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            </span>
            <span className="relay-grid-add-label">Add terminal</span>
            <span className="relay-grid-add-hint">Choose a session</span>
          </>
        )}
      </button>

      {/* Terminal Picker Dropdown */}
        {showPicker && createPortal(
          <>
            <div
              className="fixed inset-0 z-40"
              data-browser-overlay
              onClick={(e) => {
                e.stopPropagation();
                closePicker();
              }}
            />
            <div
              ref={pickerRef}
              className="relay-grid-picker fixed z-50 material-popover rounded-lg p-2"
              style={pickerPosition}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  closePicker();
                } else if (e.key === 'Tab') {
                  const buttons = pickerRef.current?.querySelectorAll<HTMLButtonElement>('button');
                  if (!buttons?.length) return;
                  const target = e.shiftKey ? buttons[buttons.length - 1] : buttons[0];
                  const edge = e.shiftKey ? buttons[0] : buttons[buttons.length - 1];
                  if (document.activeElement === edge) { e.preventDefault(); target.focus(); }
                }
              }}
            >
              <p className="text-text-tertiary text-[11px] px-2 py-1 mb-1">Add to this grid</p>
              {availableTerminals.length > 0 ? (
                <div className="max-h-48 overflow-y-auto space-y-0.5">
                  {availableTerminals.map((t) => (
                    <button
                      key={t.config.id}
                      onClick={() => {
                        addToGrid(t.config.id);
                        setShowPicker(false);
                      }}
                      className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-fill-hover text-left"
                    >
                      <span className="opacity-70 flex-shrink-0 flex items-center">
                        <BrandIcon kind={t.config.agent} size={12} />
                      </span>
                      <span className="text-text-primary text-[12px] truncate">
                        {t.config.nickname || t.config.label}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-text-tertiary text-[11px] px-2 py-2">No available terminals</p>
              )}
              <div className="border-t border-border mt-2 pt-2">
                <button
                  onClick={() => {
                    openNewTerminalModal();
                    setShowPicker(false);
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent-primary/10 text-accent-primary text-[12px]"
                >
                  <Plus size={14} />
                  New terminal
                </button>
              </div>
            </div>
          </>, document.body
        )}
    </div>
  );
});

export function TerminalGrid() {
  const {
    gridTerminalIds,
    gridLayout,
    gridFocusedIndex,
    setGridFocusedIndex,
    removeFromGrid,
    setGridLayout,
    setGridMode,
    setGridTerminals,
    openNewTerminalModal,
  } = useAppStore();
  const { terminals, setActiveTerminal } = useTerminalStore();
  const containerRef = useRef<HTMLDivElement>(null);

  const allTerminalIds = useMemo(() => Array.from(terminals.keys()), [terminals]);
  const canAddAll = allTerminalIds.length > 0 && (
    allTerminalIds.length !== gridTerminalIds.length ||
    allTerminalIds.some((id, i) => gridTerminalIds[i] !== id)
  );

  const handleAddAll = useCallback(() => {
    setGridTerminals(allTerminalIds);
  }, [allTerminalIds, setGridTerminals]);

  const config = GRID_CONFIGS[gridLayout];
  const emptyCells = computeEmptyCellCount({
    layoutCols: config.cols,
    layoutRows: config.rows,
    filledCount: gridTerminalIds.length,
  });

  // Move real keyboard focus to a pane's terminal so the user can type right
  // after navigating, without clicking.
  const focusPaneTerminal = useCallback((id: string | undefined) => {
    if (!id) return;
    requestAnimationFrame(() => {
      focusTerminalInput(id);
    });
  }, []);

  // Grid focus lived only in appStore.gridFocusedIndex, while every contextual
  // panel - the Inspector's Changes tab, the file tree, the title-bar git chip
  // - reads terminalStore.activeTerminalId. Moving between panes therefore
  // left them all pinned to whichever tab was last clicked (#71). Mirror the
  // focused pane into the active terminal from one place, so clicks, Alt
  // navigation, pane swaps and removals all stay in sync. Keyed on the focused
  // pane's terminal id, not the index, so appending a freshly created terminal
  // to the grid does not steal "active" back from it.
  const focusedTerminalId = gridFocusedIndex === null ? null : gridTerminalIds[gridFocusedIndex] ?? null;
  useEffect(() => {
    if (!focusedTerminalId) return;
    if (useTerminalStore.getState().activeTerminalId === focusedTerminalId) return;
    setActiveTerminal(focusedTerminalId);
  }, [focusedTerminalId, setActiveTerminal]);

  // Spatial pane navigation, gated behind Alt. The old handler hijacked BARE
  // arrow keys whenever a pane was focused, so they were double-handled - the
  // PTY received them (shell history / cursor / vim) AND the grid moved focus.
  // Alt frees bare arrows for the terminal; capture phase + stopImmediate-
  // Propagation keep Alt+Arrow / Alt+1-8 from also reaching xterm.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ids = gridTerminalIds;
      const target = computeGridNavTarget(e, gridFocusedIndex, config.cols, ids.length);
      if (target === null) return; // not ours - pass through to the focused terminal

      // Consume so Alt+Arrow / Alt+1-8 never also reach xterm.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (target !== gridFocusedIndex) {
        setGridFocusedIndex(target);
        focusPaneTerminal(ids[target]);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [gridFocusedIndex, config, gridTerminalIds, setGridFocusedIndex, focusPaneTerminal]);

  const handleMaximize = useCallback((terminalId: string) => {
    setActiveTerminal(terminalId);
    setGridMode(false);
  }, [setActiveTerminal, setGridMode]);

  return (
    <div className="relay-grid relative h-full min-h-0 flex flex-col">
      {/* Grid Toolbar */}
      <div className="relay-grid-toolbar grid-toolbar shrink-0">
        <div className="relay-pane-heading">
          <span className="relay-pane-heading-icon"><LayoutIcon rows={2} cols={2} size={14} /></span>
          <span className="relay-pane-heading-label">Grid</span>
          <span className="relay-pane-count" title={`${gridTerminalIds.length} terminals in grid`}>{gridTerminalIds.length}</span>
          {gridTerminalIds.length > 1 && <span className="grid-nav-hint relay-grid-nav-hint">Alt + arrows</span>}
          <div className="relay-grid-heading-actions">
            <button type="button" onClick={() => openNewTerminalModal()} className="relay-pane-action relay-grid-new" title="Create a new terminal in the grid" aria-label="New terminal">
              <Plus size={13} /><span>New terminal</span>
            </button>
            <button type="button" onClick={() => setGridMode(false)} className="relay-pane-icon-button" title="Exit grid" aria-label="Exit grid">
              <Minimize2 size={14} />
            </button>
          </div>
        </div>

        <div className="relay-grid-tools">
          {/* Layout Selector */}
          <div className="relay-grid-layouts" role="group" aria-label="Grid layout">
            {LAYOUT_OPTIONS.map((option) => {
              const cfg = GRID_CONFIGS[option.layout];
              return (
                <button
                  key={option.layout}
                  onClick={() => setGridLayout(option.layout)}
                  aria-label={option.label}
                  aria-pressed={gridLayout === option.layout}
                  className="relay-grid-layout-button"
                  title={option.label}
                >
                  <LayoutIcon rows={cfg.rows} cols={cfg.cols} />
                </button>
              );
            })}
          </div>

          {/* Add All Terminals Button */}
          <button
            onClick={handleAddAll}
            disabled={!canAddAll}
            aria-label="Add all terminals to grid"
            className="relay-pane-action relay-grid-add-all"
            title={
              allTerminalIds.length === 0
                ? 'No active terminals'
                : allTerminalIds.length > 8
                  ? `Add first 8 of ${allTerminalIds.length} terminals to grid`
                  : `Add all ${allTerminalIds.length} terminals to grid`
            }
          >
            <Layers size={12} />
            <span>Add all</span>
          </button>

        </div>
      </div>

      {/* Grid Container */}
      <div
        ref={containerRef}
        className="relay-grid-cells flex-1 min-h-0 overflow-y-auto overflow-x-hidden"
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${config.cols}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${config.rows}, minmax(96px, 1fr))`,
          gridAutoRows: 'minmax(96px, 1fr)',
          gap: '6px',
        }}
      >
        <AnimatePresence mode="popLayout">
          {/* Filled terminal cells */}
          {gridTerminalIds.map((terminalId, index) => (
            <TerminalCell
              key={terminalId}
              terminalId={terminalId}
              index={index}
              isFocused={gridFocusedIndex === index}
              onFocus={() => setGridFocusedIndex(index)}
              onRemove={() => removeFromGrid(terminalId)}
              onMaximize={() => handleMaximize(terminalId)}
            />
          ))}

          {/* Empty cells for adding more terminals */}
          {Array.from({ length: emptyCells }).map((_, index) => (
            <AddTerminalCell key={`empty-${index}`} />
          ))}
        </AnimatePresence>
      </div>

    </div>
  );
}

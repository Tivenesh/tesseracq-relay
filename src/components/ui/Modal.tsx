import { useEffect, useId, useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion, MotionConfig, useIsPresent, type DragControls } from 'framer-motion';
import { X } from 'lucide-react';
import { overlayMotion, dialogMotion, stationaryMotion } from '../../lib/motionTokens';
import { RelayMotionSurface, useRelayReducedMotion } from './RelayMotion';

interface ModalProps {
  onClose: () => void;
  children: ReactNode;
  /** Header title (only rendered when `showHeader`). */
  title?: ReactNode;
  /** Accessible name for dialogs that provide their own header. */
  ariaLabel?: string;
  /** Leading header icon (only rendered when `showHeader`). */
  icon?: ReactNode;
  /** Render the standard header bar (title + close button). */
  showHeader?: boolean;
  /** How clicking the scrim dismisses the modal. Default 'click'. */
  closeOn?: 'click' | 'doubleClick' | 'none';
  /** Close on Escape. Default true. */
  closeOnEscape?: boolean;
  /** Tailwind sizing for the panel, e.g. 'w-full max-w-3xl'. */
  panelClassName?: string;
  /** Extra classes for the scrim (z-index, tint). */
  scrimClassName?: string;
  /** Opt into dragging from a caller-provided header handle. */
  dragControls?: DragControls;
}

/**
 * Open modals, innermost last. Dialogs can stack (Add API Key opens over the
 * profile editor) and every one listens on `document`, so only the top one
 * may act on Escape or trap Tab: otherwise one Escape closes both and drops
 * the lower dialog's unsaved edits, and the two focus traps fight.
 */
interface ModalEntry {
  panel: HTMLDivElement | null;
  returnFocus: HTMLElement | null;
  present: boolean;
}
const modalStack: ModalEntry[] = [];
const topModal = (presentOnly = false) => [...modalStack].reverse().find(item => !presentOnly || item.present);
const isTopModal = (entry: ModalEntry) => topModal(true) === entry;

/**
 * Shared modal shell: animated scrim + panel, optional header, Escape + scrim
 * dismissal. Collapses the backdrop/panel/animation boilerplate that each
 * dialog used to re-implement. Relies on a parent <AnimatePresence> for exit
 * animations (same as the modals it replaces).
 */
export function Modal({
  onClose,
  children,
  title,
  ariaLabel,
  icon,
  showHeader = false,
  closeOn = 'click',
  closeOnEscape = true,
  panelClassName = 'w-full max-w-lg',
  scrimClassName = 'bg-black/55 z-50',
  dragControls,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const isPresent = useIsPresent();
  const reducedMotion = useRelayReducedMotion();
  const entry = useRef<ModalEntry>({ panel: null, returnFocus: null, present: isPresent }).current;
  entry.present = isPresent;

  // Keep the original trigger across animated replacement (History -> New
  // session), while a genuinely nested dialog returns to its parent control.
  useEffect(() => {
    entry.panel = panelRef.current;
    const focused = document.activeElement as HTMLElement | null;
    const owner = [...modalStack].reverse().find(item => item.panel?.contains(focused));
    entry.returnFocus = owner && !owner.present ? owner.returnFocus : focused;
    modalStack.push(entry);
    return () => {
      const wasTop = topModal() === entry;
      // An exiting parent may outlive its replacement, or unmount before a
      // nested child. Do not leave those children with a disconnected target.
      for (const item of modalStack) {
        if (item !== entry && item.returnFocus && entry.panel?.contains(item.returnFocus)) {
          item.returnFocus = entry.returnFocus;
        }
      }
      const index = modalStack.indexOf(entry);
      if (index !== -1) modalStack.splice(index, 1);
      if (!wasTop) return;
      const parent = topModal(true);
      const target = entry.returnFocus;
      if (target?.isConnected && (!parent || parent.panel?.contains(target))) target.focus();
      else parent?.panel?.focus();
    };
  }, [entry]);

  useEffect(() => {
    if (!closeOnEscape) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTopModal(entry)) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [closeOnEscape, onClose, entry]);

  // Focus management: move focus into the dialog on open, trap Tab within it,
  // and restore focus to the trigger on close. Without this, Tab escapes behind
  // the scrim and focus is never returned - a keyboard/screen-reader trap.
  useEffect(() => {
    const panel = panelRef.current;
    const getFocusable = () =>
      panel
        ? Array.from(
            panel.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          ).filter((el) => el.offsetParent !== null)
        : [];

    const first = getFocusable()[0];
    if (first) first.focus();
    else panel?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Tab' || !panel || !isTopModal(entry)) return;
      const items = getFocusable();
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === firstEl || !panel.contains(active)) {
          e.preventDefault();
          lastEl.focus();
        }
      } else if (active === lastEl || !panel.contains(active)) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const onScrimClick = (e: MouseEvent) => {
    if (closeOn === 'click' && e.target === e.currentTarget) onClose();
  };
  const onScrimDoubleClick = (e: MouseEvent) => {
    if (closeOn === 'doubleClick' && e.target === e.currentTarget) onClose();
  };

  // Escape ancestor transforms so the fixed scrim covers the viewport.
  // Portal events still bubble through React ancestors, including TitleBar.
  const portalTarget = document.getElementById('root') ?? document.body;
  return createPortal(
    <RelayMotionSurface>
    <motion.div
      {...overlayMotion}
      ref={scrimRef}
      className={`relay-dialog-scrim fixed inset-0 flex items-center justify-center p-4 ${scrimClassName}`}
      onClick={onScrimClick}
      onDoubleClick={onScrimDoubleClick}
    >
      <motion.div
        {...(reducedMotion ? stationaryMotion : dialogMotion)}
        ref={panelRef}
        drag={dragControls ? true : false}
        dragControls={dragControls}
        dragListener={false}
        dragConstraints={scrimRef}
        dragElastic={0}
        dragMomentum={false}
        role="dialog"
        aria-modal="true"
        aria-labelledby={showHeader && title ? titleId : undefined}
        aria-label={ariaLabel}
        tabIndex={-1}
        // The scrim's target check keeps clicks inside the panel from closing it.
        className={`relay-dialog overflow-x-hidden overflow-y-auto ${panelClassName}`}
      >
        {showHeader && (
          <div className="relay-dialog-header flex shrink-0 items-center justify-between px-5 h-[52px]">
            <div className="flex items-center gap-2 min-w-0">
              {icon}
              <h2 id={titleId} className="text-text-primary text-[14px] font-semibold tracking-title truncate">{title}</h2>
            </div>
            <button
              onClick={onClose}
              aria-label="Close"
              type="button"
              className="relay-dialog-close flex items-center justify-center text-text-secondary hover:text-text-primary"
            >
              <X size={14} />
            </button>
          </div>
        )}
        <MotionConfig reducedMotion={reducedMotion ? 'always' : 'never'}>{children}</MotionConfig>
      </motion.div>
    </motion.div>
    </RelayMotionSurface>,
    portalTarget,
  );
}

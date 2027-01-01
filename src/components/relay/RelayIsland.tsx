import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { AgentKind } from '../../lib/agents';
import { BrandIcon } from '../BrandIcon';
import './RelayIsland.css';

export interface RelayIslandProps {
  tabs: { label: string; content?: ReactNode }[];
  busy?: boolean;
  from?: AgentKind;
  to?: AgentKind;
}

/** A single glass surface: navigation, contextual tray, or honest preparation. */
export function RelayIsland({ tabs, busy = false, from = 'claude', to = 'codex' }: RelayIslandProps) {
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const brand = useRef<HTMLButtonElement>(null);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const cap = useRef<HTMLDivElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const id = useId();
  const active = selected < tabs.length ? selected : 0;
  const hasTray = expanded && active > 0;

  useEffect(() => {
    if (cap.current) cap.current.inert = busy;
    if (navigation.current) navigation.current.inert = !expanded || busy;
    if (tray.current) tray.current.inert = !hasTray || busy;
  }, [busy, expanded, hasTray]);

  useEffect(() => {
    if (!hasTray) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setSelected(0);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [hasTray]);

  const moveTab = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    setSelected(next);
    tabButtons.current[next]?.focus();
  };

  return (
    <div ref={root} className="relay-island" data-expanded={expanded} data-tray={hasTray || undefined}
      data-busy={busy || undefined} onKeyDown={event => {
        if (event.key !== 'Escape' || busy || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (active > 0) { setSelected(0); tabButtons.current[0]?.focus(); }
        else { setExpanded(false); brand.current?.focus(); }
      }}>
      <div ref={cap} className="relay-island-cap" aria-hidden={busy || undefined}>
        <button ref={brand} type="button" className="relay-island-brand"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} Tesseracq Relay navigation`}
          aria-expanded={expanded} aria-controls={`${id}-navigation`}
          onClick={() => { setExpanded(value => !value); setSelected(0); }}>
          <svg viewBox="0 0 100 100" aria-hidden="true" className="relay-island-mark">
            <path fill="currentColor" d="M15 9h78l-5 18H66l-8 19H31l8-19H10zM25 54h28l-9 19h31l-5 18H10z" />
          </svg>
          <span>Tesseracq <b>Relay</b></span><ChevronDown size={13} aria-hidden="true" />
        </button>
        <div ref={navigation} id={`${id}-navigation`} role="tablist" aria-label="Relay workspace" className="relay-island-tabs"
          aria-hidden={!expanded || undefined}
          style={{ '--relay-tab-count': Math.max(1, tabs.length), '--relay-tab-index': active } as CSSProperties}>
          <span className="relay-island-selection" aria-hidden="true" />
          {tabs.map((tab, index) => <button key={tab.label} ref={node => { tabButtons.current[index] = node; }}
            type="button" role="tab" id={`${id}-tab-${index}`} aria-selected={active === index}
            aria-controls={index > 0 ? `${id}-panel-${index}` : undefined}
            tabIndex={expanded && !busy && active === index ? 0 : -1}
            onKeyDown={event => moveTab(event, index)} onClick={() => setSelected(index)}>{tab.label}</button>)}
        </div>
      </div>
      <div ref={tray} className="relay-island-tray" aria-hidden={!hasTray || busy || undefined}>
        <div className="relay-island-tray-clip">
          {tabs.map((tab, index) => index > 0 && <div key={tab.label} role="tabpanel" id={`${id}-panel-${index}`}
            aria-labelledby={`${id}-tab-${index}`} hidden={active !== index} className="relay-island-panel">
            {tab.content ?? <p className="relay-island-empty">Nothing here yet.</p>}
          </div>)}
        </div>
      </div>
      {busy && <div className="relay-island-preparing" role="status" aria-live="polite">
        <BrandIcon kind={from} size={23} /><div><span>Preparing handoff</span><i aria-hidden="true" /></div>
        <BrandIcon kind={to} size={23} />
      </div>}
    </div>
  );
}

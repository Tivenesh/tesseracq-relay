import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowRightLeft, Check, ChevronDown, LockKeyhole } from 'lucide-react';
import { allAgentSpecs, type AgentKind } from '../../lib/agents';
import { useAgentRegistryStore } from '../../store/agentRegistryStore';
import { useAppStore } from '../../store/appStore';
import { BrandIcon } from '../BrandIcon';
import './AgentRoute.css';

export interface AgentRouteProps {
  from: AgentKind;
  to: AgentKind;
  onChange: (from: AgentKind, to: AgentKind) => void;
  lockedFrom?: boolean;
  disabled?: boolean;
}

/** An editable planned route; a live session always keeps its actual origin. */
export function AgentRoute({ from, to, onChange, lockedFrom = false, disabled = false }: AgentRouteProps) {
  useAgentRegistryStore(s => s.customAgents);
  const reducedMotion = useAppStore(s => s.uiReduceMotion);
  const specs = allAgentSpecs();
  const [open, setOpen] = useState<'from' | 'to' | null>(null);
  const [active, setActive] = useState(0);
  const [above, setAbove] = useState(false);
  const [menuHeight, setMenuHeight] = useState(240);
  const [swaps, setSwaps] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const fromButton = useRef<HTMLButtonElement>(null);
  const toButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  useEffect(() => { if (disabled) setOpen(null); }, [disabled]);
  useEffect(() => { setActive(index => Math.min(index, specs.length - 1)); }, [specs.length]);
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>(`[data-active="true"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const show = (side: 'from' | 'to') => {
    if (disabled || (side === 'from' && lockedFrom)) return;
    const trigger = (side === 'from' ? fromButton : toButton).current;
    const rect = trigger?.getBoundingClientRect();
    if (rect) {
      let top = 8;
      let bottom = window.innerHeight - 8;
      for (let parent = trigger?.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (!/(auto|scroll|hidden|clip)/.test(`${style.overflow} ${style.overflowY}`)) continue;
        const bounds = parent.getBoundingClientRect();
        if (bounds.height <= 0) continue;
        top = Math.max(top, bounds.top + 8);
        bottom = Math.min(bottom, bounds.bottom - 8);
      }
      const below = bottom - rect.bottom - 8;
      const over = rect.top - top - 8;
      const opensAbove = below < 240 && over > below;
      setAbove(opensAbove);
      setMenuHeight(Math.max(42, Math.min(240, window.innerHeight * .35, opensAbove ? over : below)));
    }
    const current = side === 'from' ? from : to;
    setActive(Math.max(0, specs.findIndex(s => s.kind === current)));
    setOpen(side);
  };
  const choose = (side: 'from' | 'to', kind: AgentKind) => {
    if (disabled || (side === 'from' && lockedFrom)) return;
    // Selecting the opposite endpoint exchanges them, keeping new routes distinct.
    if (side === 'from') onChange(kind, kind === to ? from : to);
    else onChange(!lockedFrom && kind === from ? to : from, kind);
    setOpen(null);
    (side === 'from' ? fromButton : toButton).current?.focus();
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, side: 'from' | 'to') => {
    if (open === side && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
      return;
    }
    if (event.key === 'Tab') { setOpen(null); return; }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (open !== side) show(side);
      else setActive(index => event.key === 'Home' ? 0 : event.key === 'End' ? specs.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + specs.length) % specs.length);
      return;
    }
    if (open === side && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (specs[active]) choose(side, specs[active].kind);
    }
  };
  const field = (side: 'from' | 'to', value: AgentKind) => {
    const spec = specs.find(s => s.kind === value);
    const locked = side === 'from' && lockedFrom;
    const label = side === 'from' ? 'From' : 'To';
    return (
      <div className="relay-agent-route-field">
        <span id={`${id}-${side}-label`} className="relay-agent-route-label">{label}{locked ? ' · current session' : ''}</span>
        <button ref={side === 'from' ? fromButton : toButton} type="button"
          className="relay-agent-route-select" role={locked ? undefined : 'combobox'}
          aria-label={`${label} agent: ${spec?.displayName ?? value}`}
          aria-expanded={locked ? undefined : open === side}
          aria-haspopup={locked ? undefined : 'listbox'} aria-controls={open === side ? `${id}-${side}-menu` : undefined}
          aria-activedescendant={open === side ? `${id}-${side}-${active}` : undefined}
          disabled={disabled || locked} title={locked ? 'The source is the agent running this session.' : undefined}
          onClick={() => open === side ? setOpen(null) : show(side)} onKeyDown={e => onKey(e, side)}>
          <BrandIcon kind={value} size={21} />
          <span className="relay-agent-route-name">{spec?.displayName ?? `Unavailable (${value})`}</span>
          {locked ? <LockKeyhole size={12} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        </button>
        {open === side && (
          <div ref={menu} id={`${id}-${side}-menu`} role="listbox" aria-labelledby={`${id}-${side}-label`}
            className={`relay-agent-route-menu${above ? ' relay-agent-route-menu-above' : ''}`} style={{ maxHeight: menuHeight }}>
            {specs.map((option, index) => (
              <div key={option.kind} id={`${id}-${side}-${index}`} role="option" aria-selected={option.kind === value}
                data-active={index === active} className="relay-agent-route-option" onPointerMove={() => setActive(index)}
                onMouseDown={e => e.preventDefault()} onClick={() => choose(side, option.kind)}>
                <BrandIcon kind={option.kind} size={19} />
                <span>{option.displayName}</span>
                {option.kind === value && <Check size={14} aria-hidden="true" />}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };
  return (
    <div ref={root} className="relay-agent-route" data-reduced-motion={reducedMotion || undefined}>
      {field('from', from)}
      <button type="button" className="relay-agent-route-swap" disabled={disabled || lockedFrom}
        aria-label="Swap from and to agents" title={lockedFrom ? 'Source is fixed for this session' : 'Swap agents'}
        onClick={() => { setOpen(null); setSwaps(count => count + 1); onChange(to, from); }}>
        <ArrowRightLeft size={18} aria-hidden="true" style={{ transform: `rotate(${swaps * 180}deg)` }} />
      </button>
      {field('to', to)}
    </div>
  );
}

import './RelayWorkspace.css';
import { Check, Plus } from 'lucide-react';
import { allAgentSpecs, isCustomAgent, type AgentKind } from '../lib/agents';
import { BrandIcon } from './BrandIcon';

interface AgentPickerProps {
  value: AgentKind;
  onChange: (kind: AgentKind) => void;
  onAddAgent?: () => void;
  className?: string;
}

export function AgentPicker({ value, onChange, onAddAgent, className = '' }: AgentPickerProps) {
  const specs = allAgentSpecs();
  const tileCount = specs.length + (onAddAgent ? 1 : 0);
  const cols =
    tileCount <= 2 ? 'grid-cols-2'
    : tileCount === 3 ? 'grid-cols-3'
    : tileCount === 4 ? 'grid-cols-4'
    : 'grid-cols-3';
  return (
    <div data-tile-count={tileCount} className={`relay-agent-picker grid ${cols} gap-2 ${className}`}>
      {specs.map((spec) => {
        const selected = spec.kind === value;
        return (
          <button
            key={spec.kind}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(spec.kind)}
            className={`relay-agent-tile relative min-w-0 flex flex-col items-center justify-center gap-2.5 px-2 py-4 rounded-xl border transition-colors duration-100 ${
              selected
                ? 'bg-elevation-3 border-[var(--accent-label)]'
                : 'bg-elevation-2 border-seam hover:bg-elevation-3 hover:border-seam-strong'
            }`}
          >
            {selected && <Check aria-hidden="true" size={11} className="absolute left-2 top-2 text-[var(--accent-label)]" />}
            <BrandIcon kind={spec.kind} />
            <p className="text-text-primary text-[12px] font-medium text-center leading-tight">{spec.displayName}</p>
            {isCustomAgent(spec.kind) && (
              <span className="absolute top-1.5 right-2 text-[9px] font-semibold uppercase tracking-[0.04em] text-text-tertiary">Local</span>
            )}
          </button>
        );
      })}
      {onAddAgent && (
        <button
          type="button"
          onClick={onAddAgent}
          className="relay-agent-add min-w-0 flex flex-col items-center justify-center gap-2.5 px-2 py-4 rounded-xl border border-dashed border-seam-strong text-text-secondary hover:text-text-primary hover:bg-fill-hover transition-colors"
        >
          <Plus size={18} strokeWidth={2.25} />
          <p className="text-[12px] font-medium leading-tight">Add agent</p>
        </button>
      )}
    </div>
  );
}

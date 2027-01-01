import '../RelayWorkspace.css';
import { Search } from 'lucide-react';

interface Props {
  value: string;
  onChange: (v: string) => void;
}

export function SettingsSearch({ value, onChange }: Props) {
  return (
    <div className="relay-settings-search flex items-center bg-elevation-1 border border-seam-strong focus-within:border-[var(--accent-label)] rounded-lg px-2.5 h-9 w-full transition-colors">
      <Search size={13} className="text-text-secondary mr-2 shrink-0" strokeWidth={1.75} />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search settings…"
        aria-label="Search settings"
        autoFocus
        className="flex-1 min-w-0 bg-transparent text-[12px] text-text-primary placeholder:text-text-tertiary focus:outline-none"
      />
    </div>
  );
}

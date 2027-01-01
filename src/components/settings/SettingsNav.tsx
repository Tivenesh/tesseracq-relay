import '../RelayWorkspace.css';
import {
  Bell, Code2, GitBranch, Keyboard, ShieldCheck, SlidersHorizontal, Sparkles, TerminalSquare, Wrench,
  type LucideIcon,
} from 'lucide-react';
import { NAV_SECTIONS, type NavSectionId } from './index';
import { SettingsSearch } from './SettingsSearch';

const SECTION_ICONS: Record<NavSectionId, LucideIcon> = {
  general: SlidersHorizontal,
  terminal: TerminalSquare,
  editor: Code2,
  agents: Sparkles,
  git: GitBranch,
  tools: Wrench,
  notifications: Bell,
  keymap: Keyboard,
  'privacy-about': ShieldCheck,
};

interface Props {
  active: NavSectionId;
  onSelect: (id: NavSectionId) => void;
  query: string;
  onQueryChange: (q: string) => void;
  /** Page keys matching the current query; undefined when the query is empty. */
  highlightedPages?: Set<string>;
}

export function SettingsNav({ active, onSelect, query, onQueryChange, highlightedPages }: Props) {
  return (
    <nav aria-label="Settings sections" className="relay-settings-nav bg-elevation-0 border-r border-seam overflow-y-auto px-3 py-4 text-[12.5px]">
      <div className="mb-5" data-no-drag>
        <SettingsSearch value={query} onChange={onQueryChange} />
      </div>
      {NAV_SECTIONS.map((section) => {
        const Icon = SECTION_ICONS[section.id];
        const isActive = active === section.id;
        const matchCount = highlightedPages
          ? section.pages.filter((p) => highlightedPages.has(p)).length
          : 0;
        const dimmed = highlightedPages !== undefined && matchCount === 0;
        return (
          <button
            key={section.id}
            onClick={() => onSelect(section.id)}
            aria-current={isActive ? 'page' : undefined}
            className={`relay-settings-nav-item w-full flex items-center gap-2.5 px-2.5 min-h-[36px] mb-1 rounded-lg text-left transition-[background-color,color,opacity] ${
              isActive
                ? 'bg-elevation-3 text-text-primary font-medium'
                : 'text-text-secondary hover:bg-fill-hover hover:text-text-primary'
            } ${dimmed ? 'opacity-40' : ''}`}
          >
            <span
              className={`w-[18px] h-[18px] grid place-items-center flex-none ${isActive ? 'text-text-primary' : 'text-text-secondary'}`}
            >
              <Icon size={15} strokeWidth={1.75} />
            </span>
            <span className="flex-1 truncate">{section.label}</span>
            {matchCount > 0 && (
              <span className="text-[10px] tabular-nums px-1.5 rounded-md bg-fill-active text-text-primary">
                {matchCount}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

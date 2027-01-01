interface ToggleProps {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  /** 'sm' (36×20) for dense rows, 'md' (44×26) default. */
  size?: 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
}

/**
 * Shared switch. The knob uses the accent foreground for a clear checked state.
 * Replaces the ad-hoc `w-9 h-5 rounded-full` toggles scattered across modals
 * and settings so every switch reads and behaves identically.
 */
export function Toggle({ checked, onChange, disabled = false, size = 'md', ariaLabel, className = '' }: ToggleProps) {
  const track = size === 'sm' ? 'w-9 h-5' : 'w-11 h-[26px]';
  const knob = size === 'sm' ? 'w-4 h-4' : 'w-[22px] h-[22px]';
  const shift = size === 'sm' ? 'translate-x-4' : 'translate-x-[18px]';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relay-toggle relative ${track} rounded-full flex-shrink-0 ring-1 ring-inset transition-colors duration-150 ${
        checked ? 'bg-accent-primary ring-transparent' : 'bg-fill-active ring-seam'
      } ${disabled ? 'opacity-50 cursor-default' : ''} ${className}`}
    >
      <span
        className={`absolute top-0.5 left-0.5 ${knob} rounded-full shadow-sm transition-transform duration-150 ${
          checked ? `${shift} bg-[var(--accent-foreground)]` : 'translate-x-0 bg-white'
        }`}
      />
    </button>
  );
}

import { useMemo } from 'react';
import { Sun, Moon } from 'lucide-react';
// Sun renders inside the knob (light); Moon inside the knob (dark).
import { useAppStore } from '../../store/appStore';
import { Tooltip } from './Tooltip';
import { useRelayReducedMotion } from './RelayMotion';

/**
 * Sun/Moon theme switch using the same accent and ink as Relay controls.
 * The knob carries the active icon and settles without overshoot.
 * Flips between explicit light/dark; if the user was on 'auto' it resolves
 * the current appearance first, then flips to the opposite explicit mode.
 */
export function ThemeToggle() {
  const reducedMotion = useRelayReducedMotion();
  const themeMode = useAppStore((s) => s.themeMode);
  const setThemeMode = useAppStore((s) => s.setThemeMode);

  const isDark = useMemo(() => {
    if (themeMode === 'auto') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return themeMode === 'dark';
  }, [themeMode]);

  return (
    <Tooltip label={isDark ? 'Switch to Light' : 'Switch to Dark'}>
      <button
        type="button"
        role="switch"
        aria-checked={isDark}
        aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={() => setThemeMode(isDark ? 'light' : 'dark')}
        className="relay-theme-toggle no-drag"
      >
        <span
          style={{ transform: `translateX(${isDark ? 18 : 0}px)`, transition: reducedMotion ? 'none' : undefined }}
          className="relay-theme-toggle-knob"
        >
          {isDark
            ? <Moon size={12} strokeWidth={2} aria-hidden="true" />
            : <Sun size={12} strokeWidth={2.25} aria-hidden="true" />}
        </span>
      </button>
    </Tooltip>
  );
}

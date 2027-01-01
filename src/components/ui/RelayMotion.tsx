import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { MotionConfig } from 'framer-motion';
import { DUR, EASE_OUT } from '../../lib/motionTokens';

const ReducedMotionContext = createContext(false);

/** Reactive consumption is needed: installed Framer caches its transform
 * preference when a visual element mounts. Never key/remount user content. */
export const useRelayReducedMotion = () => useContext(ReducedMotionContext);

/** Only surfaces consuming stationaryMotion use this boundary. They control
 * neutral transforms themselves, so Framer must not cache an initial flag
 * that would prevent motion from resuming when the preference is disabled. */
export function RelayMotionSurface({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="never">{children}</MotionConfig>;
}

/** CSS cannot disable Framer's inline transform animations. Respect both
 * preferences here, including OS changes after the workspace has opened. */
export function RelayMotion({ reduceMotion, children }: { reduceMotion: boolean; children: ReactNode }) {
  const [systemReduced, setSystemReduced] = useState(() =>
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const sync = () => setSystemReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  return (
    <ReducedMotionContext.Provider value={reduceMotion || systemReduced}>
    <MotionConfig
      reducedMotion={reduceMotion || systemReduced ? 'always' : 'never'}
      transition={{ duration: DUR.base, ease: EASE_OUT }}
    >
      {children}
    </MotionConfig>
    </ReducedMotionContext.Provider>
  );
}

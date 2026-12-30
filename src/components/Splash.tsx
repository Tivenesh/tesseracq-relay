import { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import appIcon from '../assets/app-icon.png';

/** A brief, static launch surface while the workspace becomes ready. */
export function Splash({ onDone }: { onDone: () => void }) {
  const done = useRef(false);
  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone();
  };
  useEffect(() => {
    const timer = window.setTimeout(finish, 250);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') finish();
    };
    window.addEventListener('keydown', onKey);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', onKey); };
    // The splash belongs to one launch; the parent callback need not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <motion.div
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-elevation-0 select-none"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
      onClick={finish}
      role="dialog"
      aria-label="Loading Tesseracq Relay"
    >
      <div className="flex items-center gap-3">
        <img src={appIcon} alt="" draggable={false} className="w-10 h-10" />
        <div>
          <div className="text-sm font-semibold text-text-primary">Tesseracq Relay</div>
          <div className="mt-1 text-xs text-text-tertiary">Opening your workspace</div>
        </div>
      </div>
    </motion.div>
  );
}

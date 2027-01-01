import { useEffect, useRef, useState } from 'react';
import type { AgentKind } from '../../lib/agents';
import poster from '../../assets/relay-knot.webp';
import { createSculptureRenderer, type SculptureRenderer } from './RelaySculptureRenderer';
import './RelaySculpture.css';

export interface RelaySculptureProps {
  from: AgentKind;
  to: AgentKind;
  busy?: boolean;
}

interface Controls {
  toggle(): void;
  seek(value: number): void;
  rotate(key: string): void;
  start(x: number, y: number): void;
  move(x: number, y: number): void;
  end(): void;
  sync(): void;
}

const agentColor = (kind: AgentKind): readonly [number, number, number] => {
  switch (kind) {
    case 'claude': return [1, .29, .07];
    case 'codex': return [.8, 1, .03];
    case 'cursor': return [.23, .55, 1];
    case 'antigravity': return [.68, .35, 1];
    default: return [.73, 1, .015];
  }
};

/** A local sculpture, with a still image whenever the GPU is not needed. */
export function RelaySculpture({ from, to, busy = false }: RelaySculptureProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const controls = useRef<Controls | null>(null);
  const props = useRef({ from, to, busy });
  props.current = { from, to, busy };
  const [playing, setPlaying] = useState(false);
  const [available, setAvailable] = useState(true);
  const [still, setStill] = useState(poster);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const reducedMotion = () => Boolean(motion?.matches) || document.documentElement.dataset.reduceMotion === 'true';
    let reduced = reducedMotion();
    let renderer: SculptureRenderer | null = null, canvas: HTMLCanvasElement | null = null;
    let frame = 0, idle = 0, last = 0, phase = .029, rx = 0, ry = 0, tx = 0, ty = 0;
    let running = false, inView = true, failed = false, removed = false, manual = false, userPaused = false;
    let drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
    let route = `${props.current.from}/${props.current.to}`;
    const eligible = () => !removed && !failed && !document.hidden && inView;
    const halt = (capture = false) => {
      if (frame) cancelAnimationFrame(frame);
      if (idle) window.clearTimeout(idle);
      frame = idle = 0;
      if (capture && manual && renderer && canvas && eligible()) {
        try {
          // Bounded data URL works under the desktop app's self/data-only CSP.
          const image = renderer.snapshot();
          if (image.startsWith('data:image/') && image.length < 600_000) setStill(image);
        } catch { /* Keep the original local poster when readback is unavailable. */ }
      }
      if (canvas) canvas.removeEventListener('webglcontextlost', contextLost);
      renderer?.dispose(); renderer = null;
      canvas?.remove(); canvas = null;
      delete stage.dataset.live;
      last = 0;
    };
    const contextLost = (event: Event) => {
      event.preventDefault();
      failed = true; running = false; drag = null;
      setPlaying(false); setAvailable(false); setStill(poster);
      halt();
    };
    const ensureRenderer = () => {
      if (renderer) return true;
      canvas = document.createElement('canvas');
      canvas.className = 'relay-sculpture__canvas';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.addEventListener('webglcontextlost', contextLost);
      stage.appendChild(canvas);
      renderer = createSculptureRenderer(canvas);
      if (!renderer) {
        failed = true; running = false;
        setPlaying(false); setAvailable(false);
        halt();
        return false;
      }
      return true;
    };
    const schedule = () => {
      if (!eligible() || frame) return;
      if (idle) window.clearTimeout(idle);
      idle = 0;
      frame = requestAnimationFrame(tick);
    };
    const tick = (now: number) => {
      frame = 0;
      if (!eligible()) { halt(); return; }
      const { width, height } = stage.getBoundingClientRect();
      if (width <= 0 || height <= 0) { halt(); return; }
      if (!ensureRenderer()) return;
      const dt = last ? Math.min(.05, Math.max(0, (now - last) / 1000)) : 0;
      last = now;
      const automatic = !userPaused && !reduced && props.current.busy;
      if (automatic) setPlaying(true);
      if (running || automatic) phase = (phase + dt / 13) % 1;
      const easing = reduced ? 1 : 1 - Math.exp(-dt * 12);
      rx += (tx - rx) * easing; ry += (ty - ry) * easing;
      // This is decorative motion, not an estimate of task completion.
      const progress = props.current.busy && !reduced ? .42 + .35 * Math.sin(now / 1800) : 0;
      renderer!.draw({ phase, progress, rotationX: rx, rotationY: ry, color: agentColor(props.current.to), width, height });
      stage.dataset.live = 'true';
      if (sliderRef.current) {
        sliderRef.current.value = String(Math.round(phase * 1000));
        sliderRef.current.style.setProperty('--sculpture-phase', `${phase * 100}%`);
      }
      if (running || automatic || drag || Math.abs(tx - rx) + Math.abs(ty - ry) > .0002) schedule();
      else {
        setPlaying(false);
        idle = window.setTimeout(() => halt(true), 180);
      }
    };
    const stop = () => {
      running = false; drag = null;
      setPlaying(false);
      halt(true);
    };
    controls.current = {
      toggle() {
        if (!eligible()) return;
        const automatic = !userPaused && !reduced && props.current.busy;
        running = !(running || automatic); userPaused = !running; manual = true;
        setPlaying(running);
        if (running) schedule();
        else halt(true);
      },
      seek(value) {
        if (!eligible()) return;
        running = false; userPaused = true; manual = true;
        phase = Math.max(0, Math.min(1, value / 1000));
        setPlaying(false); schedule();
      },
      rotate(key) {
        if (!eligible()) return;
        manual = true;
        if (key === 'Home') { tx = ty = 0; phase = .029; }
        else {
          tx = Math.max(-1.25, Math.min(1.25, tx + (key === 'ArrowDown' ? .19 : key === 'ArrowUp' ? -.19 : 0)));
          ty += key === 'ArrowRight' ? .19 : key === 'ArrowLeft' ? -.19 : 0;
        }
        schedule();
      },
      start(x, y) {
        if (!eligible()) return;
        drag = { x, y, tx, ty, moved: false };
      },
      move(x, y) {
        if (!drag) return;
        if (!drag.moved && x === drag.x && y === drag.y) return;
        drag.moved = true; manual = true;
        ty = drag.ty + (x - drag.x) * .009;
        tx = Math.max(-1.25, Math.min(1.25, drag.tx + (y - drag.y) * .008));
        schedule();
      },
      end() {
        if (!drag) return;
        const moved = drag.moved;
        drag = null;
        if (moved) schedule();
      },
      sync() {
        const nextRoute = `${props.current.from}/${props.current.to}`;
        if (route !== nextRoute) {
          route = nextRoute; manual = false; setStill(poster);
        }
        if (running || (!userPaused && !reduced && props.current.busy)) schedule();
      },
    };
    const visibility = () => {
      if (document.hidden) stop();
      else controls.current?.sync();
    };
    const preference = () => {
      const nextReduced = reducedMotion();
      if (nextReduced === reduced) return;
      reduced = nextReduced;
      if (reduced) stop();
      else controls.current?.sync();
    };
    const appMotion = new MutationObserver(preference);
    appMotion.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduce-motion'] });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (renderer || running || (!userPaused && !reduced && props.current.busy)) schedule();
    });
    const intersection = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      inView = entries.some(entry => entry.isIntersecting);
      if (!inView) stop();
      else controls.current?.sync();
    });
    observer?.observe(stage); intersection?.observe(stage);
    document.addEventListener('visibilitychange', visibility);
    motion?.addEventListener?.('change', preference);
    if (typeof window.WebGL2RenderingContext === 'undefined') {
      failed = true; setAvailable(false);
    }
    return () => {
      removed = true; controls.current = null;
      observer?.disconnect(); intersection?.disconnect();
      appMotion.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      motion?.removeEventListener?.('change', preference);
      halt();
    };
  }, []);

  useEffect(() => { controls.current?.sync(); }, [from, to, busy]);

  return (
    <div className="relay-sculpture" data-busy={busy || undefined}>
      <div
        ref={stageRef}
        className="relay-sculpture__stage"
        role="img"
        aria-label="Metallic lime trefoil. Drag or use arrow keys to rotate. Home resets the view."
        tabIndex={available ? 0 : -1}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
          event.preventDefault(); controls.current?.rotate(event.key);
        }}
        onPointerDown={event => {
          if (event.button !== 0 || !available) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          controls.current?.start(event.clientX, event.clientY);
        }}
        onPointerMove={event => controls.current?.move(event.clientX, event.clientY)}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          controls.current?.end();
        }}
        onPointerCancel={() => controls.current?.end()}
        onLostPointerCapture={() => controls.current?.end()}
        onDoubleClick={() => controls.current?.rotate('Home')}
      >
        <img className="relay-sculpture__poster" src={still} alt="" draggable={false} />
      </div>
      <div className="relay-sculpture__transport" role="group" aria-label="Sculpture motion">
        <button type="button" disabled={!available} aria-label={playing ? 'Pause sculpture motion' : 'Play sculpture motion'} onClick={() => controls.current?.toggle()}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={playing ? 2.5 : 1.6} aria-hidden="true">
            <path d={playing ? 'M9 5v14m6-14v14' : 'M7 4v16l13-8Z'} />
          </svg>
        </button>
        <input ref={sliderRef} type="range" min="0" max="1000" defaultValue="29" disabled={!available} aria-label="Sculpture rotation timeline" onChange={event => controls.current?.seek(Number(event.target.value))} />
        <span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M8.5 4.3C4.5 5.3 2 7 2 9.5 2 13 6 15 12 15s10-2 10-5.5c0-2.5-2.5-4.3-6.5-5.2M8.5 11.5l4 3.5-4 3.5" /></svg>Drag to rotate</span>
      </div>
    </div>
  );
}

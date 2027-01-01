import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RelaySculpture } from './RelaySculpture';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./RelaySculptureRenderer', () => ({ createSculptureRenderer: create }));

let now: number, nextFrame: number, reduced: boolean;
let frames: Map<number, FrameRequestCallback>;
let instances: { draw: ReturnType<typeof vi.fn>; snapshot: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }[];
let visibility: ReturnType<typeof vi.spyOn>;
let intersect: IntersectionObserverCallback | undefined;
let resize: ResizeObserverCallback | undefined;
let mediaChange: (() => void) | undefined;
const disconnect = vi.fn();

function step(milliseconds = 16) {
  act(() => {
    now += milliseconds;
    const pending = [...frames.values()]; frames.clear();
    pending.forEach(callback => callback(now));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  document.documentElement.removeAttribute('data-reduce-motion');
  now = 0; nextFrame = 0; reduced = false; frames = new Map(); instances = []; intersect = mediaChange = undefined;
  resize = undefined;
  disconnect.mockClear(); create.mockReset();
  create.mockImplementation(() => {
    const instance = { draw: vi.fn(), snapshot: vi.fn(() => 'data:image/webp;base64,c3RpbGw='), dispose: vi.fn() };
    instances.push(instance); return instance;
  });
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; }));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return reduced; },
    addEventListener: vi.fn((_type: string, listener: () => void) => { mediaChange = listener; }),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { intersect = callback; }
    observe() {} disconnect = disconnect;
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {} disconnect() {}
  });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,c3RpbGw=');
});

afterEach(() => { cleanup(); document.documentElement.removeAttribute('data-reduce-motion'); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('keeps startup, idle pair changes and passive lifecycle events on the exact poster without scheduling graphics', async () => {
  const { container, rerender } = render(<RelaySculpture from="codex" to="claude" />);
  const original = container.querySelector('img')!.src;
  expect(original).toContain('relay-knot.webp');
  rerender(<RelaySculpture from="claude" to="codex" />);
  step(1000);
  rerender(<RelaySculpture from="cursor" to="antigravity" />);
  step(1000);
  act(() => { resize?.([], {} as ResizeObserver); });
  visibility.mockReturnValue(true); fireEvent(document, new Event('visibilitychange'));
  visibility.mockReturnValue(false); fireEvent(document, new Event('visibilitychange'));
  act(() => { intersect?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver); });
  act(() => { intersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver); });
  act(() => { reduced = true; mediaChange?.(); });
  act(() => { reduced = false; mediaChange?.(); });
  await act(async () => { document.documentElement.dataset.reduceMotion = 'true'; });
  await act(async () => { document.documentElement.dataset.reduceMotion = 'false'; });
  fireEvent.pointerUp(screen.getByRole('img'));
  fireEvent.pointerCancel(screen.getByRole('img'));
  fireEvent.lostPointerCapture(screen.getByRole('img'));
  expect(requestAnimationFrame).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(container.querySelector('canvas')).toBeNull();
  expect(screen.getByRole('img').hasAttribute('data-live')).toBe(false);
  expect(container.querySelector('img')!.src).toBe(original);
  expect(frames.size).toBe(0);
  expect(HTMLCanvasElement.prototype.toDataURL).not.toHaveBeenCalled();
});

it('creates graphics only on explicit Play and returns to a still immediately on Pause', () => {
  const { container } = render(<RelaySculpture from="codex" to="claude" />);
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Play sculpture motion' })); step();
  expect(instances).toHaveLength(1);
  expect(screen.getByRole('img').getAttribute('data-live')).toBe('true');
  expect(instances[0].draw.mock.lastCall![0]).toMatchObject({ color: [1, .29, .07], progress: 0, width: 800, height: 600 });
  fireEvent.click(screen.getByRole('button', { name: 'Pause sculpture motion' }));
  expect(instances[0].snapshot).toHaveBeenCalledOnce();
  expect(instances[0].snapshot.mock.invocationCallOrder[0]).toBeLessThan(instances[0].dispose.mock.invocationCallOrder[0]);
  expect(instances[0].draw).toHaveBeenCalledOnce();
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
  expect(container.querySelector('canvas')).toBeNull();
  expect(screen.getByRole('img').hasAttribute('data-live')).toBe(false);
  expect(container.querySelector('img')!.src).toBe('data:image/webp;base64,c3RpbGw=');
});

it.each(['unavailable', 'oversized', 'throws'])('retains the poster and releases graphics when a pause snapshot %s', failure => {
  const { container } = render(<RelaySculpture from="codex" to="claude" />);
  const original = container.querySelector('img')!.src;
  fireEvent.click(screen.getByRole('button', { name: 'Play sculpture motion' })); step();
  instances[0].snapshot.mockImplementation(() => {
    if (failure === 'throws') throw new Error('Readback unavailable');
    return failure === 'oversized' ? `data:image/webp;base64,${'x'.repeat(600_000)}` : '';
  });
  fireEvent.click(screen.getByRole('button', { name: 'Pause sculpture motion' }));
  expect(instances[0].dispose).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0); expect(container.querySelector('canvas')).toBeNull();
  expect(container.querySelector('img')!.src).toBe(original);
  expect(screen.getByRole('button', { name: 'Play sculpture motion' })).toHaveProperty('disabled', false);
});

it('waits for real pointer movement and releases after dragging stops', () => {
  reduced = true;
  vi.stubGlobal('PointerEvent', MouseEvent);
  const { container } = render(<RelaySculpture from="codex" to="claude" />);
  const stage = screen.getByRole('img');
  fireEvent.pointerDown(stage, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(stage, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(stage);
  expect(requestAnimationFrame).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  fireEvent.pointerDown(stage, { button: 0, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(stage, { clientX: 120, clientY: 110 }); step();
  expect(instances).toHaveLength(1);
  expect(instances[0].draw.mock.lastCall![0].rotationY).toBeCloseTo(.18);
  expect(instances[0].draw.mock.lastCall![0].rotationX).toBeCloseTo(.08);
  fireEvent.pointerUp(stage); step();
  act(() => { vi.advanceTimersByTime(180); });
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
  expect(container.querySelector('canvas')).toBeNull();
});

it('keeps reduced-motion startup on the poster, with explicit play and pause available', () => {
  reduced = true;
  const { container } = render(<RelaySculpture from="claude" to="codex" busy />);
  expect(frames.size).toBe(0); expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Play sculpture motion' }));
  step();
  expect(frames.size).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Pause sculpture motion' }));
  expect(instances[0].dispose).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  expect(container.querySelector('img')!.src).toBe('data:image/webp;base64,c3RpbGw=');
});

it('honors Relay reduced motion on startup while retaining explicit playback', () => {
  document.documentElement.dataset.reduceMotion = 'true';
  render(<RelaySculpture from="codex" to="claude" busy />);
  expect(frames.size).toBe(0); expect(create).not.toHaveBeenCalled();
  const play = screen.getByRole('button', { name: 'Play sculpture motion' }) as HTMLButtonElement;
  expect(play.disabled).toBe(false);
  fireEvent.click(play); step();
  expect(instances).toHaveLength(1); expect(frames.size).toBe(1);
  expect(instances[0].draw.mock.lastCall![0].progress).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Pause sculpture motion' }));
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
});

it('observes Relay motion changes while mounted and releases the active context immediately', async () => {
  const observerDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const { unmount } = render(<RelaySculpture from="codex" to="claude" busy />);
  step(); expect(frames.size).toBe(1);
  await act(async () => { document.documentElement.dataset.reduceMotion = 'true'; });
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
  expect(screen.getByRole('button', { name: 'Play sculpture motion' })).toBeDefined();
  await act(async () => { document.documentElement.dataset.reduceMotion = 'false'; });
  step(); expect(instances).toHaveLength(2); expect(frames.size).toBe(1);
  unmount(); expect(observerDisconnect).toHaveBeenCalledOnce();
});

it('requires both OS and Relay motion preferences to allow automatic animation', async () => {
  reduced = true;
  document.documentElement.dataset.reduceMotion = 'true';
  render(<RelaySculpture from="codex" to="claude" busy />);
  await act(async () => { document.documentElement.dataset.reduceMotion = 'false'; });
  expect(frames.size).toBe(0); expect(create).not.toHaveBeenCalled();
  act(() => { reduced = false; mediaChange?.(); });
  step(); expect(instances).toHaveLength(1); expect(frames.size).toBe(1);
  act(() => { reduced = true; mediaChange?.(); });
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
  await act(async () => { document.documentElement.dataset.reduceMotion = 'true'; });
  act(() => { reduced = false; mediaChange?.(); });
  expect(frames.size).toBe(0); expect(instances).toHaveLength(1);
});

it('scrubs and rotates with the keyboard, then disposes while retaining a CSP-safe still', () => {
  reduced = true;
  render(<RelaySculpture from="codex" to="custom:local" />);
  fireEvent.change(screen.getByRole('slider'), { target: { value: '640' } });
  step();
  expect(instances[0].draw.mock.lastCall![0]).toMatchObject({ phase: .64, progress: 0 });
  fireEvent.keyDown(screen.getByRole('img'), { key: 'ArrowRight' });
  step();
  expect(instances[0].draw.mock.lastCall![0].rotationY).toBeCloseTo(.19);
  fireEvent.keyDown(screen.getByRole('img'), { key: 'Home' });
  step();
  expect(instances[0].draw.mock.lastCall![0]).toMatchObject({ phase: .029, rotationX: 0, rotationY: 0 });
  act(() => { vi.advanceTimersByTime(180); });
  expect(instances[0].dispose).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
});

it('animates a busy handoff without progress claims and lets the user pause it', () => {
  render(<RelaySculpture from="claude" to="cursor" busy />);
  step(); step(1500);
  expect(frames.size).toBe(1);
  expect(instances[0].draw.mock.lastCall![0].progress).toBeGreaterThan(0);
  expect(instances[0].draw.mock.lastCall![0].color).toEqual([.23, .55, 1]);
  fireEvent.click(screen.getByRole('button', { name: 'Pause sculpture motion' }));
  expect(frames.size).toBe(0); expect(instances[0].dispose).toHaveBeenCalledOnce();
  const scheduled = vi.mocked(requestAnimationFrame).mock.calls.length;
  act(() => { resize?.([], {} as ResizeObserver); });
  fireEvent(document, new Event('visibilitychange'));
  act(() => { intersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver); });
  expect(requestAnimationFrame).toHaveBeenCalledTimes(scheduled);
  expect(instances).toHaveLength(1);
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('starts when a handoff becomes busy and returns to the original poster after it finishes', () => {
  const { container, rerender } = render(<RelaySculpture from="claude" to="codex" />);
  expect(create).not.toHaveBeenCalled();
  rerender(<RelaySculpture from="claude" to="codex" busy />); step();
  expect(instances).toHaveLength(1); expect(frames.size).toBe(1);
  rerender(<RelaySculpture from="claude" to="codex" />); step();
  act(() => { vi.advanceTimersByTime(180); });
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
  expect(container.querySelector('img')!.src).toContain('relay-knot.webp');
  const scheduled = vi.mocked(requestAnimationFrame).mock.calls.length;
  rerender(<RelaySculpture from="codex" to="claude" />);
  act(() => { resize?.([], {} as ResizeObserver); });
  expect(requestAnimationFrame).toHaveBeenCalledTimes(scheduled); expect(instances).toHaveLength(1);
});

it('releases immediately when hidden or scrolled away, and disconnects observers on removal', () => {
  const { unmount, container } = render(<RelaySculpture from="claude" to="codex" busy />);
  step();
  visibility.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  expect(instances[0].dispose).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0); expect(container.querySelector('canvas')).toBeNull();
  visibility.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange')); step();
  expect(instances).toHaveLength(2);
  act(() => { intersect?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver); });
  expect(instances[1].dispose).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
  unmount(); expect(disconnect).toHaveBeenCalledOnce();
});

it('falls back cleanly on context loss and does not schedule another graphics context', () => {
  const { container } = render(<RelaySculpture from="codex" to="claude" busy />);
  step();
  fireEvent(container.querySelector('canvas')!, new Event('webglcontextlost', { cancelable: true }));
  expect(instances[0].dispose).toHaveBeenCalledOnce();
  expect(container.querySelector('canvas')).toBeNull(); expect(frames.size).toBe(0);
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('slider') as HTMLInputElement).disabled).toBe(true);
});

it('shows the exact fallback without a graphics API, including jsdom', () => {
  vi.stubGlobal('WebGL2RenderingContext', undefined);
  const { container } = render(<RelaySculpture from="codex" to="claude" />);
  expect(create).not.toHaveBeenCalled(); expect(frames.size).toBe(0);
  expect(container.querySelector('img')!.src).toContain('relay-knot.webp');
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
});

it('falls back honestly if the first explicit Play cannot initialize WebGL', () => {
  create.mockReturnValue(null);
  const { container } = render(<RelaySculpture from="codex" to="claude" />);
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Play sculpture motion' })); step();
  expect(create).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
  expect(container.querySelector('canvas')).toBeNull();
  expect(container.querySelector('img')!.src).toContain('relay-knot.webp');
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('slider') as HTMLInputElement).disabled).toBe(true);
});

it('removes the canvas and cancels animation when the component unmounts', () => {
  const { unmount } = render(<RelaySculpture from="codex" to="claude" />);
  fireEvent.click(screen.getByRole('button', { name: 'Play sculpture motion' })); step(); unmount();
  expect(instances[0].dispose).toHaveBeenCalledOnce(); expect(frames.size).toBe(0);
});

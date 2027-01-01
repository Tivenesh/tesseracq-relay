import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { RelayMotion, useRelayReducedMotion } from './RelayMotion';
import { ThemeToggle } from './ThemeToggle';
import { useAppStore } from '../../store/appStore';

let osReduced = false;
const listeners = new Set<() => void>();
const media = {
  get matches() { return osReduced; },
  addEventListener: vi.fn((_event: string, listener: () => void) => listeners.add(listener)),
  removeEventListener: vi.fn((_event: string, listener: () => void) => listeners.delete(listener)),
  addListener: vi.fn(),
  removeListener: vi.fn(),
};
function Content() {
  const reduced = useRelayReducedMotion();
  const [draft, setDraft] = useState('Unsaved work');
  return <><output aria-label="Reduced motion">{String(reduced)}</output><input aria-label="Draft" value={draft} onChange={e => setDraft(e.target.value)} /></>;
}
beforeEach(() => {
  osReduced = false;
  listeners.clear();
  vi.stubGlobal('matchMedia', vi.fn(() => media));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Relay motion preferences', () => {
  it('updates app preference without remounting open work', () => {
    const { rerender } = render(<RelayMotion reduceMotion={false}><Content /></RelayMotion>);
    fireEvent.change(screen.getByRole('textbox', { name: 'Draft' }), { target: { value: 'Keep this edit' } });
    expect(screen.getByLabelText('Reduced motion').textContent).toBe('false');
    rerender(<RelayMotion reduceMotion><Content /></RelayMotion>);
    expect(screen.getByLabelText('Reduced motion').textContent).toBe('true');
    expect((screen.getByRole('textbox', { name: 'Draft' }) as HTMLInputElement).value).toBe('Keep this edit');
  });

  it('honors live OS preference even when the app preference is off, and releases its listener', () => {
    const { unmount } = render(<RelayMotion reduceMotion={false}><Content /></RelayMotion>);
    act(() => { osReduced = true; listeners.forEach(listener => listener()); });
    expect(screen.getByLabelText('Reduced motion').textContent).toBe('true');
    act(() => { osReduced = false; listeners.forEach(listener => listener()); });
    expect(screen.getByLabelText('Reduced motion').textContent).toBe('false');
    unmount();
    expect(listeners.size).toBe(0);
  });

  it('immediately switches an already mounted theme control after a live OS change', () => {
    useAppStore.setState({ themeMode: 'light' });
    render(<RelayMotion reduceMotion={false}><ThemeToggle /></RelayMotion>);
    const control = screen.getByRole('switch');
    const knob = control.querySelector('span')!;
    expect(knob.style.transition).not.toBe('none');
    act(() => { osReduced = true; listeners.forEach(listener => listener()); });
    fireEvent.click(control);
    expect(control).toBe(screen.getByRole('switch'));
    expect(knob).toBe(control.querySelector('span'));
    expect(knob.style.transition).toBe('none');
    expect(knob.style.transform).toBe('translateX(18px)');
    expect(control.getAttribute('aria-checked')).toBe('true');
  });

  it('applies an app preference change to an existing theme control without waiting for Framer frames', () => {
    useAppStore.setState({ themeMode: 'dark' });
    const { rerender } = render(<RelayMotion reduceMotion={false}><ThemeToggle /></RelayMotion>);
    const control = screen.getByRole('switch');
    rerender(<RelayMotion reduceMotion><ThemeToggle /></RelayMotion>);
    fireEvent.click(control);
    const knob = control.querySelector('span')!;
    expect(knob.style.transition).toBe('none');
    expect(knob.style.transform).toBe('translateX(0px)');
  });

  it('keeps app reduction enabled after the OS preference turns off', () => {
    osReduced = true;
    render(<RelayMotion reduceMotion><Content /></RelayMotion>);
    act(() => { osReduced = false; listeners.forEach(listener => listener()); });
    expect(screen.getByLabelText('Reduced motion').textContent).toBe('true');
  });
});

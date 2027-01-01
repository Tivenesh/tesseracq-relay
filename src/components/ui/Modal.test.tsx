import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Modal } from './Modal';
import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { RelayMotion } from './RelayMotion';

describe('Modal stacking', () => {
  afterEach(cleanup);

  it('names a dialog from its shared header or its custom accessible label', () => {
    const { rerender } = render(<Modal title="Session settings" showHeader onClose={() => {}}>content</Modal>);
    expect(screen.getByRole('dialog', { name: 'Session settings' })).toBeTruthy();
    rerender(<Modal ariaLabel="Command palette" onClose={() => {}}>content</Modal>);
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
  });

  it('Escape closes only the topmost of two stacked modals', () => {
    const closeOuter = vi.fn();
    const closeInner = vi.fn();
    const { rerender } = render(
      <>
        <Modal onClose={closeOuter}><button>outer</button></Modal>
        <Modal onClose={closeInner}><button>inner</button></Modal>
      </>,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeOuter).not.toHaveBeenCalled();

    // Once the inner one is gone, the outer one owns Escape again.
    rerender(<Modal onClose={closeOuter}><button>outer</button></Modal>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeOuter).toHaveBeenCalledTimes(1);
    expect(closeInner).toHaveBeenCalledTimes(1);
  });

  it('keeps focus inside a replacement and returns to the original trigger after it closes', async () => {
    function Flow() {
      const [dialog, setDialog] = useState('');
      return <RelayMotion reduceMotion>
        <button onClick={() => setDialog('history')}>Open history</button>
        <AnimatePresence>
          {dialog === 'history' && <Modal key="history" ariaLabel="History" onClose={() => setDialog('')}><button onClick={() => setDialog('session')}>New session</button></Modal>}
          {dialog === 'session' && <Modal key="session" ariaLabel="New session" onClose={() => setDialog('')}><button onClick={() => setDialog('')}>Done</button></Modal>}
        </AnimatePresence>
      </RelayMotion>;
    }
    render(<Flow />);
    const trigger = screen.getByRole('button', { name: 'Open history' });
    trigger.focus();
    fireEvent.click(trigger);
    const replace = screen.getByRole('button', { name: 'New session' });
    replace.focus();
    fireEvent.click(replace);
    const replacement = screen.getByRole('dialog', { name: 'New session' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'History' })).toBeNull());
    expect(replacement.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps a reduced-motion dialog stationary through entry and exit, including a live preference change', async () => {
    function Flow({ reduced }: { reduced: boolean }) {
      const [open, setOpen] = useState(true);
      return <RelayMotion reduceMotion={reduced}><AnimatePresence>
        {open && <Modal key="dialog" ariaLabel="Stationary" onClose={() => setOpen(false)}><button onClick={() => setOpen(false)}>Dismiss</button></Modal>}
      </AnimatePresence></RelayMotion>;
    }
    const { rerender } = render(<Flow reduced={false} />);
    const panel = screen.getByRole('dialog');
    await waitFor(() => expect(panel.style.transform).toBe('none'));
    // The visual element mounted normally; enabling reduction must replace
    // its actual exit targets rather than relying on Framer's cached flag.
    rerender(<Flow reduced />);
    expect(screen.getByRole('dialog')).toBe(panel);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(panel.style.transform).toBe('none');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(panel.style.transform).toBe('none');
  });

  it('restores a nested trigger, and carries the outer trigger if its parent is removed first', () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const { rerender, unmount } = render(<Modal key="outer" ariaLabel="Outer" onClose={() => {}}><button>Open inner</button></Modal>);
    const nestedTrigger = screen.getByRole('button', { name: 'Open inner' });
    nestedTrigger.focus();
    rerender(<><Modal key="outer" ariaLabel="Outer" onClose={() => {}}><button>Open inner</button></Modal><Modal key="inner" ariaLabel="Inner" onClose={() => {}}>nested</Modal></>);
    rerender(<><Modal key="outer" ariaLabel="Outer" onClose={() => {}}><button>Open inner</button></Modal></>);
    expect(document.activeElement).toBe(nestedTrigger);
    nestedTrigger.focus();
    rerender(<><Modal key="outer" ariaLabel="Outer" onClose={() => {}}><button>Open inner</button></Modal><Modal key="inner" ariaLabel="Inner" onClose={() => {}}>nested</Modal></>);
    const inner = screen.getByRole('dialog', { name: 'Inner' });
    rerender(<><Modal key="inner" ariaLabel="Inner" onClose={() => {}}>nested</Modal></>);
    expect(document.activeElement).toBe(inner);
    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it('a lower modal does not steal Tab focus from the top one', () => {
    const { getByText } = render(
      <>
        <Modal onClose={() => {}}><button>outer</button></Modal>
        <Modal onClose={() => {}}><button>inner-a</button><button>inner-b</button></Modal>
      </>,
    );
    // Watch the lower dialog's button: with both traps active, the lower
    // one would yank focus to it (and the top one would snatch it back).
    const outerFocused = vi.fn();
    getByText('outer').addEventListener('focus', outerFocused);
    getByText('inner-b').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(outerFocused).not.toHaveBeenCalled();
    // jsdom has no layout (offsetParent is null), so the trap lands on the
    // top panel itself; what matters is that focus stays in the top dialog.
    expect(getByText('inner-a').closest('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
  });
});

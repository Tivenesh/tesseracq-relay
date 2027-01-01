import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { AnimatePresence } from 'framer-motion';

vi.mock('./monacoSetup', () => ({}));
vi.mock('@monaco-editor/react', () => ({ default: () => <div data-testid="editor-instance" /> }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { PasteAsFileDrawer } from './PasteAsFileDrawer';
import { PromptEditorDrawer } from './PromptEditorDrawer';
import { RelayMotion } from './ui/RelayMotion';
import { useAppStore } from '../store/appStore';
import { useTerminalStore } from '../store/terminalStore';

beforeEach(() => {
  useTerminalStore.setState({ terminals: new Map(), activeTerminalId: null });
  useAppStore.setState({ pasteDrawerOpen: false, promptEditorOpen: false });
});
afterEach(cleanup);

describe('App-owned drawer presence', () => {
  it.each([
    ['paste', 'Paste as File'], ['prompt', 'Prompt Editor'],
  ])('retains the %s drawer for exit then releases its editor', async (kind, title) => {
    function Host() {
      const paste = useAppStore(state => state.pasteDrawerOpen);
      const prompt = useAppStore(state => state.promptEditorOpen);
      return <RelayMotion reduceMotion><AnimatePresence>
        {paste && <PasteAsFileDrawer key="paste" />}
        {prompt && <PromptEditorDrawer key="prompt" />}
      </AnimatePresence></RelayMotion>;
    }
    const state = kind === 'paste' ? { pasteDrawerOpen: true } : { promptEditorOpen: true };
    useAppStore.setState(state);
    const { container } = render(<Host />);
    expect(screen.getByText(title)).toBeTruthy();
    const editor = screen.getByTestId('editor-instance');
    act(() => useAppStore.setState({ pasteDrawerOpen: false, promptEditorOpen: false }));
    // The outer presence owner must retain the actual drawer, not an empty
    // inner AnimatePresence shell. Then the editor must really be released.
    expect(container.querySelector('.relay-edge-drawer')).toBeTruthy();
    expect(screen.getByTestId('editor-instance')).toBe(editor);
    await waitFor(() => expect(screen.queryByText(title)).toBeNull());
    expect(screen.queryByTestId('editor-instance')).toBeNull();
  });
});

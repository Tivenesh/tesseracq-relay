import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue([]) }));
import { useAppStore } from './appStore';

beforeEach(() => useAppStore.getState().closeNewTaskModal());

describe('home task draft lifetime', () => {
  it('clears both title and agent when an ordinary task action opens', () => {
    useAppStore.getState().openNewTaskModal('C:/home', { title: 'Home only', agent: 'codex' });
    useAppStore.getState().openNewTaskModal('C:/other');
    expect(useAppStore.getState()).toMatchObject({ newTaskRepoPath: 'C:/other', newTaskDraft: null });
  });

  it('clears the draft on close and excludes it from persisted app settings', () => {
    useAppStore.getState().openNewTaskModal('C:/home', { title: 'Home only', agent: 'custom:local' });
    const persisted = JSON.parse(localStorage.getItem('tesseracq-relay-app')!).state;
    expect(persisted).not.toHaveProperty('newTaskDraft');
    expect(persisted).not.toHaveProperty('newTaskRepoPath');
    useAppStore.getState().closeNewTaskModal();
    expect(useAppStore.getState()).toMatchObject({ newTaskModalOpen: false, newTaskRepoPath: null, newTaskDraft: null });
  });
});

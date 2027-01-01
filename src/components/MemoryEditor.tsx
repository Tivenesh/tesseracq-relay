import { useState, useEffect } from 'react';
import { Modal } from './ui/Modal';
import './RelayWorkspace.css';
import { FileText, Brain, BookOpen, Save, RotateCw, ChevronRight } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { reportInvokeFailure } from '../lib/errorReporter';
import { useMemoryDocument } from '../hooks/useMemoryDocument';

interface ClaudeMdInfo {
  path: string;
  scope: string;
  projectName: string | null;
}

interface MemoryFileInfo {
  path: string;
  name: string;
  project: string;
  size: number;
}

type Tab = 'claudemd' | 'memory' | 'rules';

export function MemoryEditor() {
  const { closeMemoryEditor } = useAppStore();
  const [activeTab, setActiveTab] = useState<Tab>('claudemd');
  const [fileStatus, setFileStatus] = useState<Record<Tab, 'loading' | 'ready' | 'error'>>({ claudemd: 'loading', memory: 'loading', rules: 'ready' });

  const [claudeMdFiles, setClaudeMdFiles] = useState<ClaudeMdInfo[]>([]);
  const [memoryFiles, setMemoryFiles] = useState<MemoryFileInfo[]>([]);
  const [ruleFiles] = useState<MemoryFileInfo[]>([]);
  const [error, setError] = useState<string | null>(null);

  const claudeMd = useMemoryDocument<ClaudeMdInfo>(setError);
  const memory = useMemoryDocument<MemoryFileInfo>(setError);
  const rule = useMemoryDocument<MemoryFileInfo>(setError);

  useEffect(() => {
    loadClaudeMdFiles();
    loadMemoryFiles();
  }, []);

  const loadClaudeMdFiles = async () => {
    try {
      const files = await invoke<ClaudeMdInfo[]>('list_claude_md_files');
      setClaudeMdFiles(files);
      setFileStatus(current => ({ ...current, claudemd: 'ready' }));
    } catch (err) {
      setError(typeof err === 'string' ? err : 'Failed to load CLAUDE.md files');
      setFileStatus(current => ({ ...current, claudemd: 'error' }));
      reportInvokeFailure('list_claude_md_files', err);
    }
  };

  const loadMemoryFiles = async () => {
    try {
      const files = await invoke<MemoryFileInfo[]>('list_memory_files', {});
      setMemoryFiles(files);
      setFileStatus(current => ({ ...current, memory: 'ready' }));
    } catch (err) {
      setError(typeof err === 'string' ? err : 'Failed to load memory files');
      setFileStatus(current => ({ ...current, memory: 'error' }));
      reportInvokeFailure('list_memory_files', err);
    }
  };

  // Closing drops every tab's edits, so ask once per tab that has some.
  const requestClose = async () => {
    for (const doc of [claudeMd, memory, rule]) {
      if (!(await doc.confirmDiscard())) return;
    }
    closeMemoryEditor();
  };

  // Group memory files by project
  const memoryByProject = memoryFiles.reduce<Record<string, MemoryFileInfo[]>>((acc, f) => {
    if (!acc[f.project]) acc[f.project] = [];
    acc[f.project].push(f);
    return acc;
  }, {});

  const tabs: { key: Tab; label: string; icon: typeof FileText }[] = [
    { key: 'claudemd', label: 'CLAUDE.md', icon: FileText },
    { key: 'memory', label: 'Auto-Memory', icon: Brain },
    { key: 'rules', label: 'Rules', icon: BookOpen },
  ];

  const activeDocument = activeTab === 'claudemd' ? claudeMd : activeTab === 'memory' ? memory : rule;
  const activeFiles = activeTab === 'claudemd' ? claudeMdFiles : activeTab === 'memory' ? memoryFiles : ruleFiles;
  const empty = activeFiles.length === 0 && !activeDocument.selected;
  const EmptyIcon = activeTab === 'claudemd' ? FileText : activeTab === 'memory' ? Brain : BookOpen;
  const emptyTitle = fileStatus[activeTab] === 'loading' ? 'Loading files'
    : fileStatus[activeTab] === 'error' ? 'Files could not be loaded'
    : activeTab === 'claudemd' ? 'No CLAUDE.md files found'
    : activeTab === 'memory' ? 'No memory files found' : 'No rule files found';

  return (
    <Modal
      onClose={() => void requestClose()}
      closeOn="doubleClick"
      panelClassName={`relay-memory-editor ${empty ? 'relay-memory-editor--empty' : ''} w-full max-w-3xl overflow-hidden flex flex-col`}
      showHeader
      title="Memory Editor"
      icon={<Brain size={16} />}
    >
        {/* Tabs */}
        <div className="relay-memory-tabs flex border-b border-border">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              aria-pressed={activeTab === tab.key}
              className={`flex items-center gap-1.5 px-4 py-2.5 text-[12px] font-medium border-b-2 transition-colors ${
                activeTab === tab.key
                  ? 'border-accent-primary text-accent-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary'
              }`}
            >
              <tab.icon size={13} />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div key={activeTab} className="relay-workspace-enter min-h-0 flex-1 flex overflow-hidden">
          {empty ? <div className="relay-memory-empty" aria-busy={fileStatus[activeTab] === 'loading'}>
            <div className="relay-profile-emblem" aria-hidden="true"><EmptyIcon size={28} strokeWidth={1.4} /></div>
            <h3>{emptyTitle}</h3>
            <p>{fileStatus[activeTab] === 'loading' ? 'Getting available files on this device.' : fileStatus[activeTab] === 'error' ? 'Close and reopen Memory Editor to try again.' : 'There are no files available to edit in this section.'}</p>
          </div> : <>

          {activeTab === 'claudemd' && (
            <>
              {/* File List */}
              <div className="relay-memory-rail w-48 border-r border-border overflow-y-auto p-2 flex-shrink-0">
                {claudeMdFiles.length === 0 ? (
                  <p className="text-text-tertiary text-[11px] text-center py-4">No CLAUDE.md files found</p>
                ) : (
                  claudeMdFiles.map((file) => (
                    <button
                      key={file.path}
                      onClick={() => claudeMd.select(file)}
                      className={`w-full text-left p-2 rounded-md text-[12px] mb-0.5 transition-colors ${
                        claudeMd.selected?.path === file.path
                          ? 'bg-accent-primary/10 text-accent-primary'
                          : 'text-text-primary hover:bg-fill-hover'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <FileText size={12} className="flex-shrink-0" />
                        <span className="truncate">
                          {file.scope === 'global' ? 'Global' : file.projectName || 'Project'}
                        </span>
                      </div>
                      <span className="text-text-tertiary text-[10px] capitalize">{file.scope}</span>
                    </button>
                  ))
                )}
              </div>

              {/* Editor */}
              <div className="flex-1 flex flex-col">
                {claudeMd.selected ? (
                  <>
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                      <span className="text-text-secondary text-[11px] truncate">{claudeMd.selected.path}</span>
                      <button
                        onClick={claudeMd.save}
                        disabled={!claudeMd.canSave}
                        className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/20 disabled:opacity-40 transition-colors"
                      >
                        <Save size={11} />
                        {claudeMd.saving ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                    {claudeMd.loading ? (
                      <div className="flex-1 flex items-center justify-center">
                        <RotateCw size={16} className="text-text-tertiary animate-spin" />
                      </div>
                    ) : (
                      <textarea
                        value={claudeMd.content}
                        onChange={(e) => claudeMd.edit(e.target.value)}
                        className="flex-1 bg-bg-primary p-3 text-text-primary text-[12px] font-mono resize-none focus:outline-none"
                        spellCheck={false}
                      />
                    )}
                  </>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-text-tertiary text-[12px]">
                    Select a file to edit
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'memory' && (
            <>
              {/* File List */}
              <div className="relay-memory-rail w-52 border-r border-border overflow-y-auto p-2 flex-shrink-0">
                {Object.keys(memoryByProject).length === 0 ? (
                  <p className="text-text-tertiary text-[11px] text-center py-4">No memory files found</p>
                ) : (
                  Object.entries(memoryByProject).map(([project, files]) => (
                    <div key={project} className="mb-2">
                      <div className="flex items-center gap-1 px-2 py-1 text-text-secondary text-[10px] font-medium uppercase tracking-wider">
                        <ChevronRight size={10} />
                        <span className="truncate">{project}</span>
                      </div>
                      {files.map((file) => (
                        <button
                          key={file.path}
                          onClick={() => memory.select(file)}
                          className={`w-full text-left p-2 rounded-md text-[12px] mb-0.5 transition-colors ${
                            memory.selected?.path === file.path
                              ? 'bg-accent-primary/10 text-accent-primary'
                              : 'text-text-primary hover:bg-fill-hover'
                          }`}
                        >
                          <div className="flex items-center gap-1">
                            <Brain size={12} className="flex-shrink-0" />
                            <span className="truncate">{file.name}</span>
                          </div>
                          <span className="text-text-tertiary text-[10px]">
                            {file.size > 1024 ? `${(file.size / 1024).toFixed(1)}KB` : `${file.size}B`}
                          </span>
                        </button>
                      ))}
                    </div>
                  ))
                )}
              </div>

              {/* Editor */}
              <div className="flex-1 flex flex-col">
                {memory.selected ? (
                  <>
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                      <span className="text-text-secondary text-[11px] truncate">{memory.selected.name}</span>
                      <button
                        onClick={memory.save}
                        disabled={!memory.canSave}
                        className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/20 disabled:opacity-40 transition-colors"
                      >
                        <Save size={11} />
                        {memory.saving ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                    {memory.loading ? (
                      <div className="flex-1 flex items-center justify-center">
                        <RotateCw size={16} className="text-text-tertiary animate-spin" />
                      </div>
                    ) : (
                      <textarea
                        value={memory.content}
                        onChange={(e) => memory.edit(e.target.value)}
                        className="flex-1 bg-bg-primary p-3 text-text-primary text-[12px] font-mono resize-none focus:outline-none"
                        spellCheck={false}
                      />
                    )}
                  </>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-text-tertiary text-[12px]">
                    Select a memory file to view/edit
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'rules' && (
            <>
              <div className="relay-memory-rail w-48 border-r border-border overflow-y-auto p-2 flex-shrink-0">
                {ruleFiles.length === 0 ? (
                  <p className="text-text-tertiary text-[11px] text-center py-4">No rule files found</p>
                ) : (
                  ruleFiles.map((file) => (
                    <button
                      key={file.path}
                      onClick={() => rule.select(file)}
                      className={`w-full text-left p-2 rounded-md text-[12px] mb-0.5 transition-colors ${
                        rule.selected?.path === file.path
                          ? 'bg-accent-primary/10 text-accent-primary'
                          : 'text-text-primary hover:bg-fill-hover'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <BookOpen size={12} className="flex-shrink-0" />
                        <span className="truncate">{file.name}</span>
                      </div>
                    </button>
                  ))
                )}
              </div>

              <div className="flex-1 flex flex-col">
                {rule.selected ? (
                  <>
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                      <span className="text-text-secondary text-[11px] truncate">{rule.selected.name}</span>
                      <button
                        onClick={rule.save}
                        disabled={!rule.canSave}
                        className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/20 disabled:opacity-40 transition-colors"
                      >
                        <Save size={11} />
                        {rule.saving ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                    {rule.loading ? (
                      <div className="flex-1 flex items-center justify-center">
                        <RotateCw size={16} className="text-text-tertiary animate-spin" />
                      </div>
                    ) : (
                      <textarea
                        value={rule.content}
                        onChange={(e) => rule.edit(e.target.value)}
                        className="flex-1 bg-bg-primary p-3 text-text-primary text-[12px] font-mono resize-none focus:outline-none"
                        spellCheck={false}
                      />
                    )}
                  </>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-text-tertiary text-[12px]">
                    Select a rule file to view/edit
                  </div>
                )}
              </div>
            </>
          )}
          </>}
        </div>

        {/* Error display */}
        {error && (
          <div className="px-4 py-2 border-t border-border">
            <p className="text-error text-[11px]">{error}</p>
          </div>
        )}
    </Modal>
  );
}

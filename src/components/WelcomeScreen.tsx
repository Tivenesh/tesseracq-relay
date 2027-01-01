import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowRight, ChevronDown, Folder, FolderOpen, History, SlidersHorizontal, Terminal } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { allAgentSpecs, type AgentKind } from '../lib/agents';
import { knownRepoPaths, type TaskProfile } from '../lib/tasks';
import { reportInvokeFailure } from '../lib/errorReporter';
import { AgentRoute } from './relay/AgentRoute';
import { RelayIsland } from './relay/RelayIsland';
import { RelaySculpture } from './relay/RelaySculpture';
import './WelcomeScreen.css';

const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

export function WelcomeScreen() {
  const openNewTaskModal = useAppStore(s => s.openNewTaskModal);
  const openNewTerminalModal = useAppStore(s => s.openNewTerminalModal);
  const openSessionHistory = useAppStore(s => s.openSessionHistory);
  const openProfileModal = useAppStore(s => s.openProfileModal);
  const profileModalOpen = useAppStore(s => s.profileModalOpen);
  useAgentRegistryStore(s => s.customAgents);
  const specs = allAgentSpecs();
  const [title, setTitle] = useState('');
  const [repoPath, setRepoPath] = useState(() => knownRepoPaths()[0] ?? '');
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [nextAgent, setNextAgent] = useState<AgentKind>('codex');
  const [projects, setProjects] = useState<TaskProfile[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [folderError, setFolderError] = useState('');
  const mounted = useRef(false);
  const folderRequest = useRef(0);
  const selectedAgent = specs.some(spec => spec.kind === agent) ? agent : 'claude';
  const selectedNextAgent = specs.some(spec => spec.kind === nextAgent) && nextAgent !== selectedAgent
    ? nextAgent : (specs.find(spec => spec.kind !== selectedAgent)?.kind ?? selectedAgent);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; folderRequest.current += 1; };
  }, []);

  useEffect(() => {
    if (profileModalOpen) return;
    let cancelled = false;
    setProjects([]);
    invoke<TaskProfile[]>('get_profiles').then(list => {
      if (!cancelled) setProjects(list.filter(project => project.working_directory.trim() !== ''));
    }).catch(err => {
      if (!cancelled) reportInvokeFailure('get_profiles', err);
    });
    return () => { cancelled = true; };
  }, [profileModalOpen]);

  const browse = async () => {
    const request = ++folderRequest.current;
    setBrowsing(true);
    setFolderError('');
    try {
      const path = await open({ directory: true, multiple: false, defaultPath: repoPath || undefined });
      if (mounted.current && request === folderRequest.current && typeof path === 'string') setRepoPath(path);
    } catch (err) {
      if (mounted.current && request === folderRequest.current) {
        setFolderError('Could not open the folder picker. Try again.');
        reportInvokeFailure('dialog_open_directory', err);
      }
    } finally {
      if (mounted.current && request === folderRequest.current) setBrowsing(false);
    }
  };

  const selectProject = (project: TaskProfile) => {
    // An older native picker response must not replace this explicit choice.
    folderRequest.current += 1;
    setBrowsing(false);
    setFolderError('');
    setRepoPath(project.working_directory);
    if (specs.some(spec => spec.kind === project.agent)) setAgent(project.agent);
  };

  const projectList = <div className="relay-home-projects">
    {projects.length > 0 ? <>
      <div className="relay-home-section-heading"><h2>Project folders</h2><span>Saved profiles</span></div>
      {projects.map(project => <button type="button" key={project.id} onClick={() => selectProject(project)}
        className="relay-home-project" aria-label={`Use folder ${project.name}`}
        aria-pressed={repoPath === project.working_directory} title="Use this folder and agent. Choose a full profile in task review.">
        <Folder size={15} aria-hidden="true" /><span className="relay-home-project-name">{project.name}</span>
        <span className="relay-home-project-path" title={project.working_directory}>{project.working_directory}</span><ArrowRight size={14} aria-hidden="true" />
      </button>)}
    </> : <p className="relay-island-empty">Saved project folders appear here. Choose a folder below, or add one in Profiles.</p>}
    <button type="button" className="relay-home-tray-action" onClick={() => openProfileModal()}>
      <SlidersHorizontal size={14} aria-hidden="true" />Manage profiles<ArrowRight size={13} aria-hidden="true" />
    </button>
  </div>;

  return (
    <section className="relay-home" aria-labelledby="relay-home-heading">
      <div className="relay-home-island-slot">
        <RelayIsland from={selectedAgent} to={selectedNextAgent} tabs={[
          { label: 'Start a task' },
          { label: 'Projects', content: projectList },
          { label: 'History', content: <div className="relay-home-history-tray">
            <History size={19} aria-hidden="true" /><p>Pick up an earlier session from your local history.</p>
            <button type="button" onClick={openSessionHistory}>Open session history<ArrowRight size={14} aria-hidden="true" /></button>
          </div> },
        ]} />
      </div>
      <div className="relay-home-main">
        <div className="relay-home-content">
          <p className="relay-home-eyebrow"><span aria-hidden="true" />Ready to start</p>
          <h1 id="relay-home-heading">What are you<br /> working on?</h1>
          <p className="relay-home-description">Choose who starts the task and who can pick it up next.</p>
          <form className="relay-home-task" onSubmit={event => {
            event.preventDefault();
            if (title.trim() && !browsing) openNewTaskModal(repoPath || null, {
              title: title.trim(), agent: selectedAgent, nextAgent: selectedNextAgent,
            });
          }}>
            <div className="relay-home-composer">
              <label htmlFor="home-task" className="sr-only">Describe your task</label>
              <textarea id="home-task" value={title} onChange={event => setTitle(event.target.value)}
                placeholder="Describe what you want to build or fix" rows={2} />
              <button type="button" className="relay-home-folder" onClick={() => void browse()} disabled={browsing}
                title={repoPath || 'Choose a project folder'} aria-label={repoPath ? `Project folder: ${repoPath}` : 'Choose a project folder'}>
                <FolderOpen size={15} aria-hidden="true" /><span>{browsing ? 'Choosing folder' : repoPath ? folderName(repoPath) : 'Choose folder'}</span><ChevronDown size={12} aria-hidden="true" />
              </button>
            </div>
            {folderError && <p className="relay-home-error" role="alert">{folderError}</p>}
            <AgentRoute from={selectedAgent} to={selectedNextAgent} onChange={(from, to) => { setAgent(from); setNextAgent(to); }} />
            <div className="relay-home-actions">
              <button className="relay-home-submit" type="submit" disabled={!title.trim() || browsing}>
                Review task<ArrowRight size={18} aria-hidden="true" />
              </button>
              <span>Review before anything runs.</span>
            </div>
          </form>
        </div>
        <div className="relay-home-sculpture"><RelaySculpture from={selectedAgent} to={selectedNextAgent} /></div>
      </div>
      <nav className="relay-home-shortcuts" aria-label="Workspace shortcuts">
        <button type="button" aria-label="New session" onClick={() => openNewTerminalModal(selectedAgent)}><span className="relay-home-shortcut-icon"><Terminal size={20} aria-hidden="true" /></span><span><b>New session</b><small>Open an agent directly</small></span><ArrowRight size={15} aria-hidden="true" /></button>
        <button type="button" aria-label="Session history" onClick={openSessionHistory}><span className="relay-home-shortcut-icon"><History size={20} aria-hidden="true" /></span><span><b>Session history</b><small>Pick up where you left off</small></span><ArrowRight size={15} aria-hidden="true" /></button>
        <button type="button" aria-label="Profiles" onClick={() => openProfileModal()}><span className="relay-home-shortcut-icon"><SlidersHorizontal size={20} aria-hidden="true" /></span><span><b>Profiles</b><small>Your saved workspaces</small></span><ArrowRight size={15} aria-hidden="true" /></button>
      </nav>
    </section>
  );
}

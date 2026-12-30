import { useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowRight, ChevronDown, Folder, FolderOpen, History, SlidersHorizontal, Terminal } from 'lucide-react';
import { useAppStore } from '../store/appStore';
import { useAgentRegistryStore } from '../store/agentRegistryStore';
import { allAgentSpecs, type AgentKind } from '../lib/agents';
import { knownRepoPaths, type TaskProfile } from '../lib/tasks';
import { reportInvokeFailure } from '../lib/errorReporter';
import { BrandIcon } from './BrandIcon';
import './WelcomeScreen.css';

/** Static twisted ribbon: forty fine paths, one fade, no animation or canvas. */
function HomeRibbon() {
  const fade = useId();
  return (
    <svg className="relay-home-ribbon" viewBox="0 0 360 200" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={fade} x1="0" y1="100" x2="360" y2="100" gradientUnits="userSpaceOnUse">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset="0.2" stopColor="white" stopOpacity="0.85" />
          <stop offset="0.5" stopColor="white" />
          <stop offset="0.8" stopColor="white" stopOpacity="0.85" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id={`${fade}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width="360" height="200">
          <rect width="360" height="200" fill={`url(#${fade})`} />
        </mask>
      </defs>
      <g mask={`url(#${fade}-mask)`} stroke="currentColor" strokeWidth="0.8">
      {Array.from({ length: 40 }, (_, i) => (
        <path key={i}
          d={`M -20 ${138 + i * 1.3} C 65 ${180 - i * 2.8}, 84 ${5 + i * 4}, 170 ${72 + i * 1.3} S 282 ${185 - i * 2.4}, 380 ${36 + i * 1.45}`} />
      ))}
      </g>
    </svg>
  );
}

const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

export function WelcomeScreen() {
  const openNewTaskModal = useAppStore((s) => s.openNewTaskModal);
  const openNewTerminalModal = useAppStore((s) => s.openNewTerminalModal);
  const openSessionHistory = useAppStore((s) => s.openSessionHistory);
  const openProfileModal = useAppStore((s) => s.openProfileModal);
  const profileModalOpen = useAppStore((s) => s.profileModalOpen);
  // Registry changes must also refresh native select options for local agents.
  useAgentRegistryStore((s) => s.customAgents);
  const specs = allAgentSpecs();
  const [title, setTitle] = useState('');
  const [repoPath, setRepoPath] = useState(() => knownRepoPaths()[0] ?? '');
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [projects, setProjects] = useState<TaskProfile[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [folderError, setFolderError] = useState('');
  const mounted = useRef(false);
  const folderRequest = useRef(0);
  const selectedAgent = specs.some((s) => s.kind === agent) ? agent : 'claude';

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; folderRequest.current += 1; };
  }, []);

  useEffect(() => {
    if (profileModalOpen) return;
    let cancelled = false;
    // Profiles can change in an overlay while Home and its draft stay mounted.
    setProjects([]);
    invoke<TaskProfile[]>('get_profiles').then((list) => {
      if (!cancelled) setProjects(list.filter((p) => p.working_directory.trim() !== ''));
    }).catch((err) => {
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
    // A late native picker response must not undo this explicit selection.
    folderRequest.current += 1;
    setBrowsing(false);
    setFolderError('');
    setRepoPath(project.working_directory);
    if (specs.some((s) => s.kind === project.agent)) setAgent(project.agent);
  };

  return (
    <section className="relay-home" aria-labelledby="relay-home-heading">
      <div className="relay-home-content">
        <header className="relay-home-heading">
          <div className="relay-home-heading-copy">
            <h1 id="relay-home-heading">What are you<br /> working on?</h1>
          </div>
          <HomeRibbon />
        </header>

        <form className="relay-home-composer" onSubmit={(e) => {
          e.preventDefault();
          if (title.trim() && !browsing) openNewTaskModal(repoPath || null, { title: title.trim(), agent: selectedAgent });
        }}>
          <label htmlFor="home-task" className="sr-only">Describe your task</label>
          <textarea id="home-task" value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="Describe what you want to build or fix…" rows={3} />
          <div className="relay-home-composer-bar">
            <div className="relay-home-context">
              <button type="button" className="relay-home-folder" onClick={() => void browse()} disabled={browsing}
                title={repoPath || 'Choose a project folder'} aria-label={repoPath ? `Project folder: ${repoPath}` : 'Choose a project folder'}>
                <FolderOpen size={15} /><span>{browsing ? 'Choosing folder…' : repoPath ? folderName(repoPath) : 'Choose folder'}</span><ChevronDown size={12} />
              </button>
              <span className="relay-home-context-seam" aria-hidden="true" />
              <label className="relay-home-agent">
                <BrandIcon kind={selectedAgent} size={16} />
                <select aria-label="Task agent" value={selectedAgent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
                  {specs.map((spec) => <option key={spec.kind} value={spec.kind}>{spec.displayName}</option>)}
                </select>
                <ChevronDown size={12} aria-hidden="true" />
              </label>
            </div>
            <button className="relay-home-submit" type="submit" disabled={!title.trim() || browsing}>
              Review task <ArrowRight size={16} />
            </button>
          </div>
        </form>
        {folderError && <p className="relay-home-error" role="alert">{folderError}</p>}

        <nav className="relay-home-shortcuts" aria-label="Workspace shortcuts">
          <button type="button" onClick={() => openNewTerminalModal(selectedAgent)}><Terminal size={16} /><span>New session</span><ArrowRight size={13} /></button>
          <button type="button" onClick={openSessionHistory}><History size={16} /><span>Session history</span><ArrowRight size={13} /></button>
          <button type="button" onClick={() => openProfileModal()}><SlidersHorizontal size={16} /><span>Profiles</span><ArrowRight size={13} /></button>
        </nav>

        {projects.length > 0 && <section className="relay-home-projects" aria-labelledby="home-projects-heading">
          <div className="relay-home-section-heading"><h2 id="home-projects-heading">Project folders</h2><span>From saved profiles</span></div>
          {projects.slice(0, 3).map((project) => (
            <button type="button" key={project.id} onClick={() => selectProject(project)} className="relay-home-project"
              aria-label={`Use folder ${project.name}`} aria-pressed={repoPath === project.working_directory} title="Use this folder and agent. Choose a full profile in task review.">
              <Folder size={15} /><span className="relay-home-project-name">{project.name}</span>
              <span className="relay-home-project-path" title={project.working_directory}>{project.working_directory}</span><ArrowRight size={14} />
            </button>
          ))}
        </section>}
      </div>
    </section>
  );
}

import { allAgentSpecs, type AgentKind } from './agents';
import { useTerminalStore } from '../store/terminalStore';

// Session IDs and agent kinds only. Never store task text, and never persist.
const receivers = new Map<string, AgentKind>();
const MAX_RECEIVER_PREFERENCES = 128;

export function nextAgentFor(from: AgentKind, preferred?: AgentKind): AgentKind {
  const specs = allAgentSpecs();
  if (preferred && preferred !== from && specs.some(s => s.kind === preferred)) return preferred;
  return specs.find(s => s.kind !== from)?.kind ?? from;
}

function pruneReceivers() {
  const terminals = useTerminalStore.getState().terminals;
  for (const id of receivers.keys()) if (!terminals.has(id)) receivers.delete(id);
}

export function rememberHandoffReceiver(sessionId: string, receiver: AgentKind): void {
  pruneReceivers();
  if (!useTerminalStore.getState().terminals.has(sessionId)) return;
  receivers.delete(sessionId);
  if (!allAgentSpecs().some(s => s.kind === receiver)) return;
  receivers.set(sessionId, receiver);
  while (receivers.size > MAX_RECEIVER_PREFERENCES) receivers.delete(receivers.keys().next().value!);
}

export function handoffReceiverFor(sessionId: string, from: AgentKind): AgentKind {
  pruneReceivers();
  const saved = receivers.get(sessionId);
  // Live handoffs can deliberately continue with another instance of the same agent.
  if (saved && allAgentSpecs().some(s => s.kind === saved)) return saved;
  receivers.delete(sessionId);
  return nextAgentFor(from);
}

useTerminalStore.subscribe((state, previous) => {
  if (state.terminals !== previous.terminals) pruneReceivers();
});

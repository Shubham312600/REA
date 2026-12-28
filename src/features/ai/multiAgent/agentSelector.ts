import type { AgentId, AgentMode, RunPreferences } from './types.ts';

export interface AgentSelectionInput {
  userRequest: string;
  agentMode: AgentMode;
  hasActiveProject: boolean;
  preferences?: Partial<RunPreferences>;
}

export interface AgentSelectionDecision {
  mode: 'single' | 'multi';
  leadAgent: 'lead';
  selectedAgents: AgentId[];
  reason: string;
  suggestedPhases: string[];
}

const EDIT_OR_FIX_RE = /\b(fix|patch|edit|refactor|modify|change|update|implement|add|remove|delete|rename|replace|customize|adjust|disable|enable|write|create|override|revert|restore|export|push|rebuild|rewrite)\b|\b(turn\s+(?:on|off)|make\s+(?:it|this|the)|set\s+\S+\s+to)\b/i;
const RESEARCH_RE = /\b(compatibility|android\s+\d+|api\s+\d+|sdk\s+\d+|deprecated|documentation|docs|library|migration|compare\s+approach|best\s+practice|behavior|behaviour|support)\b/i;
const AUDIT_OR_COMPLEX_RE = /\b(audit|security|permission|packer|vulnerability|defect|root\s*cause|deep|complete|thorough|analyze\s+all|inspect\s+all|call\s*graph|native|sqlite|verify|test|review)\b/i;

/**
 * Deterministic request-to-agent selector shared by UI preview and server orchestrator.
 * Selects strictly from the 5 core agents (never a standalone Security Agent).
 */
export function selectAgentsForRequest(input: AgentSelectionInput): AgentSelectionDecision {
  const text = input.userRequest.trim();
  const prefs: RunPreferences = {
    includeResearch: input.preferences?.includeResearch ?? true,
    includeIndependentReview: input.preferences?.includeIndependentReview ?? true,
    runAvailableTests: input.preferences?.runAvailableTests ?? true,
  };

  if (input.agentMode === 'single') {
    return {
      mode: 'single',
      leadAgent: 'lead',
      selectedAgents: ['lead'],
      reason: 'Single-agent mode explicitly requested.',
      suggestedPhases: ['execute', 'finalize'],
    };
  }

  const wantsEdit = EDIT_OR_FIX_RE.test(text);
  const wantsResearch = RESEARCH_RE.test(text);
  const wantsAudit = AUDIT_OR_COMPLEX_RE.test(text);

  if (
    input.agentMode === 'auto' &&
    text.length <= 120 &&
    !wantsEdit &&
    !wantsResearch &&
    !wantsAudit
  ) {
    return {
      mode: 'single',
      leadAgent: 'lead',
      selectedAgents: ['lead'],
      reason: 'Simple lookup or brief question — handled directly by Lead AI for speed.',
      suggestedPhases: ['execute', 'finalize'],
    };
  }

  const selected = new Set<AgentId>(['lead', 'developer']);
  const phases: string[] = ['plan', 'investigate'];

  if (wantsEdit) {
    phases.push('propose_changes');
  }

  if (prefs.includeResearch && (wantsResearch || input.agentMode === 'multi')) {
    selected.add('research');
    phases.push('research');
  }

  if (prefs.includeIndependentReview && (wantsEdit || wantsAudit || input.agentMode === 'multi')) {
    selected.add('reviewer');
    phases.push('review');
  }

  if (prefs.runAvailableTests && (wantsEdit || wantsAudit || input.agentMode === 'multi')) {
    selected.add('testing');
    phases.push('test');
  }

  phases.push('finalize');

  const reasons: string[] = [];
  if (wantsEdit) reasons.push('code/working-copy changes requested');
  if (wantsResearch) reasons.push('platform compatibility/docs research detected');
  if (wantsAudit) reasons.push('multi-step inspection or verification requested');
  if (reasons.length === 0) reasons.push('multi-agent mode enabled');

  return {
    mode: 'multi',
    leadAgent: 'lead',
    selectedAgents: Array.from(selected),
    reason: `Coordinating ${selected.size} core agents (${reasons.join('; ')}).`,
    suggestedPhases: phases,
  };
}

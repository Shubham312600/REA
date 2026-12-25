import type {
  PreviewEvidenceSource,
  PreviewInteractionEvent,
  PreviewIrNode,
} from '../../core/models';
import { createSimulatedInteractionEvent } from './previewContracts';

export const MAX_SIMULATION_EVENTS = 100;

export interface PreviewSimulationState {
  textByNode: Record<string, string>;
  checkedByNode: Record<string, boolean>;
  seekByNode: Record<string, number>;
  selectedIndexByNode: Record<string, number>;
  activeTabByNode: Record<string, number>;
  events: PreviewInteractionEvent[];
}

export function createInitialSimulationState(): PreviewSimulationState {
  return {
    textByNode: {},
    checkedByNode: {},
    seekByNode: {},
    selectedIndexByNode: {},
    activeTabByNode: {},
    events: [],
  };
}

function appendEvent(
  state: PreviewSimulationState,
  event: PreviewInteractionEvent,
): PreviewSimulationState {
  const nextEvents = [event, ...state.events].slice(0, MAX_SIMULATION_EVENTS);
  return { ...state, events: nextEvents };
}

export function simulateTapAction(params: {
  state: PreviewSimulationState;
  screenId: string;
  node: PreviewIrNode;
  overrideDestinationId?: string;
  nowMs?: number;
}): {
  state: PreviewSimulationState;
  navigateToTargetId: string | null;
  message: string;
} {
  const { state, screenId, node, overrideDestinationId, nowMs } = params;
  const staticDest = node.interactionDescriptor?.staticDestination;
  const targetId = staticDest ?? overrideDestinationId ?? null;
  const origin: PreviewEvidenceSource = staticDest
    ? 'NAVIGATION_GRAPH'
    : overrideDestinationId
    ? 'USER_OVERRIDE'
    : 'SYNTHETIC_PLACEHOLDER';

  const message = staticDest
    ? `Simulated tap on ${node.displayLabel} → static destination "${staticDest}".`
    : overrideDestinationId
    ? `Simulated tap on ${node.displayLabel} → user-linked preview destination "${overrideDestinationId}".`
    : `Simulated tap on ${node.displayLabel}. No static navigation evidence found.`;

  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: node.id,
    action: targetId ? 'NAVIGATE' : 'TAP',
    result: message,
    evidenceOrigin: origin,
    nowMs,
  });

  return {
    state: appendEvent(state, event),
    navigateToTargetId: targetId,
    message,
  };
}

export function simulateTextInputAction(params: {
  state: PreviewSimulationState;
  screenId: string;
  node: PreviewIrNode;
  value: string;
  nowMs?: number;
}): PreviewSimulationState {
  const { state, screenId, node, value, nowMs } = params;
  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: node.id,
    action: 'TEXT_INPUT',
    result: `Local preview text updated (${value.length} char${value.length === 1 ? '' : 's'}).`,
    evidenceOrigin: 'DECODED_XML_LAYOUT',
    nowMs,
  });
  return appendEvent(
    { ...state, textByNode: { ...state.textByNode, [node.id]: value } },
    event,
  );
}

export function simulateToggleAction(params: {
  state: PreviewSimulationState;
  screenId: string;
  node: PreviewIrNode;
  nextChecked: boolean;
  nowMs?: number;
}): PreviewSimulationState {
  const { state, screenId, node, nextChecked, nowMs } = params;
  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: node.id,
    action: 'TOGGLE',
    result: `Simulated toggle ${node.displayLabel} → ${nextChecked ? 'ON' : 'OFF'}.`,
    evidenceOrigin: 'DECODED_XML_LAYOUT',
    nowMs,
  });
  return appendEvent(
    { ...state, checkedByNode: { ...state.checkedByNode, [node.id]: nextChecked } },
    event,
  );
}

export function simulateSeekAction(params: {
  state: PreviewSimulationState;
  screenId: string;
  node: PreviewIrNode;
  value: number;
  nowMs?: number;
}): PreviewSimulationState {
  const { state, screenId, node, value, nowMs } = params;
  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: node.id,
    action: 'SEEK',
    result: `Simulated SeekBar value on ${node.displayLabel} → ${value}.`,
    evidenceOrigin: 'DECODED_XML_LAYOUT',
    nowMs,
  });
  return appendEvent(
    { ...state, seekByNode: { ...state.seekByNode, [node.id]: value } },
    event,
  );
}

export function simulateSpinnerSelectAction(params: {
  state: PreviewSimulationState;
  screenId: string;
  node: PreviewIrNode;
  index: number;
  optionLabel: string;
  nowMs?: number;
}): PreviewSimulationState {
  const { state, screenId, node, index, optionLabel, nowMs } = params;
  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: node.id,
    action: 'SELECT',
    result: `Selected static option "${optionLabel}" on ${node.displayLabel}.`,
    evidenceOrigin: 'DECODED_XML_LAYOUT',
    nowMs,
  });
  return appendEvent(
    { ...state, selectedIndexByNode: { ...state.selectedIndexByNode, [node.id]: index } },
    event,
  );
}

export function simulateTabSelectAction(params: {
  state: PreviewSimulationState;
  screenId: string;
  node: PreviewIrNode;
  tabIndex: number;
  nowMs?: number;
}): PreviewSimulationState {
  const { state, screenId, node, tabIndex, nowMs } = params;
  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: node.id,
    action: 'TAB',
    result: `Switched local preview tab index → ${tabIndex}.`,
    evidenceOrigin: 'DECODED_XML_LAYOUT',
    nowMs,
  });
  return appendEvent(
    { ...state, activeTabByNode: { ...state.activeTabByNode, [node.id]: tabIndex } },
    event,
  );
}

export function resetPreviewSimulationState(screenId: string, nowMs?: number): PreviewSimulationState {
  const event = createSimulatedInteractionEvent({
    screenId,
    nodeId: 'preview_root',
    action: 'RESET',
    result: 'Preview simulation state reset to decoded defaults.',
    evidenceOrigin: 'SYNTHETIC_PLACEHOLDER',
    nowMs,
  });
  return {
    ...createInitialSimulationState(),
    events: [event],
  };
}

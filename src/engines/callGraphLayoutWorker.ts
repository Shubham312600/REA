import type { CallGraphEdge, CallGraphNode } from '../core/models';
import { computeDeterministicLayout } from './callGraphEngine';

const MAX_WORKER_NODES = 5_000;
const MAX_WORKER_EDGES = 20_000;

interface LayoutRequest {
  requestId: number;
  nodes: CallGraphNode[];
  edges: CallGraphEdge[];
}

function isValidRequest(data: unknown): data is LayoutRequest {
  if (!data || typeof data !== 'object') return false;
  const d = data as Partial<LayoutRequest>;
  return (
    typeof d.requestId === 'number' &&
    Number.isFinite(d.requestId) &&
    Array.isArray(d.nodes) &&
    Array.isArray(d.edges) &&
    d.nodes.length <= MAX_WORKER_NODES &&
    d.edges.length <= MAX_WORKER_EDGES
  );
}

self.onmessage = (event: MessageEvent<unknown>) => {
  if (!isValidRequest(event.data)) {
    const reqId =
      event.data && typeof event.data === 'object' && 'requestId' in event.data && typeof event.data.requestId === 'number'
        ? event.data.requestId
        : -1;
    self.postMessage({ requestId: reqId, error: 'INVALID_LAYOUT_REQUEST' });
    return;
  }
  const { requestId, nodes, edges } = event.data;
  try {
    const layout = computeDeterministicLayout(nodes, edges);
    self.postMessage({ requestId, layout });
  } catch {
    self.postMessage({ requestId, error: 'LAYOUT_COMPUTATION_FAILED' });
  }
};

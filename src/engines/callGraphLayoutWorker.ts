import type { CallGraphEdge, CallGraphNode } from '../core/models';
import { computeDeterministicLayout } from './callGraphEngine';

interface LayoutRequest {
  requestId: number;
  nodes: CallGraphNode[];
  edges: CallGraphEdge[];
}

self.onmessage = (event: MessageEvent<LayoutRequest>) => {
  const { requestId, nodes, edges } = event.data;
  const layout = computeDeterministicLayout(nodes, edges);
  self.postMessage({ requestId, layout });
};

export { GraphView, type GraphViewOptions } from './view.js';
export { GraphSource, type GraphSourceOptions, type NeighborsResponse, type EntityDetail } from './client.js';
export { SandraGraphElement, registerSandraGraphElement } from './element.js';
export { THEMES } from './styles.js';

import { registerSandraGraphElement } from './element.js';
import { GraphView, type GraphViewOptions } from './view.js';

/** Mount a graph view into any element. Returns the view instance. */
export function createGraphView(container: HTMLElement, options: GraphViewOptions): GraphView {
  return new GraphView(container, options);
}

// auto-register <sandra-graph> in browser contexts (harmless if unused)
registerSandraGraphElement();

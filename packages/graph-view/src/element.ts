/**
 * <sandra-graph> custom element — declarative wrapper around GraphView.
 *
 *   <script src="graph-view.global.js"></script>
 *   <sandra-graph endpoint="http://127.0.0.1:4820" seed-search="Ada"
 *                 theme="dark" style="height: 480px"></sandra-graph>
 *
 * Attributes: endpoint, token, theme (dark|light), seed-concept-id,
 * seed-search, depth, searchable ("false" to hide), inspector ("false" to hide).
 */
import { GraphView } from './view.js';

export class SandraGraphElement extends HTMLElement {
  static observedAttributes = [
    'endpoint',
    'token',
    'theme',
    'seed-concept-id',
    'seed-search',
    'depth',
    'searchable',
    'inspector',
  ];

  private view: GraphView | null = null;

  connectedCallback(): void {
    if (!this.style.height && !this.getAttribute('style')?.includes('height')) {
      this.style.height = '420px';
    }
    this.mount();
  }

  disconnectedCallback(): void {
    this.view?.destroy();
    this.view = null;
  }

  attributeChangedCallback(): void {
    if (this.isConnected && this.view) this.mount();
  }

  private mount(): void {
    this.view?.destroy();
    const endpoint = this.getAttribute('endpoint') ?? '';
    const seedId = this.getAttribute('seed-concept-id');
    const depth = this.getAttribute('depth');
    this.view = new GraphView(this, {
      endpoint,
      token: this.getAttribute('token') ?? undefined,
      theme: this.getAttribute('theme') === 'light' ? 'light' : 'dark',
      searchable: this.getAttribute('searchable') !== 'false',
      inspector: this.getAttribute('inspector') !== 'false',
      seedConceptId: seedId ? Number(seedId) : undefined,
      seedSearch: this.getAttribute('seed-search') ?? undefined,
      depth: depth ? Number(depth) : undefined,
      onSelect: (node) => {
        this.dispatchEvent(new CustomEvent('sandra-select', { detail: node, bubbles: true }));
      },
    });
  }

  /** Programmatic access to the underlying view (expand, clear, relayout…). */
  get graphView(): GraphView | null {
    return this.view;
  }
}

export function registerSandraGraphElement(tagName = 'sandra-graph'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, SandraGraphElement);
  }
}

/**
 * GraphView — the embeddable Sandra graph browser. Framework-agnostic:
 * renders into any container (inside a Shadow DOM), talks to a sandra-ui
 * bridge, expand-on-click exploration with a compact inspector.
 */
import cytoscape, { type Core, type StylesheetJson } from 'cytoscape';
// @ts-expect-error cytoscape-fcose ships no types
import fcose from 'cytoscape-fcose';
import { GraphSource, type EntityDetail, type GraphSourceOptions, type NeighborsResponse } from './client.js';
import { css, THEMES, type ThemeVars } from './styles.js';

let fcoseRegistered = false;

export interface GraphViewOptions extends GraphSourceOptions {
  /** 'dark' (default) or 'light'. */
  theme?: 'dark' | 'light';
  /** Show the search toolbar (default true). */
  searchable?: boolean;
  /** Show the side inspector panel (default true). */
  inspector?: boolean;
  /** Concept id to load immediately. */
  seedConceptId?: number;
  /** Search text whose first hit seeds the graph. */
  seedSearch?: string;
  /** Expansion depth per click (default 1, max 3). */
  depth?: number;
  /** Called when a node is selected. */
  onSelect?: (node: { conceptId: number; entityId: number | null; label: string | null }) => void;
}

function cyStyle(t: ThemeVars): StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        color: t.text,
        'font-family': 'IBM Plex Mono, monospace',
        'font-size': 9,
        'text-valign': 'bottom',
        'text-margin-y': 5,
        width: 16,
        height: 16,
        'background-color': t.accent2,
        'border-width': 1,
        'border-color': t.line,
        'text-max-width': '110px',
        'text-wrap': 'ellipsis',
      },
    },
    {
      selector: 'node[kind = "entity"]',
      style: { 'background-color': t.accent, shape: 'round-rectangle', width: 18, height: 18 },
    },
    { selector: 'node[?expanded]', style: { 'border-width': 2.5, 'border-color': t.text } },
    { selector: 'node:selected', style: { 'border-width': 3, 'border-color': t.accent } },
    {
      selector: 'edge',
      style: {
        label: 'data(label)',
        'font-family': 'IBM Plex Mono, monospace',
        'font-size': 8,
        color: t.muted,
        width: 1,
        'line-color': t.line,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': t.muted,
        'arrow-scale': 0.7,
        'curve-style': 'bezier',
        'text-rotation': 'autorotate',
        'text-background-color': t.bg,
        'text-background-opacity': 0.85,
      },
    },
  ];
}

export class GraphView {
  private readonly source: GraphSource;
  private readonly opts: Required<Pick<GraphViewOptions, 'theme' | 'searchable' | 'inspector' | 'depth'>> &
    GraphViewOptions;
  private cy: Core | null = null;
  private shadow: ShadowRoot;
  private els!: {
    search: HTMLInputElement | null;
    suggestions: HTMLDivElement | null;
    count: HTMLSpanElement | null;
    inspector: HTMLDivElement | null;
    error: HTMLDivElement;
    cyContainer: HTMLDivElement;
  };
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(container: HTMLElement, options: GraphViewOptions) {
    if (!fcoseRegistered) {
      cytoscape.use(fcose);
      fcoseRegistered = true;
    }
    this.opts = {
      theme: options.theme ?? 'dark',
      searchable: options.searchable ?? true,
      inspector: options.inspector ?? true,
      depth: Math.min(Math.max(options.depth ?? 1, 1), 3),
      ...options,
    };
    this.source = new GraphSource(options);
    this.shadow = container.shadowRoot ?? container.attachShadow({ mode: 'open' });
    this.render();
    void this.seed();
  }

  private theme(): ThemeVars {
    return THEMES[this.opts.theme];
  }

  private render(): void {
    const t = this.theme();
    this.shadow.innerHTML = '';

    const style = document.createElement('style');
    style.textContent = css(t);
    this.shadow.appendChild(style);

    const root = document.createElement('div');
    root.className = 'root';
    root.style.height = '100%';

    let search: HTMLInputElement | null = null;
    let suggestions: HTMLDivElement | null = null;
    let count: HTMLSpanElement | null = null;

    if (this.opts.searchable) {
      const toolbar = document.createElement('div');
      toolbar.className = 'toolbar';

      search = document.createElement('input');
      search.placeholder = 'Search an entity value or concept shortname…';
      search.addEventListener('input', () => this.onSearchInput(search!.value));
      toolbar.appendChild(search);

      const clear = document.createElement('button');
      clear.textContent = 'clear';
      clear.addEventListener('click', () => this.clear());
      toolbar.appendChild(clear);

      const legend = document.createElement('span');
      legend.className = 'legend';
      legend.innerHTML =
        `<span><span class="dot" style="background:${t.accent}"></span>entity</span>` +
        `<span><span class="dot" style="background:${t.accent2}"></span>concept</span>`;
      toolbar.appendChild(legend);

      count = document.createElement('span');
      count.className = 'count';
      count.textContent = '0 nodes';
      toolbar.appendChild(count);

      suggestions = document.createElement('div');
      suggestions.className = 'suggestions';
      suggestions.style.display = 'none';
      toolbar.appendChild(suggestions);

      root.appendChild(toolbar);
    }

    const body = document.createElement('div');
    body.className = 'body';

    const cyContainer = document.createElement('div');
    cyContainer.className = 'cy';
    body.appendChild(cyContainer);

    let inspector: HTMLDivElement | null = null;
    if (this.opts.inspector) {
      inspector = document.createElement('div');
      inspector.className = 'inspector';
      inspector.innerHTML =
        '<span class="hint">Search to seed the graph, click a node to inspect, double-click to expand.</span>';
      body.appendChild(inspector);
    }

    root.appendChild(body);

    const error = document.createElement('div');
    error.className = 'error';
    error.style.display = 'none';
    root.appendChild(error);
    root.style.position = 'relative';

    this.shadow.appendChild(root);
    this.els = { search, suggestions, count, inspector, error, cyContainer };

    this.cy = cytoscape({ container: cyContainer, style: cyStyle(t), wheelSensitivity: 0.25 });
    this.cy.on('tap', 'node', (evt) => void this.inspect(Number(evt.target.id())));
    this.cy.on('dbltap', 'node', (evt) => void this.expand(Number(evt.target.id())));
  }

  private async seed(): Promise<void> {
    try {
      if (this.opts.seedConceptId) {
        await this.expand(this.opts.seedConceptId);
      } else if (this.opts.seedSearch) {
        const { entities, concepts } = await this.source.search(this.opts.seedSearch);
        const first = entities[0]?.conceptId ?? concepts[0]?.id;
        if (first) await this.expand(first);
      }
    } catch (err) {
      this.showError((err as Error).message);
    }
  }

  private onSearchInput(q: string): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (q.length < 2) {
      this.hideSuggestions();
      return;
    }
    this.searchTimer = setTimeout(() => void this.runSearch(q), 220);
  }

  private async runSearch(q: string): Promise<void> {
    try {
      const { entities, concepts } = await this.source.search(q);
      const box = this.els.suggestions;
      if (!box) return;
      box.innerHTML = '';
      const items = [
        ...entities.map((e) => ({
          id: e.conceptId,
          label: e.matchedValue,
          sub: `entity · ${e.matchedRef ?? ''}${e.file ? ` · ${e.file}` : ''}`,
        })),
        ...concepts.map((c) => ({ id: c.id, label: c.shortname, sub: 'concept' })),
      ];
      for (const item of items.slice(0, 20)) {
        const row = document.createElement('div');
        row.innerHTML = `${escapeHtml(item.label)} <span class="sub">— ${escapeHtml(item.sub)} · #${item.id}</span>`;
        row.addEventListener('click', () => {
          this.hideSuggestions();
          if (this.els.search) this.els.search.value = '';
          void this.expand(item.id);
        });
        box.appendChild(row);
      }
      box.style.display = items.length > 0 ? 'block' : 'none';
    } catch (err) {
      this.showError((err as Error).message);
    }
  }

  private hideSuggestions(): void {
    if (this.els.suggestions) this.els.suggestions.style.display = 'none';
  }

  /** Load a concept's neighborhood into the canvas (public API). */
  async expand(conceptId: number): Promise<void> {
    this.showError(null);
    try {
      const data = await this.source.neighbors(conceptId, this.opts.depth);
      this.merge(data, conceptId);
      await this.inspect(conceptId);
    } catch (err) {
      this.showError((err as Error).message);
    }
  }

  private merge(data: NeighborsResponse, expandedId: number): void {
    const cy = this.cy;
    if (!cy || this.destroyed) return;
    cy.batch(() => {
      for (const n of data.nodes) {
        const id = String(n.conceptId);
        const isEntity = (n.entityId ?? null) !== null || (n.code?.startsWith('A ') ?? false);
        if (cy.getElementById(id).length === 0) {
          cy.add({
            data: {
              id,
              label: n.label ?? n.shortname ?? n.code ?? `#${n.conceptId}`,
              code: n.code,
              entityId: n.entityId ?? undefined,
              kind: isEntity ? 'entity' : 'concept',
              expanded: n.conceptId === expandedId,
            },
          });
        } else if (n.conceptId === expandedId) {
          cy.getElementById(id).data('expanded', true);
        }
      }
      for (const e of data.edges) {
        const id = `t${e.tripletId}`;
        if (
          cy.getElementById(id).length === 0 &&
          cy.getElementById(String(e.from)).length > 0 &&
          cy.getElementById(String(e.to)).length > 0
        ) {
          cy.add({ data: { id, source: String(e.from), target: String(e.to), label: e.verb ?? '' } });
        }
      }
    });
    cy.layout({ name: 'fcose', animate: true, animationDuration: 450, nodeSeparation: 90 } as never).run();
    if (this.els.count) this.els.count.textContent = `${cy.nodes().length} nodes`;
  }

  private async inspect(conceptId: number): Promise<void> {
    const cy = this.cy;
    if (!cy) return;
    const node = cy.getElementById(String(conceptId));
    const entityId = node.data('entityId') as number | undefined;
    const label = (node.data('label') as string | undefined) ?? null;

    this.opts.onSelect?.({ conceptId, entityId: entityId ?? null, label });

    const panel = this.els.inspector;
    if (!panel) return;

    let entity: EntityDetail | null = null;
    if (entityId) entity = await this.source.entity(entityId).catch(() => null);

    const t = this.theme();
    const parts: string[] = [];
    parts.push(
      `<span class="badge ${entity ? 'entity' : ''}">${entity ? 'entity' : 'concept'}</span> ` +
        `<span class="hint">#${conceptId}</span>`,
    );
    parts.push('<dl>');
    if (label) parts.push(`<dt>label</dt><dd>${escapeHtml(label)}</dd>`);
    const code = node.data('code') as string | undefined;
    if (code) parts.push(`<dt>code</dt><dd>${escapeHtml(code)}</dd>`);
    if (entity) {
      for (const [k, v] of Object.entries(entity.refs)) {
        parts.push(`<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`);
      }
    }
    parts.push('</dl>');
    if (entity?.storage) {
      parts.push(`<h4>storage</h4><div class="storage">${escapeHtml(entity.storage)}</div>`);
    }
    if (entity && entity.brothers.length > 0) {
      parts.push('<h4>links</h4>');
      for (const b of entity.brothers) {
        parts.push(
          `<div class="link"><span class="verb">${escapeHtml(b.verb ?? '?')}</span> → ${escapeHtml(b.target ?? '?')}</div>`,
        );
      }
    }
    parts.push(`<button data-action="expand" style="border-color:${t.line}">expand neighbors</button>`);
    panel.innerHTML = parts.join('');
    panel.querySelector('[data-action="expand"]')?.addEventListener('click', () => void this.expand(conceptId));
  }

  private showError(message: string | null): void {
    this.els.error.style.display = message ? 'block' : 'none';
    this.els.error.textContent = message ?? '';
  }

  /** Remove every node/edge from the canvas. */
  clear(): void {
    this.cy?.elements().remove();
    if (this.els.count) this.els.count.textContent = '0 nodes';
    if (this.els.inspector) {
      this.els.inspector.innerHTML =
        '<span class="hint">Search to seed the graph, click a node to inspect, double-click to expand.</span>';
    }
  }

  /** Re-run the layout (e.g. after a container resize). */
  relayout(): void {
    this.cy?.resize();
    this.cy?.layout({ name: 'fcose', animate: false } as never).run();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.cy?.destroy();
    this.cy = null;
    this.shadow.innerHTML = '';
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

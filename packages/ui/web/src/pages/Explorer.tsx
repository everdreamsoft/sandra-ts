import { useEffect, useRef, useState } from 'react';
import cytoscape, { type Core } from 'cytoscape';
// @ts-expect-error no types shipped
import fcose from 'cytoscape-fcose';
import { api, type GraphEdge, type GraphNode } from '../api';

cytoscape.use(fcose);

interface Inspected {
  kind: 'concept' | 'entity';
  conceptId: number;
  shortname?: string | null;
  code?: string | null;
  entity?: Awaited<ReturnType<typeof api.entity>> | null;
}

const CY_STYLE: cytoscape.StylesheetJson = [
  {
    selector: 'node',
    style: {
      label: 'data(label)',
      color: '#d9deea',
      'font-family': 'IBM Plex Mono, monospace',
      'font-size': 9,
      'text-valign': 'bottom',
      'text-margin-y': 5,
      width: 16,
      height: 16,
      'background-color': '#5ccfe6',
      'border-width': 1,
      'border-color': '#2c5e6b',
      'text-max-width': '110px',
      'text-wrap': 'ellipsis',
    },
  },
  {
    selector: 'node[kind = "entity"]',
    style: { 'background-color': '#ffb454', 'border-color': '#8a6430', shape: 'round-rectangle', width: 18, height: 18 },
  },
  {
    selector: 'node[?expanded]',
    style: { 'border-width': 2.5, 'border-color': '#d9deea' },
  },
  {
    selector: 'node:selected',
    style: { 'border-width': 3, 'border-color': '#ffb454', 'background-blacken': -0.2 },
  },
  {
    selector: 'edge',
    style: {
      label: 'data(label)',
      'font-family': 'IBM Plex Mono, monospace',
      'font-size': 8,
      color: '#8a93a8',
      width: 1,
      'line-color': '#232c41',
      'target-arrow-shape': 'triangle',
      'target-arrow-color': '#3a465f',
      'arrow-scale': 0.7,
      'curve-style': 'bezier',
      'text-rotation': 'autorotate',
      'text-background-color': '#0c0f16',
      'text-background-opacity': 0.85,
      'text-background-padding': '1px',
    },
  },
];

export function Explorer({ focusParam }: { focusParam?: string }): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const [inspected, setInspected] = useState<Inspected | null>(null);
  const [seedQuery, setSeedQuery] = useState('');
  const [suggestions, setSuggestions] = useState<Array<{ id: number; label: string; sub: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [nodeCount, setNodeCount] = useState(0);

  useEffect(() => {
    const cy = cytoscape({ container: containerRef.current!, style: CY_STYLE, wheelSensitivity: 0.25 });
    cyRef.current = cy;
    cy.on('tap', 'node', (evt) => {
      const id = Number(evt.target.id());
      void inspect(id);
    });
    cy.on('dbltap', 'node', (evt) => {
      const id = Number(evt.target.id());
      void expand(id);
    });
    return () => cy.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (focusParam && /^\d+$/.test(focusParam)) void expand(Number(focusParam));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusParam]);

  async function inspect(conceptId: number): Promise<void> {
    const cy = cyRef.current!;
    const node = cy.getElementById(String(conceptId));
    const data = node.data() as { label?: string; code?: string; kind?: string };
    let entity: Inspected['entity'] = null;
    const entityId = node.data('entityId') as number | undefined;
    if (entityId) entity = await api.entity(entityId).catch(() => null);
    setInspected({
      kind: entity ? 'entity' : 'concept',
      conceptId,
      shortname: data.label,
      code: data.code,
      entity,
    });
  }

  function mergeGraph(nodes: GraphNode[], edges: GraphEdge[], expandedId?: number): void {
    const cy = cyRef.current!;
    cy.batch(() => {
      for (const n of nodes) {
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
      for (const e of edges) {
        const id = `t${e.tripletId}`;
        if (cy.getElementById(id).length === 0 && cy.getElementById(String(e.from)).length && cy.getElementById(String(e.to)).length) {
          cy.add({ data: { id, source: String(e.from), target: String(e.to), label: e.verb ?? '' } });
        }
      }
    });
    cy.layout({ name: 'fcose', animate: true, animationDuration: 450, nodeSeparation: 90 } as never).run();
    setNodeCount(cy.nodes().length);
  }

  async function expand(conceptId: number): Promise<void> {
    setError(null);
    try {
      const { nodes, edges } = await api.neighbors(conceptId, 1);
      mergeGraph(nodes, edges, conceptId);
      await inspect(conceptId);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function searchSeeds(q: string): Promise<void> {
    setSeedQuery(q);
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    try {
      const { entities, concepts } = await api.search(q);
      setSuggestions([
        ...entities.map((e) => ({ id: e.conceptId, label: e.matchedValue, sub: `entity · ${e.matchedRef ?? ''} · ${e.file ?? ''}` })),
        ...concepts.map((c) => ({ id: c.id, label: c.shortname, sub: 'concept' })),
      ]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function clear(): void {
    cyRef.current?.elements().remove();
    setNodeCount(0);
    setInspected(null);
  }

  return (
    <>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body" style={{ display: 'flex', gap: 10, alignItems: 'center', position: 'relative' }}>
          <input
            style={{ flex: 1 }}
            placeholder="Seed the graph — search an entity value or a concept shortname…"
            value={seedQuery}
            onChange={(e) => void searchSeeds(e.target.value)}
          />
          <button className="ghost" onClick={clear}>
            clear
          </button>
          <div className="legend">
            <span>
              <span className="dot" style={{ background: 'var(--amber)' }} />
              entity
            </span>
            <span>
              <span className="dot" style={{ background: 'var(--cyan)' }} />
              concept
            </span>
            <span className="hint">{nodeCount} nodes · double-click to expand</span>
          </div>
          {suggestions.length > 0 && (
            <div
              style={{
                position: 'absolute',
                top: '100%',
                left: 14,
                right: 14,
                zIndex: 40,
                background: 'var(--panel-2)',
                border: '1px solid var(--line)',
                borderRadius: 6,
                maxHeight: 260,
                overflow: 'auto',
              }}
            >
              {suggestions.map((s, i) => (
                <div
                  key={`${s.id}-${i}`}
                  style={{ padding: '7px 12px', cursor: 'pointer', borderBottom: '1px solid var(--line-soft)' }}
                  onClick={() => {
                    setSuggestions([]);
                    setSeedQuery('');
                    void expand(s.id);
                  }}
                >
                  <span style={{ color: 'var(--text)' }}>{s.label}</span>{' '}
                  <span className="hint">
                    — {s.sub} · #{s.id}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="explorer-grid">
        <div className="card" style={{ height: '100%' }}>
          <div ref={containerRef} id="cy" />
        </div>
        <div className="card inspect">
          <div className="card-head">inspector</div>
          <div className="card-body">
            {!inspected ? (
              <p className="hint">
                Search above to drop a starting node on the canvas, then double-click nodes to unfold their
                neighborhood. Click a node to inspect it here.
              </p>
            ) : (
              <>
                <div style={{ marginBottom: 10 }}>
                  <span className={`chip ${inspected.kind === 'entity' ? 'amber' : 'cyan'}`}>{inspected.kind}</span>{' '}
                  <span className="hint">concept #{inspected.conceptId}</span>
                </div>
                <dl className="kv">
                  {inspected.shortname && (
                    <>
                      <dt>label</dt>
                      <dd>{inspected.shortname}</dd>
                    </>
                  )}
                  {inspected.code && (
                    <>
                      <dt>code</dt>
                      <dd>{inspected.code}</dd>
                    </>
                  )}
                  {inspected.entity &&
                    Object.entries(inspected.entity.refs).map(([k, v]) => (
                      <FragmentKV key={k} k={k} v={v} />
                    ))}
                </dl>
                {inspected.entity?.storage && (
                  <>
                    <h4 style={{ color: 'var(--cyan)', fontSize: 12, margin: '14px 0 4px' }}>storage</h4>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto' }}>
                      {inspected.entity.storage}
                    </div>
                  </>
                )}
                {inspected.entity && inspected.entity.brothers.length > 0 && (
                  <>
                    <h4 style={{ color: 'var(--cyan)', fontSize: 12, margin: '14px 0 4px' }}>links</h4>
                    {inspected.entity.brothers.map((b, i) => (
                      <div key={i} style={{ fontSize: 12 }}>
                        <span style={{ color: 'var(--violet)' }}>{b.verb}</span> →{' '}
                        <span>{b.target}</span>
                      </div>
                    ))}
                  </>
                )}
                <div style={{ marginTop: 14 }}>
                  <button onClick={() => void expand(inspected.conceptId)}>expand neighbors</button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function FragmentKV({ k, v }: { k: string; v: string }): JSX.Element {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}

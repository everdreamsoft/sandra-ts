import { useState, type ReactNode } from 'react';
import type { EntityJson } from './api';

export function ResultsTable({ entities, onRowClick }: { entities: EntityJson[]; onRowClick?: (e: EntityJson) => void }): JSX.Element {
  if (entities.length === 0) return <div className="card-body hint">No results.</div>;
  const columns = [...new Set(entities.flatMap((e) => Object.keys(e.refs)))].sort((a, b) =>
    a === 'name' ? -1 : b === 'name' ? 1 : a.localeCompare(b),
  );
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="data">
        <thead>
          <tr>
            <th>id</th>
            <th>concept</th>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entities.map((e) => (
            <tr key={e.id} className={onRowClick ? 'rowlink' : ''} onClick={() => onRowClick?.(e)}>
              <td className="id">{e.id}</td>
              <td className="id">{e.conceptId}</td>
              {columns.map((c) => (
                <td key={c} title={e.refs[c]}>
                  {e.refs[c] ?? <span style={{ color: 'var(--faint)' }}>·</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs({ tabs }: { tabs: Array<{ id: string; label: string; content: ReactNode }> }): JSX.Element {
  const [active, setActive] = useState(tabs[0]?.id ?? '');
  return (
    <div>
      <div className="tabs" style={{ borderBottom: '1px solid var(--line-soft)' }}>
        {tabs.map((t) => (
          <button key={t.id} className={active === t.id ? 'active' : ''} onClick={() => setActive(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tabs.find((t) => t.id === active)?.content}
    </div>
  );
}

/** Very small SQL/JSON syntax tinter for display panes. */
export function CodePane({ text, lang }: { text: string; lang: 'sql' | 'json' | 'sandraql' }): JSX.Element {
  const html = tint(text, lang);
  return <pre className="code" dangerouslySetInnerHTML={{ __html: html }} />;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const SQL_KW = /\b(SELECT|DISTINCT|FROM|INNER|LEFT|JOIN|ON|WHERE|AND|OR|NOT|EXISTS|ORDER|BY|ASC|DESC|LIMIT|OFFSET|COUNT|CAST|AS|IN|LIKE|IS|NULL|INSERT|INTO|VALUES|UPDATE|SET|DELETE)\b/gi;
const QL_KW = /\b(MATCH|IN|WHERE|AND|OR|NOT|HAS|ORDER|BY|ASC|DESC|NUMERIC|LIMIT|OFFSET|SELECT|WITH|STORAGE|LIKE|TRUE|FALSE|NULL)\b/gi;

function tint(text: string, lang: 'sql' | 'json' | 'sandraql'): string {
  let out = esc(text);
  out = out.replace(/(&quot;|")((?:[^"\\]|\\.)*)(\1)/g, (m) => `<span class="str">${m}</span>`);
  out = out.replace(/'((?:[^'\\]|\\.)*)'/g, (m) => `<span class="str">${m}</span>`);
  if (lang === 'sql') out = out.replace(SQL_KW, (m) => `<span class="kw">${m}</span>`);
  if (lang === 'sandraql') out = out.replace(QL_KW, (m) => `<span class="kw">${m}</span>`);
  out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="num">$1</span>');
  return out;
}

export function Spinner({ label = 'loading' }: { label?: string }): JSX.Element {
  return <div className="hint" style={{ padding: 14 }}>◌ {label}…</div>;
}

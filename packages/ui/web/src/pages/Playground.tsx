import { useEffect, useRef, useState } from 'react';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { api, type QueryResponse } from '../api';
import { CodePane, ResultsTable, Tabs } from '../components';
import { sandraqlLanguage } from '../sandraql-language';

const DEFAULT_QUERY = `-- SandraQL playground · press ⌘⏎ / Ctrl+Enter to run
MATCH person
WHERE age > 18 AND (city = "Geneva" OR city = "Lausanne")
  AND HAS likes -> coffee
ORDER BY age DESC NUMERIC
LIMIT 20`;

const highlight = HighlightStyle.define([
  { tag: tags.keyword, class: 'tok-keyword' },
  { tag: tags.string, class: 'tok-string' },
  { tag: tags.number, class: 'tok-number' },
  { tag: tags.operator, class: 'tok-operator' },
  { tag: tags.comment, class: 'tok-comment' },
  { tag: tags.variableName, class: 'tok-variableName' },
]);

export function Playground({ initial }: { initial?: string }): JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [result, setResult] = useState<QueryResponse & { ast?: unknown } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState<number | null>(null);

  useEffect(() => {
    const run = () => {
      void execute();
      return true;
    };
    const view = new EditorView({
      parent: editorRef.current!,
      state: EditorState.create({
        doc: initial ?? DEFAULT_QUERY,
        extensions: [
          lineNumbers(),
          history(),
          highlightActiveLine(),
          sandraqlLanguage,
          syntaxHighlighting(highlight),
          keymap.of([{ key: 'Mod-Enter', run }, ...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
        ],
      }),
    });
    viewRef.current = view;
    return () => view.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function execute(): Promise<void> {
    const text = viewRef.current?.state.doc.toString() ?? '';
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    const start = performance.now();
    try {
      const res = await api.sandraql(text);
      setResult(res);
      setElapsed(performance.now() - start);
    } catch (e) {
      setError((e as Error).message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="card">
        <div className="card-head">
          sandraql editor
          <span className="spacer" />
          <span className="hint">⌘⏎ to run</span>
          <button className="primary" disabled={busy} onClick={() => void execute()}>
            {busy ? 'running…' : '▶ run'}
          </button>
        </div>
        <div className="card-body">
          <div ref={editorRef} />
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {result && (
        <div className="card">
          <div className="card-head">
            results <span className="count-badge">{result.count} rows</span>
            {elapsed !== null && <span className="hint">· {elapsed.toFixed(0)}ms round-trip</span>}
          </div>
          <div className="card-body tight">
            <Tabs
              tabs={[
                { id: 'rows', label: `rows (${result.count})`, content: <ResultsTable entities={result.entities} /> },
                { id: 'ast', label: 'AST (interop JSON)', content: <CodePane lang="json" text={JSON.stringify(result.ast, null, 2)} /> },
                { id: 'sql', label: 'compiled SQL', content: <CodePane lang="sql" text={result.sql} /> },
              ]}
            />
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">cheatsheet</div>
        <div className="card-body" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, fontSize: 12 }}>
          <div>
            <div style={{ color: 'var(--amber)', marginBottom: 4 }}>Match a factory</div>
            <code>MATCH person</code> · <code>MATCH cat IN AnimalFile</code>
          </div>
          <div>
            <div style={{ color: 'var(--amber)', marginBottom: 4 }}>Reference filters</div>
            <code>age &gt;= 18</code> · <code>name LIKE "Al%"</code> · <code>tier IN ("gold", "plat")</code>
          </div>
          <div>
            <div style={{ color: 'var(--amber)', marginBottom: 4 }}>Graph conditions</div>
            <code>HAS likes -&gt; coffee</code> · <code>NOT HAS status -&gt; banned</code> · <code>HAS friend</code>
          </div>
          <div>
            <div style={{ color: 'var(--amber)', marginBottom: 4 }}>Boolean logic</div>
            <code>a = 1 AND (b = 2 OR c = 3)</code> — AND binds tighter than OR
          </div>
          <div>
            <div style={{ color: 'var(--amber)', marginBottom: 4 }}>Sort & paginate</div>
            <code>ORDER BY age DESC NUMERIC LIMIT 10 OFFSET 20</code>
          </div>
          <div>
            <div style={{ color: 'var(--amber)', marginBottom: 4 }}>Projection</div>
            <code>SELECT name, age WITH STORAGE</code>
          </div>
        </div>
      </div>
    </>
  );
}

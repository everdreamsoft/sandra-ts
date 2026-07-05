import { useMemo, useState } from 'react';
import { marked } from 'marked';
import { api, type QueryResponse } from '../api';
import { CodePane, ResultsTable } from '../components';
import { LESSONS, TUTORIAL_SEED } from '../tutorials-content';

function RunnableQuery({ label, text }: { label: string; text: string }): JSX.Element {
  const [result, setResult] = useState<QueryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function run(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.sandraql(text));
      setOpen(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card runnable">
      <div className="card-head run-head">
        {label}
        <span className="spacer" />
        <a className="hint" href={`#/playground/${encodeURIComponent(text)}`} style={{ textDecoration: 'none' }}>
          open in playground ↗
        </a>
        <button className="primary" disabled={busy} onClick={() => void run()}>
          {busy ? '…' : '▶ run'}
        </button>
      </div>
      <CodePane lang="sandraql" text={text} />
      {error && <div className="error-banner" style={{ margin: 10 }}>{error}</div>}
      {open && result && (
        <div style={{ borderTop: '1px solid var(--line-soft)' }}>
          <div className="card-head" style={{ borderBottom: 'none' }}>
            {result.count} rows
            <span className="spacer" />
            <button className="ghost" onClick={() => setOpen(false)}>
              hide
            </button>
          </div>
          <ResultsTable entities={result.entities} />
        </div>
      )}
    </div>
  );
}

export function Tutorials(): JSX.Element {
  const [active, setActive] = useState(LESSONS[0]!.id);
  const [seedState, setSeedState] = useState<'idle' | 'seeding' | 'done' | 'error'>('idle');
  const [seedMessage, setSeedMessage] = useState('');
  const lesson = LESSONS.find((l) => l.id === active)!;

  const bodyHtml = useMemo(() => marked.parse(lesson.body, { async: false }) as string, [lesson]);

  async function seed(): Promise<void> {
    setSeedState('seeding');
    try {
      const existing = await api.sandraql('MATCH tut_person LIMIT 1');
      if (existing.count > 0) {
        setSeedState('done');
        setSeedMessage('Tutorial data already present.');
        return;
      }
      for (const person of TUTORIAL_SEED) {
        const entity = await api.createEntity({ isa: 'tut_person', refs: person.refs, storage: person.storage });
        for (const [verb, targets] of Object.entries(person.links ?? {})) {
          for (const target of targets) {
            await api.createTriplet({ subject: entity.conceptId, verb, target });
          }
        }
      }
      setSeedState('done');
      setSeedMessage(`Seeded ${TUTORIAL_SEED.length} tut_person entities.`);
    } catch (e) {
      setSeedState('error');
      setSeedMessage(`${(e as Error).message} — start the bridge with --allow-write to seed the tutorial dataset.`);
    }
  }

  return (
    <>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <span className="hint" style={{ flex: 1 }}>
            The lessons run against a small <code style={{ color: 'var(--cyan)' }}>tut_person</code> dataset.
          </span>
          <button onClick={() => void seed()} disabled={seedState === 'seeding'}>
            {seedState === 'seeding' ? 'seeding…' : '✧ seed demo data'}
          </button>
          {seedMessage && (
            <span className="hint" style={{ color: seedState === 'error' ? 'var(--red)' : 'var(--green)' }}>
              {seedMessage}
            </span>
          )}
        </div>
      </div>

      <div className="lesson-list">
        <div className="lesson-nav">
          {LESSONS.map((l, i) => (
            <button key={l.id} className={l.id === active ? 'active' : ''} onClick={() => setActive(l.id)}>
              <span className="n">{String(i + 1).padStart(2, '0')}</span>
              {l.title.replace(/^\d+ · /, '')}
            </button>
          ))}
        </div>
        <div className="prose">
          <h3>{lesson.title.replace(/^\d+ · /, '')}</h3>
          <div dangerouslySetInnerHTML={{ __html: bodyHtml }} />
          {lesson.queries.map((q) => (
            <RunnableQuery key={q.label} label={q.label} text={q.text} />
          ))}
        </div>
      </div>
    </>
  );
}

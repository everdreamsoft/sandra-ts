/**
 * Sandra UI bridge — a zero-dependency node:http server exposing JSON
 * endpoints over a Sandra instance, and serving the built SPA.
 * Read-only by default; writes require allowWrite. Binds 127.0.0.1 by default.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { parse as parseQl, print, validateAst, SandraQlError } from '@everdreamsoft/sandraql';
import type { Entity, Sandra } from '@everdreamsoft/sandra';
import { filterVisibleConceptIds, SandraError } from '@everdreamsoft/sandra';

export interface BridgeOptions {
  port?: number;
  host?: string;
  allowWrite?: boolean;
  /** Optional bearer token required on every /api request. */
  token?: string;
  /** Directory of the built SPA (defaults to the package's dist/web). */
  webRoot?: string;
  /**
   * CORS for /api — origin(s) allowed to call the bridge from another page
   * (e.g. a site embedding @everdreamsoft/sandra-graph-view). '*' allows all.
   */
  cors?: string | string[];
}

export interface ActorInfo {
  principalId: number;
  label: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw);
}

function serializeEntity(e: Entity): Record<string, unknown> {
  return e.toJSON();
}

export class SandraUiServer {
  private server: Server | null = null;

  constructor(
    private readonly sandra: Sandra,
    private readonly opts: BridgeOptions = {},
    /** set when the bridge serves an impersonated (ACL-scoped) session */
    private readonly actor: ActorInfo | null = null,
  ) {}

  get allowWrite(): boolean {
    return this.opts.allowWrite ?? false;
  }

  async handleApi(method: string, path: string, query: URLSearchParams, body: unknown): Promise<{ status: number; body: unknown }> {
    const sandra = this.sandra;
    const segments = path.split('/').filter(Boolean); // e.g. ['api','factories','person','schema']

    const notFound = { status: 404, body: { error: `Unknown endpoint ${method} ${path}` } };
    if (segments[0] !== 'api') return notFound;

    // ---- meta / discovery ---------------------------------------------------
    if (method === 'GET' && segments[1] === 'meta' && segments.length === 2) {
      return {
        status: 200,
        body: {
          env: sandra.env,
          tables: sandra.tables,
          allowWrite: this.allowWrite,
          sandraql: '1.0',
          actor: this.actor,
        },
      };
    }

    if (method === 'GET' && segments[1] === 'factories' && segments.length === 2) {
      return { status: 200, body: { factories: await sandra.discoverFactories() } };
    }

    if (method === 'GET' && segments[1] === 'factories' && segments[3] === 'schema') {
      const isa = decodeURIComponent(segments[2]!);
      const file = query.get('file') ?? undefined;
      const described = await sandra.factory(isa, file).describe(Number(query.get('sample') ?? 50));
      return { status: 200, body: described };
    }

    if (method === 'GET' && segments[1] === 'factories' && segments[3] === 'entities') {
      const isa = decodeURIComponent(segments[2]!);
      const file = query.get('file') ?? undefined;
      const factory = sandra.factory(isa, file);
      const entities = await factory.find({
        limit: Math.min(Number(query.get('limit') ?? 50), 500),
        offset: Number(query.get('offset') ?? 0),
        withStorage: query.get('storage') === '1',
      });
      return { status: 200, body: { entities: entities.map(serializeEntity), total: await factory.count() } };
    }

    // ---- query --------------------------------------------------------------
    if (method === 'POST' && segments[1] === 'query' && segments.length === 2) {
      const ast = validateAst((body as { ast?: unknown }).ast ?? body);
      const { sql } = await sandra.explain(ast);
      const result = await sandra.executeAst(ast);
      return {
        status: 200,
        body: { entities: result.toJSON(), count: result.length, sql, sandraql: print(ast) },
      };
    }

    if (method === 'POST' && segments[1] === 'sandraql' && segments.length === 2) {
      const { text, parseOnly } = body as { text?: string; parseOnly?: boolean };
      if (!text) return { status: 400, body: { error: 'Missing "text"' } };
      const ast = parseQl(text);
      const { sql } = await sandra.explain(ast);
      if (parseOnly) return { status: 200, body: { ast, sql } };
      const result = await sandra.executeAst(ast);
      return { status: 200, body: { ast, sql, entities: result.toJSON(), count: result.length } };
    }

    // ---- graph / concepts ---------------------------------------------------
    if (method === 'GET' && segments[1] === 'concepts' && segments.length === 3) {
      const id = Number(segments[2]);
      const concept = await sandra.concepts.get(id);
      if (!concept) return { status: 404, body: { error: `Concept ${id} not found` } };
      return { status: 200, body: concept };
    }

    if (method === 'GET' && segments[1] === 'concepts' && segments[3] === 'triplets') {
      const id = Number(segments[2]);
      const [outgoing, incoming] = await Promise.all([
        sandra.triplets.find({ subject: id }),
        sandra.triplets.find({ target: id }),
      ]);
      // ACL: hide triplets touching entities of non-readable files
      const access = sandra.accessContext;
      let visibleOut = outgoing;
      let visibleIn = incoming;
      if (access) {
        const ids = [...new Set([id, ...outgoing.map((t) => t.target), ...incoming.map((t) => t.subject)])];
        const visible = await filterVisibleConceptIds(sandra.internal.ctx, access, ids);
        if (!visible.has(id)) return { status: 404, body: { error: `Concept ${id} not found` } };
        visibleOut = outgoing.filter((t) => visible.has(t.target));
        visibleIn = incoming.filter((t) => visible.has(t.subject));
      }
      const conceptIds = [
        ...new Set([...visibleOut, ...visibleIn].flatMap((t) => [t.subject, t.verb, t.target])),
      ];
      const names = await sandra.vocab.getShortnames(conceptIds);
      const annotate = (t: (typeof outgoing)[number]) => ({
        ...t,
        subjectName: names.get(t.subject) ?? null,
        verbName: names.get(t.verb) ?? null,
        targetName: names.get(t.target) ?? null,
      });
      return { status: 200, body: { outgoing: visibleOut.map(annotate), incoming: visibleIn.map(annotate) } };
    }

    if (method === 'GET' && segments[1] === 'graph' && segments[2] === 'neighbors') {
      const conceptId = Number(query.get('conceptId'));
      if (!conceptId) return { status: 400, body: { error: 'conceptId is required' } };
      const depth = Math.min(Number(query.get('depth') ?? 1), 3);
      const direction = (query.get('direction') as 'forward' | 'backward') ?? 'forward';
      const [fwd, back] = await Promise.all([
        sandra.graph.traverse(conceptId, { maxDepth: depth, maxNodes: 150, direction }),
        direction === 'forward'
          ? sandra.graph.traverse(conceptId, { maxDepth: 1, maxNodes: 50, direction: 'backward' })
          : Promise.resolve(null),
      ]);
      // edge list from traversal nodes
      const edges: Array<{ tripletId: number; from: number; to: number; verb: string | null }> = [];
      const collectEdges = async (result: NonNullable<typeof back>, reversed: boolean) => {
        const verbIds = [...new Set(result.nodes.map((n) => n.viaVerbId).filter((v): v is number => v !== null))];
        const verbNames = await sandra.vocab.getShortnames(verbIds);
        // reconstruct edges via triplet rows
        for (const node of result.nodes) {
          if (node.viaTripletId === null) continue;
          const row = await sandra.triplets.getById(node.viaTripletId);
          if (!row) continue;
          edges.push({
            tripletId: row.id,
            from: reversed ? row.target : row.subject,
            to: reversed ? row.subject : row.target,
            verb: verbNames.get(row.verb) ?? String(row.verb),
          });
        }
      };
      await collectEdges(fwd, false);
      if (back) await collectEdges(back, false);
      const nodeIds = [...new Set([...fwd.nodes.map((n) => n.conceptId), ...(back?.nodes.map((n) => n.conceptId) ?? [])])];
      const names = await sandra.vocab.getShortnames(nodeIds);
      const conceptRows = await sandra.concepts.getMany(nodeIds);

      // enrich entity nodes (code "A {isa}") with their entity id and a display
      // label from their refs (name > title > label > first value)
      const entityInfo = new Map<number, { entityId: number; label: string | null }>();
      const cifId2 = await sandra.vocab.findId('contained_in_file');
      if (cifId2 !== null) {
        const entityConceptIds = nodeIds.filter((id) => conceptRows.get(id)?.code?.startsWith('A '));
        const containments = (
          await Promise.all(
            entityConceptIds.map((id) => sandra.triplets.find({ subject: id, verb: cifId2 }, { limit: 1 })),
          )
        ).flat();
        const refRows = await sandra.references.forTriplets(containments.map((t) => t.id));
        const refNames = await sandra.vocab.getShortnames([...new Set(refRows.map((r) => r.idConcept))]);
        for (const containment of containments) {
          const refs = refRows.filter((r) => r.linkReferenced === containment.id);
          const named = (want: string) => refs.find((r) => refNames.get(r.idConcept) === want)?.value;
          const label =
            named('name') ?? named('title') ?? named('label') ??
            refs.find((r) => refNames.get(r.idConcept) !== 'creationTimestamp')?.value ?? null;
          entityInfo.set(containment.subject, { entityId: containment.id, label });
        }
      }

      const nodes = nodeIds.map((id) => ({
        conceptId: id,
        shortname: names.get(id) ?? null,
        code: conceptRows.get(id)?.code ?? null,
        entityId: entityInfo.get(id)?.entityId ?? null,
        label: entityInfo.get(id)?.label ?? names.get(id) ?? conceptRows.get(id)?.code ?? null,
      }));
      return { status: 200, body: { nodes, edges } };
    }

    if (method === 'GET' && segments[1] === 'entities' && segments.length === 3) {
      const id = Number(segments[2]);
      const triplet = await sandra.triplets.getById(id);
      if (!triplet) return { status: 404, body: { error: `Entity ${id} not found` } };
      const isaName = await this.entityIsa(triplet.subject);
      const fileName = await sandra.vocab.getShortname(triplet.target);
      const factory = sandra.factory(isaName ?? 'unknown', fileName ?? undefined);
      const entity = await factory.get(id, { withStorage: true });
      if (!entity) return { status: 404, body: { error: `Entity ${id} not found` } };
      const brothers = await entity.brothers();
      return { status: 200, body: { ...serializeEntity(entity), file: fileName, brothers } };
    }

    if (method === 'GET' && segments[1] === 'search' && segments.length === 2) {
      const q = query.get('q') ?? '';
      if (q.length < 1) return { status: 400, body: { error: 'q is required' } };
      const [entities, concepts] = await Promise.all([
        sandra.search.entities(q, { limit: 30, isa: query.get('isa') ?? undefined }),
        sandra.search.concepts(q, 20),
      ]);
      return { status: 200, body: { entities, concepts } };
    }

    // ---- writes (allowWrite only) --------------------------------------------
    if (!this.allowWrite && ['POST', 'PATCH', 'DELETE'].includes(method) && ['entities', 'triplets'].includes(segments[1] ?? '')) {
      return { status: 403, body: { error: 'Writes are disabled. Restart with --allow-write.' } };
    }

    if (method === 'POST' && segments[1] === 'entities' && segments.length === 2) {
      const { isa, file, refs, links, storage } = body as {
        isa?: string;
        file?: string;
        refs?: Record<string, string>;
        links?: Record<string, string | string[]>;
        storage?: string;
      };
      if (!isa || !refs) return { status: 400, body: { error: 'isa and refs are required' } };
      const entity = await sandra.factory(isa, file).createNew(refs, links);
      if (storage) await entity.setStorage(storage);
      return { status: 201, body: serializeEntity(entity) };
    }

    if (method === 'PATCH' && segments[1] === 'entities' && segments.length === 3) {
      const id = Number(segments[2]);
      const { isa, file, refs, storage } = body as {
        isa?: string;
        file?: string;
        refs?: Record<string, string>;
        storage?: string;
      };
      if (!isa) return { status: 400, body: { error: 'isa is required' } };
      const factory = sandra.factory(isa, file);
      const entity = await factory.get(id);
      if (!entity) return { status: 404, body: { error: `Entity ${id} not found` } };
      if (refs) await factory.update(entity, refs);
      if (storage !== undefined) await entity.setStorage(storage);
      return { status: 200, body: serializeEntity(entity) };
    }

    if (method === 'DELETE' && segments[1] === 'entities' && segments.length === 3) {
      const id = Number(segments[2]);
      const { isa, file, hard } = body as { isa?: string; file?: string; hard?: boolean };
      if (!isa) return { status: 400, body: { error: 'isa is required (in the JSON body)' } };
      const factory = sandra.factory(isa, file);
      const entity = await factory.get(id);
      if (!entity) return { status: 404, body: { error: `Entity ${id} not found` } };
      await entity.delete({ hard });
      return { status: 200, body: { deleted: id, hard: hard ?? false } };
    }

    if (method === 'POST' && segments[1] === 'triplets' && segments.length === 2) {
      if (sandra.accessContext && !sandra.accessContext.isAdmin) {
        return { status: 403, body: { error: 'Raw triplet creation requires an admin principal — use the entity endpoints.' } };
      }
      const { subject, verb, target } = body as { subject?: string | number; verb?: string | number; target?: string | number };
      if (subject === undefined || verb === undefined || target === undefined) {
        return { status: 400, body: { error: 'subject, verb and target are required' } };
      }
      const [s, v, t] = await Promise.all([
        typeof subject === 'number' ? subject : sandra.vocab.getId(subject),
        sandra.vocab.getId(verb!),
        sandra.vocab.getId(target!),
      ]);
      const tripletId = await sandra.triplets.create(s, v, t);
      return { status: 201, body: { tripletId, subject: s, verb: v, target: t } };
    }

    return notFound;
  }

  private resolveCorsOrigin(origin: string | undefined): string | null {
    const allowed = this.opts.cors;
    if (!allowed || !origin) return null;
    if (allowed === '*') return '*';
    const list = Array.isArray(allowed) ? allowed : [allowed];
    return list.includes('*') ? '*' : list.includes(origin) ? origin : null;
  }

  private async entityIsa(conceptId: number): Promise<string | null> {
    const isaId = await this.sandra.vocab.findId('is_a');
    if (isaId === null) return null;
    const rows = await this.sandra.triplets.find({ subject: conceptId, verb: isaId }, { limit: 1 });
    if (!rows[0]) return null;
    return this.sandra.vocab.getShortname(rows[0].target);
  }

  private async serveStatic(path: string, res: ServerResponse): Promise<void> {
    // bridge.ts is bundled into dist/index.js|cli.js; the SPA build lands in dist/web
    const webRoot = this.opts.webRoot ?? join(new URL('.', import.meta.url).pathname, 'web');
    let filePath = normalize(join(webRoot, path === '/' ? 'index.html' : path));
    if (!filePath.startsWith(normalize(webRoot))) {
      res.writeHead(403).end();
      return;
    }
    try {
      const info = await stat(filePath).catch(() => null);
      if (!info || info.isDirectory()) filePath = join(webRoot, 'index.html'); // SPA fallback
      const content = await readFile(filePath);
      const ext = extname(filePath);
      res.writeHead(200, {
        'content-type': MIME[ext] ?? 'application/octet-stream',
        // hashed assets are immutable; html must revalidate so new builds show up
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found — did you build the UI? (pnpm --filter @everdreamsoft/sandra-ui build)');
    }
  }

  async listen(): Promise<{ port: number; host: string; url: string }> {
    const host = this.opts.host ?? '127.0.0.1';
    const port = this.opts.port ?? 4820;

    this.server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
        if (url.pathname.startsWith('/api')) {
          const corsOrigin = this.resolveCorsOrigin(req.headers.origin);
          if (corsOrigin) {
            res.setHeader('access-control-allow-origin', corsOrigin);
            res.setHeader('vary', 'origin');
            res.setHeader('access-control-allow-headers', 'content-type, authorization');
            res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
          }
          if (req.method === 'OPTIONS') {
            res.writeHead(corsOrigin ? 204 : 403).end();
            return;
          }
          if (this.opts.token) {
            const auth = req.headers.authorization ?? '';
            if (auth !== `Bearer ${this.opts.token}`) {
              json(res, 401, { error: 'Unauthorized' });
              return;
            }
          }
          const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method ?? '') ? await readBody(req) : {};
          const out = await this.handleApi(req.method ?? 'GET', url.pathname, url.searchParams, body);
          json(res, out.status, out.body);
          return;
        }
        await this.serveStatic(url.pathname, res);
      } catch (err) {
        const status = err instanceof SandraQlError ? 400 : err instanceof SandraError ? 400 : 500;
        json(res, status, { error: (err as Error).message, type: (err as Error).name });
      }
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, host, () => resolve());
    });
    return { port, host, url: `http://${host}:${port}` };
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }
}

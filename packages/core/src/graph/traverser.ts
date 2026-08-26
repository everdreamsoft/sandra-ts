/** Graph traversal (PHP: Graph/GraphTraverser) — BFS/DFS, paths, cycles. */
import { filterVisibleConceptIds } from '../acl/acl.js';
import type { Services } from '../services.js';

export interface TraversalNode {
  conceptId: number;
  shortname: string | null;
  depth: number;
  /** triplet that led here (null for the start node) */
  viaTripletId: number | null;
  viaVerbId: number | null;
}

export interface TraversalResult {
  nodes: TraversalNode[];
  visitedCount: number;
  maxDepthReached: number;
  hasCycle: boolean;
}

export interface Path {
  conceptIds: number[];
  verbs: Array<number | null>;
  length: number;
}

export interface TraverseOptions {
  verb?: string | number;
  direction?: 'forward' | 'backward';
  maxDepth?: number;
  maxNodes?: number;
  algorithm?: 'bfs' | 'dfs';
}

export class GraphTraverser {
  constructor(private readonly services: Services) {}

  private async neighborRows(
    conceptId: number,
    verbId: number | undefined,
    direction: 'forward' | 'backward',
  ): Promise<Array<{ id: number; neighbor: number; verb: number }>> {
    const { ctx } = this.services;
    const t = ctx().tables;
    const from = direction === 'forward' ? 'idConceptStart' : 'idConceptTarget';
    const to = direction === 'forward' ? 'idConceptTarget' : 'idConceptStart';
    const params: number[] = [conceptId];
    let verbClause = '';
    if (verbId !== undefined) {
      verbClause = ' AND idConceptLink = ?';
      params.push(verbId);
    }
    const rows = await ctx()
      .q()
      .query<{ id: number; neighbor: number; verb: number }>(
        `SELECT id, ${to} AS neighbor, idConceptLink AS verb FROM ${t.triplet}
         WHERE ${from} = ?${verbClause} AND ${ctx().activeFlag(t.triplet)}`,
        params,
      );
    let edges = rows.map((r) => ({ id: Number(r.id), neighbor: Number(r.neighbor), verb: Number(r.verb) }));
    // ACL: prune neighbors that are entities of non-readable files (one batch query per wave)
    const access = ctx().access;
    if (access && edges.length > 0) {
      const visible = await filterVisibleConceptIds(ctx, access, edges.map((e) => e.neighbor));
      edges = edges.filter((e) => visible.has(e.neighbor));

      // Containment rule: a contained_in_file edge IS a facet — its refs are
      // the facet's payload and its target is the file — so it lives or dies
      // with that file. The neighbor filter above lets it through, since a file
      // concept is bare vocabulary and always visible; without this, walking
      // contained_in_file would enumerate every facet of a concept and disclose
      // that someone has, say, an HR record.
      const cifId = await ctx().vocab.findId('contained_in_file');
      if (cifId !== null) {
        // Forward, the file is the neighbor; backward, it is the node we left.
        const fileOf = (e: { neighbor: number }): number =>
          direction === 'forward' ? e.neighbor : conceptId;
        edges = edges.filter((e) => e.verb !== cifId || access.canRead(fileOf(e)));
      }
    }
    return edges;
  }

  /** ACL: a traversal may only start from a visible concept. */
  private async startVisible(conceptId: number): Promise<boolean> {
    const access = this.services.ctx().access;
    if (!access) return true;
    const visible = await filterVisibleConceptIds(this.services.ctx, access, [conceptId]);
    return visible.has(conceptId);
  }

  /** BFS/DFS walk from a concept, following (optionally one verb's) triplets. */
  async traverse(startConceptId: number, opts?: TraverseOptions): Promise<TraversalResult> {
    const { ctx } = this.services;
    const direction = opts?.direction ?? 'forward';
    const maxDepth = opts?.maxDepth ?? 10;
    const maxNodes = opts?.maxNodes ?? 1000;
    const algorithm = opts?.algorithm ?? 'bfs';
    const verbId = opts?.verb !== undefined ? await ctx().vocab.getId(opts.verb, {}) : undefined;

    if (!(await this.startVisible(startConceptId))) {
      return { nodes: [], visitedCount: 0, maxDepthReached: 0, hasCycle: false };
    }

    const visited = new Set<number>([startConceptId]);
    const nodes: TraversalNode[] = [
      { conceptId: startConceptId, shortname: null, depth: 0, viaTripletId: null, viaVerbId: null },
    ];
    let hasCycle = false;
    let maxDepthReached = 0;

    // frontier as stack (dfs) or queue (bfs)
    const frontier: Array<{ conceptId: number; depth: number }> = [{ conceptId: startConceptId, depth: 0 }];
    while (frontier.length > 0 && nodes.length < maxNodes) {
      const current = algorithm === 'bfs' ? frontier.shift()! : frontier.pop()!;
      if (current.depth >= maxDepth) continue;
      const neighbors = await this.neighborRows(current.conceptId, verbId, direction);
      for (const edge of neighbors) {
        if (visited.has(edge.neighbor)) {
          hasCycle = true;
          continue;
        }
        visited.add(edge.neighbor);
        const depth = current.depth + 1;
        maxDepthReached = Math.max(maxDepthReached, depth);
        nodes.push({
          conceptId: edge.neighbor,
          shortname: null,
          depth,
          viaTripletId: edge.id,
          viaVerbId: edge.verb,
        });
        frontier.push({ conceptId: edge.neighbor, depth });
        if (nodes.length >= maxNodes) break;
      }
    }

    // resolve shortnames in one batch
    const names = await ctx().vocab.getShortnames(nodes.map((n) => n.conceptId));
    for (const node of nodes) node.shortname = names.get(node.conceptId) ?? null;

    return { nodes, visitedCount: nodes.length, maxDepthReached, hasCycle };
  }

  async descendants(conceptId: number, verb?: string | number, maxDepth = 10): Promise<TraversalResult> {
    return this.traverse(conceptId, { verb, direction: 'forward', maxDepth });
  }

  async ancestors(conceptId: number, verb?: string | number, maxDepth = 10): Promise<TraversalResult> {
    return this.traverse(conceptId, { verb, direction: 'backward', maxDepth });
  }

  async hasCycle(startConceptId: number, verb?: string | number, maxDepth = 25): Promise<boolean> {
    return (await this.traverse(startConceptId, { verb, maxDepth })).hasCycle;
  }

  /** All simple paths from one concept to another (bounded depth). */
  async findPaths(
    fromConceptId: number,
    toConceptId: number,
    opts?: { verb?: string | number; maxDepth?: number; maxPaths?: number },
  ): Promise<Path[]> {
    const { ctx } = this.services;
    const maxDepth = opts?.maxDepth ?? 5;
    const maxPaths = opts?.maxPaths ?? 20;
    const verbId = opts?.verb !== undefined ? await ctx().vocab.getId(opts.verb, {}) : undefined;
    const paths: Path[] = [];

    if (!(await this.startVisible(fromConceptId))) return paths;

    const walk = async (current: number, trail: number[], verbs: Array<number | null>): Promise<void> => {
      if (paths.length >= maxPaths) return;
      if (current === toConceptId) {
        paths.push({ conceptIds: [...trail], verbs: [...verbs], length: trail.length - 1 });
        return;
      }
      if (trail.length - 1 >= maxDepth) return;
      const neighbors = await this.neighborRows(current, verbId, 'forward');
      for (const edge of neighbors) {
        if (trail.includes(edge.neighbor)) continue; // simple paths only
        await walk(edge.neighbor, [...trail, edge.neighbor], [...verbs, edge.verb]);
        if (paths.length >= maxPaths) return;
      }
    };

    await walk(fromConceptId, [fromConceptId], [null]);
    return paths.sort((a, b) => a.length - b.length);
  }

  async shortestPath(
    fromConceptId: number,
    toConceptId: number,
    opts?: { verb?: string | number; maxDepth?: number },
  ): Promise<Path | null> {
    const paths = await this.findPaths(fromConceptId, toConceptId, { ...opts, maxPaths: 1000 });
    return paths[0] ?? null;
  }
}

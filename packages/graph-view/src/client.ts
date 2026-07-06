/** Minimal client for the sandra-ui bridge endpoints the graph view needs. */

export interface GraphNodeDto {
  conceptId: number;
  shortname: string | null;
  code: string | null;
  entityId: number | null;
  label: string | null;
}

export interface GraphEdgeDto {
  tripletId: number;
  from: number;
  to: number;
  verb: string | null;
}

export interface NeighborsResponse {
  nodes: GraphNodeDto[];
  edges: GraphEdgeDto[];
}

export interface SearchResponse {
  entities: Array<{
    conceptId: number;
    entityId: number;
    matchedRef: string | null;
    matchedValue: string;
    file: string | null;
  }>;
  concepts: Array<{ id: number; shortname: string }>;
}

export interface EntityDetail {
  id: number;
  conceptId: number;
  isa: string;
  refs: Record<string, string>;
  storage?: string;
  file?: string;
  brothers: Array<{ verb: string | null; target: string | null; refs: Record<string, string> }>;
}

/**
 * Data source for the view. Either point it at a sandra-ui bridge
 * (endpoint + optional token) or provide your own fetch-compatible function
 * to proxy/authorize requests however you like.
 */
export interface GraphSourceOptions {
  endpoint?: string;
  token?: string;
  fetcher?: (path: string) => Promise<unknown>;
}

export class GraphSource {
  private readonly base: string;
  private readonly token?: string;
  private readonly fetcher?: (path: string) => Promise<unknown>;

  constructor(opts: GraphSourceOptions) {
    this.base = (opts.endpoint ?? '').replace(/\/$/, '');
    this.token = opts.token;
    this.fetcher = opts.fetcher;
  }

  private async get<T>(path: string): Promise<T> {
    if (this.fetcher) return (await this.fetcher(path)) as T;
    const res = await fetch(`${this.base}${path}`, {
      headers: this.token ? { authorization: `Bearer ${this.token}` } : undefined,
    });
    const json = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
    return json;
  }

  neighbors(conceptId: number, depth = 1): Promise<NeighborsResponse> {
    return this.get(`/api/graph/neighbors?conceptId=${conceptId}&depth=${depth}`);
  }

  search(q: string): Promise<SearchResponse> {
    return this.get(`/api/search?q=${encodeURIComponent(q)}`);
  }

  entity(id: number): Promise<EntityDetail> {
    return this.get(`/api/entities/${id}`);
  }
}

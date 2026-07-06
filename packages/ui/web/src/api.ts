/** Typed client for the Sandra UI bridge. */

export interface Meta {
  env: string;
  tables: Record<string, string>;
  allowWrite: boolean;
  sandraql: string;
  actor: { principalId: number; label: string } | null;
}

export interface FactoryInfo {
  isa: string;
  file: string;
  count: number;
}

export interface FactorySchema extends FactoryInfo {
  fields: string[];
}

export interface EntityJson {
  id: number;
  conceptId: number;
  isa: string;
  refs: Record<string, string>;
  storage?: string;
}

export interface QueryResponse {
  entities: EntityJson[];
  count: number;
  sql: string;
  ast?: unknown;
  sandraql?: string;
}

export interface GraphNode {
  conceptId: number;
  shortname: string | null;
  code: string | null;
  entityId: number | null;
  label: string | null;
}

export interface GraphEdge {
  tripletId: number;
  from: number;
  to: number;
  verb: string | null;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

export const api = {
  meta: () => request<Meta>('GET', '/api/meta'),
  factories: () => request<{ factories: FactoryInfo[] }>('GET', '/api/factories'),
  factorySchema: (isa: string, file?: string) =>
    request<FactorySchema>('GET', `/api/factories/${encodeURIComponent(isa)}/schema${file ? `?file=${encodeURIComponent(file)}` : ''}`),
  factoryEntities: (isa: string, file: string | undefined, limit: number, offset: number) =>
    request<{ entities: EntityJson[]; total: number }>(
      'GET',
      `/api/factories/${encodeURIComponent(isa)}/entities?limit=${limit}&offset=${offset}${file ? `&file=${encodeURIComponent(file)}` : ''}`,
    ),
  query: (ast: unknown) => request<QueryResponse>('POST', '/api/query', { ast }),
  sandraql: (text: string, parseOnly = false) =>
    request<QueryResponse & { ast: unknown }>('POST', '/api/sandraql', { text, parseOnly }),
  neighbors: (conceptId: number, depth = 1) =>
    request<{ nodes: GraphNode[]; edges: GraphEdge[] }>('GET', `/api/graph/neighbors?conceptId=${conceptId}&depth=${depth}`),
  conceptTriplets: (id: number) =>
    request<{ outgoing: unknown[]; incoming: unknown[] }>('GET', `/api/concepts/${id}/triplets`),
  entity: (id: number) =>
    request<EntityJson & { file?: string; brothers: Array<{ verb: string | null; target: string | null; refs: Record<string, string> }> }>(
      'GET',
      `/api/entities/${id}`,
    ),
  search: (q: string) =>
    request<{
      entities: Array<{ conceptId: number; entityId: number; matchedRef: string | null; matchedValue: string; file: string | null }>;
      concepts: Array<{ id: number; shortname: string }>;
    }>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  createEntity: (payload: { isa: string; file?: string; refs: Record<string, string>; storage?: string }) =>
    request<EntityJson>('POST', '/api/entities', payload),
  updateEntity: (id: number, payload: { isa: string; file?: string; refs?: Record<string, string>; storage?: string }) =>
    request<EntityJson>('PATCH', `/api/entities/${id}`, payload),
  deleteEntity: (id: number, payload: { isa: string; file?: string; hard?: boolean }) =>
    request<{ deleted: number }>('DELETE', `/api/entities/${id}`, payload),
  createTriplet: (payload: { subject: number | string; verb: string; target: string }) =>
    request<{ tripletId: number }>('POST', '/api/triplets', payload),
};

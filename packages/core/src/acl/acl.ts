/**
 * Graph-native ACL. Pure convention, zero new tables:
 *
 *   principal --has_role--> role                (roles chain, depth <= 3)
 *   principal|role --sandra_allow_access--> file concept   (read grant)
 *   principal|role --sandra_allow_write--> file concept    (write grant)
 *   target sandra_all_files  = wildcard (read/write everything, per verb)
 *   role   sandra_everyone   = implicitly held by every principal (public files)
 *
 * Default-deny: a session (sandra.as(principal)) only sees entities whose
 * contained_in_file target is granted. Because every entity query is anchored
 * on that file id, single-factory queries cost ONE in-memory set check —
 * no SQL overhead, regardless of graph size. Cross-file surfaces (search,
 * traversal, discovery) filter on the indexed idConceptTarget column.
 */
import type { SandraContext } from '../context.js';
import { NotFoundError } from '../errors.js';

export const ACL_HAS_ROLE = 'has_role';
export const ACL_ALLOW_ACCESS = 'sandra_allow_access';
export const ACL_ALLOW_WRITE = 'sandra_allow_write';
export const ACL_WILDCARD_FILE = 'sandra_all_files';
export const ACL_EVERYONE_ROLE = 'sandra_everyone';

/** Verbs only writable by principals holding the write wildcard (admins). */
export const ACL_PROTECTED_VERBS: ReadonlySet<string> = new Set([
  ACL_HAS_ROLE,
  ACL_ALLOW_ACCESS,
  ACL_ALLOW_WRITE,
]);

const ROLE_MAX_DEPTH = 3;
/** Above this many granted files, cross-file filters switch from IN() to EXISTS. */
export const ACL_IN_LIST_MAX = 500;

export class AccessContext {
  constructor(
    readonly principalId: number,
    readonly roleIds: ReadonlySet<number>,
    readonly allowedRead: ReadonlySet<number>,
    readonly allowedWrite: ReadonlySet<number>,
    readonly readAll: boolean,
    readonly writeAll: boolean,
    /** concept id of sandra_allow_access (null when the verb doesn't exist). */
    readonly allowVerbId: number | null,
  ) {}

  canRead(fileId: number): boolean {
    return this.readAll || this.allowedRead.has(fileId);
  }

  canWrite(fileId: number): boolean {
    return this.writeAll || this.allowedWrite.has(fileId);
  }

  /** Admin = may edit ACL triplets and create new files. */
  get isAdmin(): boolean {
    return this.writeAll;
  }

  /** principal + roles — the grant subjects. */
  subjects(): number[] {
    return [this.principalId, ...this.roleIds];
  }

  /**
   * SQL fragment restricting `alias.idConceptTarget` (a containment anchor)
   * to readable files. Returns null when unrestricted, 'NONE' when the
   * principal can read nothing. Adaptive: IN() for small grant sets,
   * EXISTS semi-join on the ACL edges beyond ACL_IN_LIST_MAX.
   */
  readFilterSql(
    alias: string,
    tripletTable: string,
    activeFlag: (a: string) => string,
  ): { sql: string; params: number[] } | 'NONE' | null {
    if (this.readAll) return null;
    if (this.allowedRead.size === 0) return 'NONE';
    if (this.allowedRead.size <= ACL_IN_LIST_MAX || this.allowVerbId === null) {
      const ids = [...this.allowedRead];
      return { sql: `${alias}.idConceptTarget IN (${ids.map(() => '?').join(', ')})`, params: ids };
    }
    const subjects = this.subjects();
    return {
      sql:
        `EXISTS (SELECT 1 FROM ${tripletTable} SACL ` +
        `WHERE SACL.idConceptLink = ? AND SACL.idConceptTarget = ${alias}.idConceptTarget ` +
        `AND SACL.idConceptStart IN (${subjects.map(() => '?').join(', ')}) AND ${activeFlag('SACL')})`,
      params: [this.allowVerbId, ...subjects],
    };
  }
}

/** Resolve the grants of a principal. 2-5 small indexed queries, graph-size independent. */
export async function resolveAccess(
  ctx: () => SandraContext,
  principal: string | number,
): Promise<AccessContext> {
  const c = ctx();
  const vocab = c.vocab;

  let principalId: number;
  if (typeof principal === 'number') {
    principalId = principal;
  } else {
    const found = await vocab.findId(principal);
    if (found === null) throw new NotFoundError(`Unknown principal "${principal}"`);
    principalId = found;
  }

  const t = c.tables.triplet;
  const targetsOf = async (subjects: number[], verbId: number): Promise<number[]> => {
    if (subjects.length === 0) return [];
    const placeholders = subjects.map(() => '?').join(', ');
    const rows = await c
      .q()
      .query<{ idConceptTarget: number }>(
        `SELECT idConceptTarget FROM ${t} WHERE idConceptLink = ? AND idConceptStart IN (${placeholders}) AND ${c.activeFlag(t)}`,
        [verbId, ...subjects],
      );
    return rows.map((r) => Number(r.idConceptTarget));
  };

  // role closure (bounded depth)
  const roleIds = new Set<number>();
  const hasRoleId = await vocab.findId(ACL_HAS_ROLE);
  if (hasRoleId !== null) {
    let frontier = [principalId];
    for (let depth = 0; depth < ROLE_MAX_DEPTH && frontier.length > 0; depth++) {
      const found = await targetsOf(frontier, hasRoleId);
      frontier = found.filter((id) => !roleIds.has(id) && id !== principalId);
      frontier.forEach((id) => roleIds.add(id));
    }
  }
  const everyoneId = await vocab.findId(ACL_EVERYONE_ROLE);
  if (everyoneId !== null) roleIds.add(everyoneId);

  const subjects = [principalId, ...roleIds];
  const wildcardId = await vocab.findId(ACL_WILDCARD_FILE);

  const collect = async (verbShortname: string): Promise<{ files: Set<number>; all: boolean; verbId: number | null }> => {
    const verbId = await vocab.findId(verbShortname);
    if (verbId === null) return { files: new Set(), all: false, verbId: null };
    const targets = await targetsOf(subjects, verbId);
    const files = new Set(targets);
    const all = wildcardId !== null && files.has(wildcardId);
    if (wildcardId !== null) files.delete(wildcardId);
    return { files, all, verbId };
  };

  const read = await collect(ACL_ALLOW_ACCESS);
  const write = await collect(ACL_ALLOW_WRITE);

  return new AccessContext(
    principalId,
    roleIds,
    read.files,
    write.files,
    read.all,
    write.all,
    read.verbId,
  );
}

/** True when the verb (shortname or id) is an ACL verb (admin-only writes). */
export async function isProtectedVerb(
  ctx: () => SandraContext,
  verb: string | number,
): Promise<boolean> {
  const name = typeof verb === 'string' ? verb : await ctx().vocab.getShortname(verb);
  return name !== null && ACL_PROTECTED_VERBS.has(name);
}

/**
 * Batch visibility filter: which of these concept ids may the principal see?
 *
 * Pure concepts (no contained_in_file triplet) are vocabulary — always visible.
 * A concept that IS filed is visible when AT LEAST ONE of its files is
 * readable.
 *
 * FACETS — why "at least one" and not "every one". A concept may carry several
 * contained_in_file triplets, and refs hang on that triplet
 * (References.linkReferenced), so each file holds a DISJOINT ref set for the
 * same concept: one person is `salary` in an HR file and `slack_id` in a
 * colleagues file; one public blockchain address carries a private label per
 * user tracking it. Requiring every file to be readable would make the person —
 * or the public address — vanish for everyone the moment a single private facet
 * is attached. Reading a granted facet never exposes the others, because a
 * query only ever selects one file's links.
 *
 * Mirrors TripletVisibility::visibleConcepts() in the PHP library; the two must
 * answer identically on the same graph.
 *
 * One indexed IN() query.
 */
export async function filterVisibleConceptIds(
  ctx: () => SandraContext,
  access: AccessContext,
  conceptIds: readonly number[],
): Promise<Set<number>> {
  const { filed, granted } = await fileMap(ctx, access, conceptIds);
  if (filed === null) return new Set(conceptIds);
  return new Set(conceptIds.filter((id) => !filed.has(id) || granted.has(id)));
}

/**
 * The stricter twin: visible only when EVERY file is readable.
 *
 * For paths where a hit discloses CONTENT rather than existence and the content
 * cannot be narrowed to one facet — semantic search above all, where the
 * embedding table is keyed by concept id (one vector per concept, not one per
 * facet), so the similarity score alone would disclose an ungranted facet.
 *
 * Mirrors TripletVisibility::fullyVisibleConcepts() in the PHP library.
 */
export async function filterFullyVisibleConceptIds(
  ctx: () => SandraContext,
  access: AccessContext,
  conceptIds: readonly number[],
): Promise<Set<number>> {
  const { filed, denied } = await fileMap(ctx, access, conceptIds);
  if (filed === null) return new Set(conceptIds);
  return new Set(conceptIds.filter((id) => !denied.has(id)));
}

/**
 * One indexed query, three sets: filed at all / filed somewhere granted / filed
 * somewhere ungranted. `filed === null` means "nothing to filter" (wildcard
 * read, empty input, or a graph with no contained_in_file yet).
 */
async function fileMap(
  ctx: () => SandraContext,
  access: AccessContext,
  conceptIds: readonly number[],
): Promise<{ filed: Set<number> | null; granted: Set<number>; denied: Set<number> }> {
  const empty = { filed: null, granted: new Set<number>(), denied: new Set<number>() };
  if (access.readAll || conceptIds.length === 0) return empty;

  const cifId = await ctx().vocab.findId('contained_in_file');
  if (cifId === null) return empty;

  const t = ctx().tables.triplet;
  const placeholders = conceptIds.map(() => '?').join(', ');
  const rows = await ctx()
    .q()
    .query<{ idConceptStart: number; idConceptTarget: number }>(
      `SELECT idConceptStart, idConceptTarget FROM ${t}
       WHERE idConceptLink = ? AND idConceptStart IN (${placeholders}) AND ${ctx().activeFlag(t)}`,
      [cifId, ...(conceptIds as number[])],
    );

  const filed = new Set<number>();
  const granted = new Set<number>();
  const denied = new Set<number>();
  for (const row of rows) {
    const concept = Number(row.idConceptStart);
    filed.add(concept);
    if (access.canRead(Number(row.idConceptTarget))) granted.add(concept);
    else denied.add(concept);
  }
  return { filed, granted, denied };
}

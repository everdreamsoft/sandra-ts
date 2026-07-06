/**
 * SandraSession — the API surface a principal gets from sandra.as(...).
 *
 * Deliberately curated: it exposes the query/CRUD/graph surfaces (all
 * ACL-enforced) but NOT the raw stores (concepts/triplets/references/storage),
 * which would allow reading arbitrary rows by id. Everything here delegates
 * to a scoped Sandra clone whose context carries the AccessContext.
 */
import type { SandraQuery } from '@everdreamsoft/sandraql';
import type { Sandra } from '../sandra.js';
import type { EntityFactory } from '../entity/factory.js';
import type { QueryBuilder } from '../query/builder.js';
import type { QueryResult } from '../query/result.js';
import type { GraphTraverser } from '../graph/traverser.js';
import type { LikeSearch } from '../search/like-search.js';
import type { SandraTransaction } from '../tx/transaction.js';
import type { AccessContext } from './acl.js';

export class SandraSession {
  constructor(
    private readonly scoped: Sandra,
    readonly access: AccessContext,
  ) {}

  get principalId(): number {
    return this.access.principalId;
  }

  get roleIds(): ReadonlySet<number> {
    return this.access.roleIds;
  }

  /** Readable file concept ids (empty + readAll=false means: sees nothing). */
  get allowedFileIds(): ReadonlySet<number> {
    return this.access.allowedRead;
  }

  /** Explicit capability check on a file (by shortname or concept id). */
  async can(action: 'read' | 'write', file: string | number): Promise<boolean> {
    const fileId = typeof file === 'number' ? file : await this.scoped.vocab.findId(file);
    if (fileId === null) return action === 'read' ? this.access.readAll : this.access.writeAll;
    return action === 'read' ? this.access.canRead(fileId) : this.access.canWrite(fileId);
  }

  factory(isa: string, file?: string): EntityFactory {
    return this.scoped.factory(isa, file);
  }

  query(isa: string, file?: string): QueryBuilder {
    return this.scoped.query(isa, file);
  }

  ql(text: string): Promise<QueryResult> {
    return this.scoped.ql(text);
  }

  executeAst(ast: SandraQuery | unknown): Promise<QueryResult> {
    return this.scoped.executeAst(ast);
  }

  explain(query: SandraQuery | string): ReturnType<Sandra['explain']> {
    return this.scoped.explain(query);
  }

  get search(): LikeSearch {
    return this.scoped.search;
  }

  get graph(): GraphTraverser {
    return this.scoped.graph;
  }

  discoverFactories(): ReturnType<Sandra['discoverFactories']> {
    return this.scoped.discoverFactories();
  }

  transaction<T>(fn: (tx: SandraTransaction) => Promise<T>): Promise<T> {
    return this.scoped.transaction(fn);
  }

  /**
   * @internal The underlying scoped Sandra (context carries the ACL).
   * Used by trusted hosts (e.g. the UI bridge) that add their own filtering
   * on raw surfaces — do not hand this to untrusted code.
   */
  get scopedSandra(): Sandra {
    return this.scoped;
  }
}

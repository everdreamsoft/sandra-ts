import type { SandraQuery } from '@everdreamsoft/sandraql';
import type { Entity } from '../entity/entity.js';

export class QueryResult implements Iterable<Entity> {
  constructor(
    readonly entities: Entity[],
    readonly meta: { ast: SandraQuery; sql: string },
  ) {}

  first(): Entity | null {
    return this.entities[0] ?? null;
  }

  get length(): number {
    return this.entities.length;
  }

  map<T>(fn: (e: Entity, i: number) => T): T[] {
    return this.entities.map(fn);
  }

  [Symbol.iterator](): Iterator<Entity> {
    return this.entities[Symbol.iterator]();
  }

  toJSON(): Array<ReturnType<Entity['toJSON']>> {
    return this.entities.map((e) => e.toJSON());
  }
}

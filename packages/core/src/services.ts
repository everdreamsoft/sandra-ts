/** @internal Bundle of per-instance stores shared by entities/factories/query. */
import type { SandraContext } from './context.js';
import type { EventDispatcher } from './events.js';
import type { ConceptStore } from './stores/concept.js';
import type { ReferenceStore } from './stores/reference.js';
import type { StorageStore } from './stores/storage.js';
import type { TripletStore } from './stores/triplet.js';

export interface Services {
  ctx: () => SandraContext;
  concepts: ConceptStore;
  triplets: TripletStore;
  references: ReferenceStore;
  storage: StorageStore;
  events: EventDispatcher;
}

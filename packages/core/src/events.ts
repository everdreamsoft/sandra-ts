/** Entity lifecycle events (PHP: Events/EventDispatcher + EntityEvent). */
import type { Entity } from './entity/entity.js';

export const ENTITY_EVENTS = [
  'entity.creating',
  'entity.created',
  'entity.updating',
  'entity.updated',
  'entity.deleting',
  'entity.deleted',
  'brother.linked',
] as const;

export type EntityEventName = (typeof ENTITY_EVENTS)[number];

export class EntityEvent {
  private stopped = false;

  constructor(
    public readonly name: EntityEventName,
    public readonly entity: Entity | null,
    public readonly payload: Record<string, unknown> = {},
  ) {}

  /** On *.creating / *.updating / *.deleting, cancels the operation. */
  stopPropagation(): void {
    this.stopped = true;
  }

  isPropagationStopped(): boolean {
    return this.stopped;
  }
}

export type EntityEventListener = (event: EntityEvent) => void | Promise<void>;

export class EventDispatcher {
  private listeners = new Map<EntityEventName, Set<EntityEventListener>>();

  on(event: EntityEventName, listener: EntityEventListener): void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
  }

  off(event: EntityEventName, listener: EntityEventListener): void {
    this.listeners.get(event)?.delete(listener);
  }

  hasListeners(event: EntityEventName): boolean {
    return (this.listeners.get(event)?.size ?? 0) > 0;
  }

  async dispatch(
    name: EntityEventName,
    entity: Entity | null,
    payload: Record<string, unknown> = {},
  ): Promise<EntityEvent> {
    const event = new EntityEvent(name, entity, payload);
    const set = this.listeners.get(name);
    if (set) {
      for (const listener of set) {
        await listener(event);
        if (event.isPropagationStopped()) break;
      }
    }
    return event;
  }
}

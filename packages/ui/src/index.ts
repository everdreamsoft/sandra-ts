import type { Sandra } from '@everdreamsoft/sandra';
import { SandraUiServer, type ActorInfo, type BridgeOptions } from './server/bridge.js';

export { SandraUiServer, type ActorInfo, type BridgeOptions };

export interface ServeUIOptions extends BridgeOptions {
  /**
   * Impersonate a principal (concept shortname or id): the whole UI is then
   * ACL-scoped — only files granted via sandra_allow_access are visible.
   */
  actor?: string | number;
}

/**
 * Serve the Sandra UI (graph explorer, query builder, SandraQL playground,
 * tutorials) on top of a connected Sandra instance.
 *
 *   const sandra = await Sandra.connect({...});
 *   const { url } = await serveUI(sandra, { port: 4820 });
 */
export async function serveUI(
  sandra: Sandra,
  opts: ServeUIOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  let effective = sandra;
  let actor: ActorInfo | null = null;
  if (opts.actor !== undefined && opts.actor !== '') {
    const session = await sandra.as(opts.actor);
    effective = session.scopedSandra;
    actor = { principalId: session.principalId, label: String(opts.actor) };
  }
  const server = new SandraUiServer(effective, opts, actor);
  const { url } = await server.listen();
  return { url, close: () => server.close() };
}

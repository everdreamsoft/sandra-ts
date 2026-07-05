import type { Sandra } from '@everdreamsoft/sandra';
import { SandraUiServer, type BridgeOptions } from './server/bridge.js';

export { SandraUiServer, type BridgeOptions };

/**
 * Serve the Sandra UI (graph explorer, query builder, SandraQL playground,
 * tutorials) on top of a connected Sandra instance.
 *
 *   const sandra = await Sandra.connect({...});
 *   const { url } = await serveUI(sandra, { port: 4820 });
 */
export async function serveUI(
  sandra: Sandra,
  opts: BridgeOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = new SandraUiServer(sandra, opts);
  const { url } = await server.listen();
  return { url, close: () => server.close() };
}

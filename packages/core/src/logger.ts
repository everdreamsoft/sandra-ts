/** Minimal logging seam (PHP: ILogger). Default is silent. */

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  /** Called after every SQL statement with its duration; error set on failure. */
  query?(sql: string, elapsedMs: number, error?: unknown): void;
}

export const nullLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export function consoleLogger(): Logger {
  return {
    debug: (m, meta) => console.debug(`[sandra] ${m}`, meta ?? ''),
    info: (m, meta) => console.info(`[sandra] ${m}`, meta ?? ''),
    warn: (m, meta) => console.warn(`[sandra] ${m}`, meta ?? ''),
    error: (m, meta) => console.error(`[sandra] ${m}`, meta ?? ''),
    query: (sql, ms, err) =>
      err
        ? console.error(`[sandra:sql] FAILED (${ms.toFixed(1)}ms) ${sql}`, err)
        : console.debug(`[sandra:sql] (${ms.toFixed(1)}ms) ${sql}`),
  };
}

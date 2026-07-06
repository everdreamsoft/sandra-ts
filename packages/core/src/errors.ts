/** Typed error hierarchy — replaces the PHP lib's echo/print_r/die behavior. */

export class SandraError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** Connection / driver level failure. */
export class SandraConnectionError extends SandraError {}

/** A SQL statement failed. Carries the statement (params are never included). */
export class SandraQueryError extends SandraError {
  constructor(
    message: string,
    public readonly sql: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** A reference value exceeds 255 chars and referenceOverflow is 'error'. */
export class ReferenceOverflowError extends SandraError {
  constructor(
    public readonly ref: string,
    public readonly length: number,
  ) {
    super(
      `Reference "${ref}" value is ${length} chars but the References column holds 255. ` +
        `Use entity storage for long values, or set referenceOverflow to 'truncate' or 'storage'.`,
    );
  }
}

/** Entity/concept not found where one was required. */
export class NotFoundError extends SandraError {}

/** Validation rules rejected a write. */
export class SandraValidationError extends SandraError {
  constructor(public readonly errors: Record<string, string[]>) {
    const first = Object.entries(errors)[0];
    super(first ? `Validation failed: ${first[0]}: ${first[1]?.[0] ?? ''}` : 'Validation failed');
  }
}

/** An event listener cancelled the operation (stopPropagation on *.creating/deleting). */
export class OperationCancelledError extends SandraError {}

/** Invalid usage of the API (bad arguments, misconfiguration). */
export class SandraUsageError extends SandraError {}

/** The acting principal lacks the required grant (ACL). */
export class AccessDeniedError extends SandraError {
  constructor(
    public readonly action: 'read' | 'write' | 'admin',
    public readonly resource: string,
  ) {
    super(`Access denied: ${action} on "${resource}"`);
  }
}

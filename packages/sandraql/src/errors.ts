/** Base class for all SandraQL errors. */
export class SandraQlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** Lexer / parser error with source position. */
export class SandraQlSyntaxError extends SandraQlError {
  constructor(
    message: string,
    public readonly line: number,
    public readonly column: number,
  ) {
    super(`${message} (line ${line}, column ${column})`);
  }
}

/** AST failed structural validation against the schema. */
export class SandraQlValidationError extends SandraQlError {
  constructor(
    message: string,
    public readonly path: string,
  ) {
    super(`${message} (at ${path})`);
  }
}

/** An executor received a valid AST node it does not support (yet). */
export class UnsupportedAstFeatureError extends SandraQlError {
  constructor(public readonly feature: string) {
    super(`Unsupported SandraQL AST feature: ${feature}`);
  }
}

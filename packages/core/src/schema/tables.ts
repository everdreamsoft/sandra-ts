/** Table names per env prefix — matches PHP System::resolveTableNames exactly. */

export interface TableNames {
  concept: string;
  triplet: string;
  reference: string;
  storage: string;
  config: string;
  embedding: string;
}

const IDENT_RE = /^[A-Za-z0-9_]+$/;

export function resolveTableNames(env: string): TableNames {
  if (!IDENT_RE.test(env)) {
    throw new Error(`Invalid env "${env}": only letters, digits and underscores are allowed`);
  }
  return {
    concept: `${env}_SandraConcept`,
    triplet: `${env}_SandraTriplets`,
    reference: `${env}_SandraReferences`,
    storage: `${env}_SandraDatastorage`,
    config: `${env}_SandraConfig`,
    embedding: `${env}_SandraEmbeddings`,
  };
}

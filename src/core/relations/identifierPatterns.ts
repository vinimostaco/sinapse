export interface IdentifierPattern {
  id: string;
  role: "write" | "read";
  /** Must have exactly one capture group — the identifier (e.g. a table name). */
  regex: RegExp;
}

/**
 * Small and deliberately non-exhaustive — this is not a SQL/ORM parser, just
 * the most common write/read spellings of a named resource (today: DB
 * tables). To add a pattern for a stack not covered here:
 *   1. add an entry with exactly one capture group;
 *   2. pick "write" for creation/definition/insertion, "read" for querying;
 *   3. add a case in test/relations.identifierPatterns.test.ts.
 * False positives here only cost the user a one-click rejection in
 * `sinapse relations review` — prefer recall over precision.
 */
export const IDENTIFIER_PATTERNS: IdentifierPattern[] = [
  {
    id: "sql-create-table",
    role: "write",
    regex: /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?([a-zA-Z_][\w.]*)[`"\]]?/gi,
  },
  {
    id: "sql-insert-into",
    role: "write",
    regex: /INSERT\s+INTO\s+[`"[]?([a-zA-Z_][\w.]*)[`"\]]?/gi,
  },
  {
    id: "orm-tablename",
    role: "write",
    regex: /(?:__tablename__|db_table|tableName)\s*[:=]\s*["'`]([a-zA-Z_]\w*)["'`]/gi,
  },
  {
    id: "orm-entity-decorator",
    role: "write",
    regex: /@Entity\(\s*["'`]([a-zA-Z_]\w*)["'`]\s*\)/gi,
  },
  {
    id: "sql-select-from",
    role: "read",
    regex: /FROM\s+[`"[]?([a-zA-Z_][\w.]*)[`"\]]?/gi,
  },
  {
    id: "query-builder-from",
    role: "read",
    regex: /\.from\(\s*["'`]([a-zA-Z_]\w*)["'`]\s*\)/gi,
  },
  {
    id: "query-builder-table",
    role: "read",
    regex: /\.table\(\s*["'`]([a-zA-Z_]\w*)["'`]\s*\)/gi,
  },
];

/**
 * Identifiers too generic to be a useful signal on their own. Extend this if
 * a recurring false positive shows up in practice; the AI-interpreted
 * rejection flow (see interpretRejection.ts) also feeds a user-extensible
 * custom stoplist at runtime — this one is only the hardcoded baseline.
 */
export const IDENTIFIER_STOPLIST = new Set([
  "select",
  "dual",
  "values",
  "set",
  "table",
  "where",
  "information_schema",
  "pg_catalog",
]);

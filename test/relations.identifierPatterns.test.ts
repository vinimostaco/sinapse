import { describe, expect, test } from "bun:test";
import { IDENTIFIER_PATTERNS, IDENTIFIER_STOPLIST } from "../src/core/relations/identifierPatterns.js";

function matchesOf(id: string, text: string): string[] {
  const pattern = IDENTIFIER_PATTERNS.find((p) => p.id === id)!;
  // Each pattern is a module-level `g` regex — matchAll clones it internally,
  // but exec()/test() on the same instance would carry lastIndex across
  // calls, so matchAll is the only safe way to reuse it across test cases.
  return [...text.matchAll(pattern.regex)].map((m) => m[1]);
}

describe("IDENTIFIER_PATTERNS", () => {
  test("sql-create-table casa nome simples e com IF NOT EXISTS", () => {
    expect(matchesOf("sql-create-table", "CREATE TABLE produtos (id INT);")).toEqual(["produtos"]);
    expect(matchesOf("sql-create-table", 'CREATE TABLE IF NOT EXISTS "produtos" (id INT);')).toEqual([
      "produtos",
    ]);
  });

  test("sql-insert-into casa a tabela alvo", () => {
    expect(matchesOf("sql-insert-into", "INSERT INTO produtos (nome) VALUES ('x');")).toEqual([
      "produtos",
    ]);
  });

  test("orm-tablename casa __tablename__, db_table e tableName", () => {
    expect(matchesOf("orm-tablename", '__tablename__ = "produtos"')).toEqual(["produtos"]);
    expect(matchesOf("orm-tablename", "db_table = 'produtos'")).toEqual(["produtos"]);
    expect(matchesOf("orm-tablename", 'tableName: "produtos"')).toEqual(["produtos"]);
  });

  test("orm-entity-decorator casa @Entity('nome')", () => {
    expect(matchesOf("orm-entity-decorator", "@Entity('produtos')\nclass Produto {}")).toEqual([
      "produtos",
    ]);
  });

  test("sql-select-from casa a tabela apos FROM", () => {
    expect(matchesOf("sql-select-from", "SELECT * FROM produtos WHERE id = 1;")).toEqual(["produtos"]);
  });

  test("query-builder-from e query-builder-table casam nome entre aspas", () => {
    expect(matchesOf("query-builder-from", "db.from('produtos').select('*')")).toEqual(["produtos"]);
    expect(matchesOf("query-builder-table", 'knex.table("produtos")')).toEqual(["produtos"]);
  });

  test("cada padrao tem exatamente um grupo de captura", () => {
    for (const pattern of IDENTIFIER_PATTERNS) {
      // A source string built from the pattern's own id keeps this generic
      // instead of re-deriving one fixture per pattern.
      // Skip both non-capturing groups `(?:` and backslash-escaped literal
      // parens `\(` (used to match literal "(" / ")" in code like ".from(") —
      // only a bare, unescaped "(" opens a real capturing group.
      const source = pattern.regex.source;
      const groupCount = (source.match(/(?<!\\)\((?!\?)/g) ?? []).length;
      expect(groupCount).toBe(1);
    }
  });
});

describe("IDENTIFIER_STOPLIST", () => {
  test("contem identificadores genericos demais para servir de sinal", () => {
    expect(IDENTIFIER_STOPLIST.has("select")).toBe(true);
    expect(IDENTIFIER_STOPLIST.has("table")).toBe(true);
    expect(IDENTIFIER_STOPLIST.has("produtos")).toBe(false);
  });
});

import { describe, expect, test } from "bun:test";
import { renderRulesSection } from "../src/vault/templates.js";

describe("renderRulesSection", () => {
  test("lista vazia nao produz secao nenhuma", () => {
    expect(renderRulesSection([])).toBe("");
  });

  test("regras viram uma lista com heading proprio", () => {
    expect(renderRulesSection(["nunca fazer X", "toda rota precisa de Y"])).toBe(
      "### Regras do projeto\n\n- nunca fazer X\n- toda rota precisa de Y",
    );
  });
});

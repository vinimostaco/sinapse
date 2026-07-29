import { describe, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import { expandUserPath } from "../src/core/paths.js";

describe("expandUserPath", () => {
  test("expande ~ para o home do usuario", () => {
    // Regression: the onboarding field is plain text, so "~/projects" reached
    // path.resolve() literally and became "$CWD/~/projects" — a directory that
    // does not exist, silently yielding zero projects.
    expect(expandUserPath("~/projects")).toBe(path.join(os.homedir(), "projects"));
    expect(expandUserPath("~")).toBe(os.homedir());
  });

  test("string vazia devolve vazio (nunca '/')", () => {
    // Regression: an empty field fell back to "/", launching a walk of the whole
    // filesystem — the opposite of what the prompt promised.
    expect(expandUserPath("")).toBe("");
    expect(expandUserPath("   ")).toBe("");
  });

  test("caminho absoluto passa intacto e relativo e resolvido", () => {
    expect(expandUserPath("/tmp/x")).toBe("/tmp/x");
    expect(path.isAbsolute(expandUserPath("./algum-lugar"))).toBe(true);
  });

  test("nao expande ~ no meio do caminho", () => {
    expect(expandUserPath("/tmp/~backup")).toBe("/tmp/~backup");
  });
});

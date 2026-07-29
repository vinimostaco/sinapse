import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { LOG_PATH, log, readLog } from "../src/daemon/log.js";

function seed(lines: number): void {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(
    LOG_PATH,
    Array.from({ length: lines }, (_, i) => `linha-${i}`).join("\n") + "\n",
  );
}

describe("readLog", () => {
  test("devolve apenas as ultimas N linhas", () => {
    seed(500);
    const out = readLog(5).split("\n");
    expect(out).toHaveLength(5);
    expect(out.at(-1)).toBe("linha-499");
  });

  test("contagem invalida cai no padrao em vez de despejar o log", () => {
    // Regression: `daemon logs -5` reached slice(5) and printed almost the whole
    // file instead of the last few lines.
    seed(500);
    expect(readLog(-5).split("\n")).toHaveLength(50);
    expect(readLog(0).split("\n")).toHaveLength(50);
    expect(readLog(Number.NaN).split("\n")).toHaveLength(50);
  });

  test("log inexistente nao lanca", () => {
    fs.rmSync(LOG_PATH, { force: true });
    expect(readLog(10)).toBe("(sem logs ainda)");
  });

  test("escreve e le de volta", () => {
    fs.rmSync(LOG_PATH, { force: true });
    log("info", "mensagem de teste");
    expect(readLog(1)).toContain("mensagem de teste");
  });
});

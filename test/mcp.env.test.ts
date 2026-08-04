import { describe, expect, test } from "bun:test";
import { registrationCommand, requiredEnv } from "../src/mcp/env.js";
import { getVault, resetVaultCache } from "../src/mcp/vault.js";
import type { SinapseConfig } from "../src/core/types.js";

function config(overrides: Partial<SinapseConfig> = {}): SinapseConfig {
  return {
    schemaVersion: 1,
    scanMode: "selected",
    scanRoots: [],
    vault: { path: "/tmp/vault", created: true, backend: "obsidian" },
    aiEngine: { adapterId: "claude-code" },
    reconcileStrategy: "propose",
    concurrency: 1,
    ...overrides,
  };
}

const notionConfig = config({
  vault: { path: "", created: false, backend: "notion", notion: { parentPageId: "abc" } },
});

/**
 * The client spawns the server as a bare child process — it never sources a
 * shell profile. Anything the user exported in `.zshrc` is simply absent, which
 * is the same trap `systemd --user` set for the daemon.
 */
describe("ambiente que o cliente precisa repassar", () => {
  test("vault Obsidian com home padrao nao exige nada", () => {
    // O suite roda com SINAPSE_HOME setado, entao esse item aparece sempre aqui;
    // o que importa e que o token do Notion nao entre sem necessidade.
    expect(requiredEnv(config()).map((r) => r.name)).not.toContain("NOTION_TOKEN");
  });

  test("vault Notion exige o token", () => {
    const names = requiredEnv(notionConfig).map((r) => r.name);
    expect(names).toContain("NOTION_TOKEN");
  });

  test("NOTION_API_KEY conta como token presente", () => {
    // O `notionTokenFromEnv` aceita os dois nomes; reportar "faltando" com um
    // deles definido mandaria o usuario atras de um problema que nao existe.
    const [token] = requiredEnv(notionConfig, { NOTION_API_KEY: "secret" }).filter(
      (r) => r.name === "NOTION_TOKEN",
    );
    expect(token!.present).toBe(true);
  });

  test("token vazio nao conta como presente", () => {
    const [token] = requiredEnv(notionConfig, { NOTION_TOKEN: "   " }).filter(
      (r) => r.name === "NOTION_TOKEN",
    );
    expect(token!.present).toBe(false);
  });

  test("a linha de registro carrega as variaveis exigidas, com placeholder", () => {
    const line = registrationCommand(requiredEnv(notionConfig));

    expect(line).toContain("claude mcp add sinapse");
    expect(line).toContain("--env NOTION_TOKEN=<notion_token>");
    expect(line).toContain(" mcp");
    // Nunca o valor real: iria para o scrollback e para o historico do shell.
    expect(line).not.toContain("secret");
  });
});

describe("vault preguicoso", () => {
  test("backend quebrado vira erro de ferramenta, nao morte do servidor", async () => {
    resetVaultCache();
    // Notion sem pagina-raiz: `createVaultBackend` lanca. Construido na subida,
    // isso mataria o processo durante o handshake e as ferramentas que so leem
    // estado local — projetos, regras, relacoes — cairiam junto sem precisar.
    const quebrado = config({ vault: { path: "", created: false, backend: "notion" } });

    await expect(getVault(quebrado)).rejects.toThrow(/Vault indisponivel/);
  });

  test("a falha nao fica memoizada — da para corrigir e tentar de novo", async () => {
    resetVaultCache();
    const quebrado = config({ vault: { path: "", created: false, backend: "notion" } });
    await expect(getVault(quebrado)).rejects.toThrow();

    // Mesmo processo, config corrigida: precisa funcionar sem reiniciar o cliente.
    const vault = await getVault(config({ vault: { path: "/tmp/v", created: true } }));
    expect(vault).toBeDefined();
    resetVaultCache();
  });
});

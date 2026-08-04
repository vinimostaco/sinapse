import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { projectNoteRelPath, moduleNoteRelPath } from "../core/analyzeProject.js";
import { loadConfig, loadProjects } from "../core/config.js";
import { loadRelations } from "../core/relations/store.js";
import type { ProjectRecord, SinapseConfig } from "../core/types.js";
import { DEFAULT_SEARCH_LIMIT } from "../vault/search.js";
import type { StoredNote } from "../vault/types.js";
import { exposedProjects, mcpConsentGiven } from "./consent.js";
import { moduleSlugs, projectSummaries, relationsFor, resolveForMcp } from "./data.js";
import { getVault } from "./vault.js";

/** Every tool answers with JSON text — structure survives a model better than prose. */
function ok(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

function fail(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

interface Live {
  config: SinapseConfig;
  projects: ProjectRecord[];
}

/**
 * Reads config and projects fresh on every request.
 *
 * Never cached at startup: the server is a long-lived process the client keeps
 * alive for the whole session, so caching would mean `projects mcp deny` has no
 * effect until the user restarts their client — a privacy revocation that
 * silently does not revoke.
 */
async function live(): Promise<Live | null> {
  const config = await loadConfig();
  if (!config) return null;
  return { config, projects: exposedProjects(config, await loadProjects()) };
}

const NOT_CONFIGURED =
  "Sinapse nao configurado nesta maquina (nenhum config.json encontrado). Rode `sinapse` primeiro.";
const NOT_CONSENTED =
  "Nenhum projeto e exposto: falta autorizar o servidor MCP. Rode `sinapse mcp setup`.";

/** Resolves a project or explains why it is not visible, without leaking the ones that are hidden. */
async function withProject(
  name: string,
  fn: (project: ProjectRecord, state: Live) => Promise<ReturnType<typeof ok>>,
) {
  const state = await live();
  if (!state) return fail(NOT_CONFIGURED);
  if (!mcpConsentGiven(state.config)) return fail(NOT_CONSENTED);

  const project = resolveForMcp(state.projects, name);
  if (!project) {
    const known = state.projects.map((p) => p.name).join(", ") || "(nenhum)";
    return fail(`Projeto '${name}' nao encontrado ou nao exposto. Disponiveis: ${known}`);
  }
  return fn(project, state);
}

/** Freshness travels with every note: a stale description trusted as current is worse than none. */
function noteEnvelope(note: StoredNote) {
  return {
    status: note.status,
    generatedAt: note.generatedAt,
    generatedBy: note.generatedBy,
    aviso:
      note.status === "conflict"
        ? "Nota em conflito: o codigo mudou e o texto gerado foi editado a mao. Pode estar desatualizada."
        : note.status === "stale"
          ? "O codigo mudou desde esta analise. Pode estar desatualizada."
          : undefined,
  };
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "sinapse", version: "0.1.0" });

  server.registerTool(
    "list_projects",
    {
      title: "Listar projetos",
      description:
        "Lista os projetos que o Sinapse acompanha nesta maquina, com caminho, data da ultima analise e quantas regras e relacoes cada um tem. Use primeiro, para saber o que existe alem do repositorio em que voce esta.",
      inputSchema: {},
    },
    async () => {
      const state = await live();
      if (!state) return fail(NOT_CONFIGURED);
      if (!mcpConsentGiven(state.config)) return fail(NOT_CONSENTED);
      return ok(projectSummaries(state.projects, await loadRelations()));
    },
  );

  server.registerTool(
    "get_project_rules",
    {
      title: "Regras do projeto",
      description:
        "Regras que o dono do projeto declarou explicitamente — convencoes e restricoes deliberadas que o codigo nao expressa sozinho. Sao intencao declarada, nao inferencia: valem mais que qualquer conclusao tirada da leitura dos arquivos, e respeita-las nao e opcional.",
      inputSchema: { project: z.string().describe("nome, id ou caminho do projeto") },
    },
    ({ project }) =>
      withProject(project, async (p) => ok({ project: p.name, rules: p.rules ?? [] })),
  );

  server.registerTool(
    "get_project_relations",
    {
      title: "Relacoes com outros projetos",
      description:
        "Como este projeto se liga aos outros projetos desta maquina: dependencias de pacote e recursos compartilhados, cada um com a evidencia (arquivo, linha, trecho) que o originou. Todas foram confirmadas por uma pessoa. Voce nao descobre isso lendo um repositorio so — e a informacao que nenhuma outra ferramenta tem.",
      inputSchema: { project: z.string().describe("nome, id ou caminho do projeto") },
    },
    ({ project }) =>
      withProject(project, async (p, state) =>
        ok({
          project: p.name,
          relations: relationsFor(state.projects, await loadRelations(), p),
        }),
      ),
  );

  server.registerTool(
    "get_project_overview",
    {
      title: "Visao geral do projeto",
      description:
        "Descricao de arquitetura do projeto vinda do vault: proposito, tecnologias e pontos de entrada, mais as anotacoes que o usuario escreveu a mao e a lista de modulos com nota propria. Traz o estado da nota — confie menos quando vier 'stale' ou 'conflict'.",
      inputSchema: { project: z.string().describe("nome, id ou caminho do projeto") },
    },
    ({ project }) =>
      withProject(project, async (p, state) => {
        const vault = await getVault(state.config);
        const note = await vault.readNote(projectNoteRelPath(p));
        if (!note) {
          return fail(`O projeto '${p.name}' ainda nao foi analisado. Rode \`sinapse scan\`.`);
        }
        return ok({
          project: p.name,
          path: p.path,
          ...noteEnvelope(note),
          arquitetura: note.generated,
          anotacoesDoUsuario: note.userNotes,
          modulos: await moduleSlugs(p),
        });
      }),
  );

  server.registerTool(
    "get_module_note",
    {
      title: "Nota de um modulo",
      description:
        "Resumo previamente gerado de um modulo (um diretorio) do projeto. Atalho de orientacao, nao fonte de verdade: foi escrito num scan anterior e pode estar defasado. Se voce tem acesso aos arquivos do modulo, le-los e sempre mais confiavel. Use os slugs devolvidos por get_project_overview.",
      inputSchema: {
        project: z.string().describe("nome, id ou caminho do projeto"),
        module: z.string().describe("slug do modulo, como listado em get_project_overview"),
      },
    },
    ({ project, module }) =>
      withProject(project, async (p, state) => {
        const vault = await getVault(state.config);
        const note = await vault.readNote(moduleNoteRelPath(p, module));
        if (!note) {
          const known = (await moduleSlugs(p)).join(", ") || "(nenhum)";
          return fail(`Modulo '${module}' sem nota em '${p.name}'. Disponiveis: ${known}`);
        }
        return ok({
          project: p.name,
          module,
          ...noteEnvelope(note),
          descricao: note.generated,
          anotacoesDoUsuario: note.userNotes,
        });
      }),
  );

  server.registerTool(
    "search_notes",
    {
      title: "Buscar nas notas",
      description:
        "Busca texto em todas as notas do vault, atravessando projetos — util para perguntas do tipo 'quais dos meus projetos mencionam a tabela pagamentos?'. Ignora acentos e maiusculas. Diz de onde veio cada trecho: 'anotacao-do-usuario' vale mais que 'gerado', porque foi uma pessoa que escreveu.",
      inputSchema: {
        query: z.string().min(2).describe("texto a procurar"),
        limit: z.number().int().min(1).max(50).optional().describe("maximo de resultados (padrao 20)"),
      },
    },
    async ({ query, limit }) => {
      const state = await live();
      if (!state) return fail(NOT_CONFIGURED);
      if (!mcpConsentGiven(state.config)) return fail(NOT_CONSENTED);

      const want = limit ?? DEFAULT_SEARCH_LIMIT;
      const vault = await getVault(state.config);
      // Over-fetch: the exposure filter below runs after the backend applied its
      // limit, so asking for exactly `want` would return nothing when the first
      // page happens to be all notes from projects the user pulled out.
      const result = await vault.searchNotes(query, { limit: Math.min(want * 4, 60) });

      // Only notes under an exposed project's folder. The cross-project
      // relations note (`Sinapse/Relations/`) is excluded on purpose: it names
      // every project, including denied ones, and `get_project_relations`
      // already serves that per project with the right filtering.
      const allowed = state.projects.map((p) => `Sinapse/${p.vaultSubpath}/`);
      const visible = result.hits.filter((h) => allowed.some((prefix) => h.relPath.startsWith(prefix)));
      const hits = visible.slice(0, want);
      const incomplete = result.truncated || visible.length > hits.length;

      return ok({
        query,
        hits,
        notasVarridas: result.scanned,
        buscaIncompleta: incomplete,
        ...(incomplete
          ? { aviso: "Ha mais resultados do que os devolvidos, ou a varredura parou antes de cobrir o vault inteiro." }
          : {}),
      });
    },
  );

  return server;
}

/**
 * Runs the server on stdio.
 *
 * Nothing may write to stdout besides the protocol — a stray console.log
 * corrupts the JSON-RPC stream and the client sees a broken server. Diagnostics
 * go to stderr, which the client treats as logs.
 */
export async function runMcpServer(): Promise<void> {
  await buildServer().connect(new StdioServerTransport());
}

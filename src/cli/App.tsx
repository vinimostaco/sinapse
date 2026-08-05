import fs from "node:fs/promises";
import os from "node:os";
import React, { useEffect, useState } from "react";
import { Box, Text, useApp } from "ink";
import SelectInput from "ink-select-input";
import { Header } from "./components/Header.js";
import { Panel } from "./components/Panel.js";
import { HelpBar } from "./components/HelpBar.js";
import { MultiSelect } from "./components/MultiSelect.js";
import { PathInput } from "./components/PathInput.js";
import { RequiredTextInput } from "./components/RequiredTextInput.js";
import { RuleListInput } from "./components/RuleListInput.js";
import { SynapseAnimation } from "./components/SynapseAnimation.js";
import { discoverProjects } from "../core/scanner.js";
import { DEFAULT_VAULT_PATH, expandUserPath } from "../core/paths.js";
import { ensureSinapseHome, saveConfig, saveProjects } from "../core/config.js";
import { projectIdFor } from "../core/projectId.js";
import { detectAllAdapters, type DetectedAdapter } from "../adapters/registry.js";
import { ObsidianVaultBackend } from "../vault/obsidian.js";
import { NotionVaultBackend } from "../vault/notion/backend.js";
import { notionPageIdFrom } from "../vault/notion/pageId.js";
import type { DiscoveredProject, ProjectRecord, ScanMode, SinapseConfig } from "../core/types.js";

type Step =
  | { kind: "mode" }
  | { kind: "roots"; mode: ScanMode }
  | { kind: "discovering"; mode: ScanMode; root: string }
  | { kind: "projects"; mode: ScanMode; root: string; discovered: DiscoveredProject[] }
  | { kind: "backendChoice"; ctx: Ctx }
  | { kind: "notionPage"; ctx: Ctx }
  | { kind: "vaultChoice"; ctx: Ctx }
  | { kind: "vaultPath"; ctx: Ctx; label: string }
  | { kind: "detectingEngines"; ctx: Ctx }
  | { kind: "enginePick"; ctx: Ctx; detected: DetectedAdapter[] }
  | { kind: "consent"; ctx: Ctx }
  | { kind: "rules"; ctx: Ctx; index: number }
  | { kind: "saving"; ctx: Ctx }
  | { kind: "done"; ctx: Ctx }
  | { kind: "error"; message: string };

interface Ctx {
  mode: ScanMode;
  root: string;
  selected: DiscoveredProject[];
  vaultPath: string;
  /** false when the user pointed at a vault they already have. */
  vaultIsNew: boolean;
  backend: "obsidian" | "notion";
  /** Notion page the Sinapse database is created under; empty for Obsidian. */
  notionParentPageId: string;
  aiEngineId: string;
  /** Paths of projects the user explicitly agreed to send to the AI engine. */
  consentedPaths: Set<string>;
  /** Principal rules declared per project (by path), see specs/003-regras-do-projeto. */
  rulesByPath: Record<string, string[]>;
}

/** Order used only to compute "passo N de M" progress — approximate across branches. */
const STEP_ORDER: Step["kind"][] = [
  "mode",
  "roots",
  "discovering",
  "projects",
  "backendChoice",
  "notionPage",
  "vaultChoice",
  "vaultPath",
  "detectingEngines",
  "enginePick",
  "consent",
  "rules",
  "saving",
  "done",
];
const TOTAL_STEPS = 9; // notionPage/vaultPath and the loading steps are optional sub-steps

function progressLabel(kind: Step["kind"]): string | null {
  const idx = STEP_ORDER.indexOf(kind);
  if (idx === -1 || kind === "done" || kind === "error") return null;
  return `passo ${Math.min(idx + 1, TOTAL_STEPS)} de ${TOTAL_STEPS}`;
}

export function App(): React.ReactElement {
  const { exit } = useApp();
  const [step, setStep] = useState<Step>({ kind: "mode" });

  useEffect(() => {
    if (step.kind === "discovering") {
      discoverProjects([step.root])
        .then((discovered) => setStep({ kind: "projects", mode: step.mode, root: step.root, discovered }))
        .catch((err) => setStep({ kind: "error", message: (err as Error).message }));
    }
    if (step.kind === "detectingEngines") {
      detectAllAdapters()
        .then((detected) => setStep({ kind: "enginePick", ctx: step.ctx, detected }))
        .catch((err) => setStep({ kind: "error", message: (err as Error).message }));
    }
    if (step.kind === "saving") {
      void saveOnboarding(step.ctx)
        .then(() => setStep({ kind: "done", ctx: step.ctx }))
        .catch((err) => setStep({ kind: "error", message: (err as Error).message }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.kind]);

  const progress = progressLabel(step.kind);

  return (
    <Box flexDirection="column">
      <Header subtitle={progress ? `onboarding · ${progress}` : undefined} />
      {renderStep(step, setStep, exit)}
    </Box>
  );
}

async function saveOnboarding(ctx: Ctx): Promise<void> {
  await ensureSinapseHome();

  let notion: SinapseConfig["vault"]["notion"];

  if (ctx.backend === "notion") {
    // Creating the database here surfaces a bad token or an unshared page while
    // the wizard is still open, instead of on the first unattended scan.
    const backend = new NotionVaultBackend({ parentPageId: ctx.notionParentPageId });
    await backend.init();
    notion = { parentPageId: ctx.notionParentPageId };
  } else if (ctx.vaultIsNew) {
    // The wizard promised to create the vault — do it here rather than
    // deferring to the first scan, so the user can open it in Obsidian
    // immediately after onboarding.
    await new ObsidianVaultBackend(ctx.vaultPath).init();
  } else {
    const stats = await fs.stat(ctx.vaultPath).catch(() => null);
    if (!stats?.isDirectory()) {
      throw new Error(`Vault existente nao encontrado em ${ctx.vaultPath}.`);
    }
  }

  const config: SinapseConfig = {
    schemaVersion: 1,
    scanMode: ctx.mode,
    scanRoots: [ctx.root],
    vault: { path: ctx.vaultPath, created: ctx.vaultIsNew, backend: ctx.backend, notion },
    aiEngine: { adapterId: ctx.aiEngineId },
    reconcileStrategy: "propose",
    concurrency: 1,
  };
  await saveConfig(config);

  const now = new Date().toISOString();
  const projects: ProjectRecord[] = ctx.selected.map((p) => {
    const id = projectIdFor(p.path);
    return {
      id,
      path: p.path,
      name: p.name,
      enabledAt: now,
      vaultSubpath: id,
      lastFullScan: null,
      consented: ctx.consentedPaths.has(p.path),
      rules: ctx.rulesByPath[p.path] ?? [],
    };
  });
  await saveProjects(projects);
}

const SELECT_KEYS = [
  { key: "↑↓", label: "navegar" },
  { key: "enter", label: "confirmar" },
];
const TEXT_KEYS = [{ key: "enter", label: "confirmar" }];

function renderStep(step: Step, setStep: (s: Step) => void, exit: () => void): React.ReactElement {
  switch (step.kind) {
    case "mode":
      return (
        <Box flexDirection="column">
          <Panel title="Escopo">
            <Text>Habilitar o Sinapse para qual escopo de projetos?</Text>
            <Box marginTop={1}>
              <SelectInput
                items={[
                  { label: "Qualquer projeto detectado na maquina", value: "global" as ScanMode },
                  { label: "Selecionar projetos especificos", value: "selected" as ScanMode },
                ]}
                onSelect={(item) => setStep({ kind: "roots", mode: item.value })}
              />
            </Box>
          </Panel>
          <Box marginTop={1}>
            <HelpBar keys={SELECT_KEYS} />
          </Box>
        </Box>
      );

    case "roots":
      return (
        <Box flexDirection="column">
          <Panel title="Raiz de busca">
            <Text dimColor>O Sinapse nunca varre o disco inteiro — confirme ou edite:</Text>
            <Box marginTop={1}>
              <PathInput
                initialValue={os.homedir()}
                onSubmit={(value) => {
                  // An empty field used to fall back to "/", launching a walk of
                  // the entire filesystem — the exact opposite of the promise above.
                  const root = expandUserPath(value) || os.homedir();
                  setStep({ kind: "discovering", mode: step.mode, root });
                }}
              />
            </Box>
          </Panel>
          <Box marginTop={1}>
            <HelpBar keys={TEXT_KEYS} />
          </Box>
        </Box>
      );

    case "discovering":
      return (
        <Panel title="Procurando projetos">
          <Text color="cyan">Escaneando {step.root}...</Text>
        </Panel>
      );

    case "projects": {
      // Folders that only have a package.json/pyproject.toml/etc but no configured
      // git remote are usually vendored SDKs or example dirs bundled inside some
      // other tool, not projects the user actually works on — a remote is the
      // signal that this is a real repo the user cloned on purpose.
      const withRemote = step.discovered.filter((p) => p.remoteUrl);
      const skipped = step.discovered.length - withRemote.length;

      if (withRemote.length === 0) {
        return (
          <Box flexDirection="column">
            <Panel title="Nenhum repositorio encontrado" color="yellow">
              <Text color="yellow">
                {step.discovered.length === 0
                  ? `Nenhum projeto encontrado em ${step.root}.`
                  : `${step.discovered.length} pasta(s) com marcador de projeto encontradas em ${step.root}, mas nenhuma com remote git configurado.`}
              </Text>
              <Text dimColor>
                Marcadores procurados: .git, package.json, pyproject.toml, go.mod, Cargo.toml, etc.
              </Text>
            </Panel>
            <FailAndExit exit={exit} />
          </Box>
        );
      }
      if (step.mode === "global") {
        const ctx: Ctx = {
          mode: step.mode,
          root: step.root,
          selected: withRemote,
          vaultPath: DEFAULT_VAULT_PATH,
          vaultIsNew: true,
          backend: "obsidian",
          notionParentPageId: "",
          aiEngineId: "",
          consentedPaths: new Set(),
          rulesByPath: {},
        };
        return renderVaultChoice(ctx, setStep);
      }
      return (
        <Panel title={`Selecionar projetos (${withRemote.length} encontrados)`}>
          {skipped > 0 ? (
            <Text dimColor>
              {skipped} pasta(s) sem remote git configurado foram ignoradas (ex: SDKs vendorizados).
            </Text>
          ) : null}
          <MultiSelect
            items={withRemote.map((p) => ({ label: p.name, value: p, hint: p.path }))}
            onSubmit={(selected) =>
              setStep({
                kind: "backendChoice",
                ctx: {
                  mode: step.mode,
                  root: step.root,
                  selected,
                  vaultPath: DEFAULT_VAULT_PATH,
                  vaultIsNew: true,
                  backend: "obsidian",
                  notionParentPageId: "",
                  aiEngineId: "",
                  consentedPaths: new Set(),
                  rulesByPath: {},
                },
              })
            }
          />
        </Panel>
      );
    }

    case "backendChoice":
      return (
        <Panel title="Onde as notas devem ficar">
          <SelectInput
            items={[
              { label: "Obsidian — pasta de arquivos .md na sua maquina", value: "obsidian" as const },
              { label: "Notion — banco de dados numa pagina do seu workspace", value: "notion" as const },
            ]}
            onSelect={(item) =>
              setStep(
                item.value === "notion"
                  ? { kind: "notionPage", ctx: { ...step.ctx, backend: "notion" } }
                  : { kind: "vaultChoice", ctx: { ...step.ctx, backend: "obsidian" } },
              )
            }
          />
        </Panel>
      );

    case "notionPage":
      return (
        <Box flexDirection="column">
          <Panel title="Pagina-raiz no Notion">
            <Text>Cole o ID (ou a URL) da pagina onde o banco "Sinapse" sera criado.</Text>
            <Box marginTop={1} flexDirection="column">
              <Text dimColor>1. Crie uma integracao interna em notion.so/my-integrations</Text>
              <Text dimColor>2. Exporte o token como NOTION_TOKEN</Text>
              <Text dimColor>3. Na pagina, use "..." {String.fromCharCode(8250)} Conexoes e adicione a integracao</Text>
            </Box>
            <Box marginTop={1}>
              <RequiredTextInput
                prompt="ID ou URL da pagina:"
                onSubmit={(value) => {
                  // A paste that isn't a Notion link would otherwise throw out
                  // of render and take the whole wizard down.
                  try {
                    setStep({
                      kind: "detectingEngines",
                      ctx: { ...step.ctx, notionParentPageId: notionPageIdFrom(value) },
                    });
                  } catch (err) {
                    setStep({ kind: "error", message: err instanceof Error ? err.message : String(err) });
                  }
                }}
              />
            </Box>
          </Panel>
          <Box marginTop={1}>
            <HelpBar keys={TEXT_KEYS} />
          </Box>
        </Box>
      );

    case "vaultChoice":
      return renderVaultChoice(step.ctx, setStep);

    case "vaultPath":
      return (
        <Box flexDirection="column">
          <Panel title="Caminho do vault">
            <Text>{step.label}</Text>
            <Box marginTop={1}>
              <PathInput
                initialValue={step.ctx.vaultPath}
                onSubmit={(value) =>
                  setStep({
                    kind: "detectingEngines",
                    ctx: { ...step.ctx, vaultPath: expandUserPath(value) || step.ctx.vaultPath },
                  })
                }
              />
            </Box>
          </Panel>
          <Box marginTop={1}>
            <HelpBar keys={TEXT_KEYS} />
          </Box>
        </Box>
      );

    case "detectingEngines":
      return (
        <Panel title="Motor de IA">
          <Text color="cyan">Detectando motores de IA disponiveis na maquina...</Text>
          <Box marginTop={1}>
            <SynapseAnimation width={48} height={7} />
          </Box>
        </Panel>
      );

    case "enginePick": {
      const installed = step.detected.filter((d) => d.detection.installed);
      if (installed.length === 0) {
        return (
          <Box flexDirection="column">
            <Panel title="Nenhum motor de IA detectado" color="red">
              <Text color="red">Nenhum motor de IA detectado na maquina.</Text>
              <Text dimColor>
                Instale/configure uma CLI suportada (ex: Claude Code) ou defina uma env var de API key
                (ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_API_KEY) e rode `sinapse` novamente.
              </Text>
            </Panel>
            <FailAndExit exit={exit} />
          </Box>
        );
      }
      return (
        <Box flexDirection="column">
          <Panel title="Motor de IA">
            <Text>Qual motor de IA usar para analisar os projetos?</Text>
            <Box marginTop={1}>
              <SelectInput
                items={installed.map((d) => ({
                  label: `${d.adapter.displayName}${d.detection.canIncurCost ? " (pode gerar custo)" : ""}`,
                  value: d.adapter.id,
                }))}
                onSelect={(item) => setStep({ kind: "consent", ctx: { ...step.ctx, aiEngineId: item.value } })}
              />
            </Box>
          </Panel>
          <Box marginTop={1}>
            <HelpBar keys={SELECT_KEYS} />
          </Box>
        </Box>
      );
    }

    case "consent":
      return (
        <Panel title={`Consentimento · envio para ${step.ctx.aiEngineId}`}>
          <Text dimColor>
            Nada e enviado sem consentimento explicito — nenhum projeto vem pre-selecionado.
          </Text>
          <Box marginTop={1}>
            <MultiSelect
              items={step.ctx.selected.map((p) => ({ label: p.name, value: p.path, hint: p.path }))}
              onSubmit={(consented) => {
                const nextCtx = { ...step.ctx, consentedPaths: new Set(consented) };
                // "projects" already requires at least one selection (MultiSelect
                // refuses an empty submit), so this is always non-empty in
                // practice — guarded anyway rather than relying on that from afar.
                setStep(
                  nextCtx.selected.length > 0
                    ? { kind: "rules", ctx: nextCtx, index: 0 }
                    : { kind: "saving", ctx: nextCtx },
                );
              }}
            />
          </Box>
        </Panel>
      );

    case "rules": {
      // index is always in bounds: the transition into "rules" only happens
      // with a non-empty selection, and each submit either advances within
      // bounds or jumps straight to "saving" (see the two setStep calls below
      // and in the "consent" case above).
      const project = step.ctx.selected[step.index]!;
      return (
        <Panel title={`Regras principais (${step.index + 1}/${step.ctx.selected.length})`}>
          <Text dimColor>
            Convencoes ou restricoes que a IA deve sempre respeitar ao descrever este projeto —
            opcional, a maioria dos projetos nao declara nenhuma.
          </Text>
          <Box marginTop={1}>
            <RuleListInput
              key={project.path}
              projectName={project.name}
              onSubmit={(rules) => {
                const rulesByPath = { ...step.ctx.rulesByPath };
                if (rules.length > 0) rulesByPath[project.path] = rules;
                const nextCtx = { ...step.ctx, rulesByPath };
                const nextIndex = step.index + 1;
                setStep(
                  nextIndex < step.ctx.selected.length
                    ? { kind: "rules", ctx: nextCtx, index: nextIndex }
                    : { kind: "saving", ctx: nextCtx },
                );
              }}
            />
          </Box>
        </Panel>
      );
    }

    case "saving":
      return (
        <Panel title="Salvando">
          <Text color="cyan">Salvando configuracao...</Text>
        </Panel>
      );

    case "done":
      return (
        <Box flexDirection="column">
          <Panel title="Configuracao concluida" color="green">
            <Text color="green">Tudo pronto.</Text>
            <Box marginTop={1} flexDirection="column">
              <Text>
                <Text dimColor>vault        </Text>
                {step.ctx.vaultPath}
              </Text>
              <Text>
                <Text dimColor>projetos     </Text>
                {step.ctx.selected.length} habilitado(s)
              </Text>
              <Text>
                <Text dimColor>consentimento</Text> {step.ctx.consentedPaths.size} de{" "}
                {step.ctx.selected.length}
              </Text>
              <Text>
                <Text dimColor>motor de IA  </Text>
                {step.ctx.aiEngineId}
              </Text>
              {Object.keys(step.ctx.rulesByPath).length > 0 ? (
                <Text>
                  <Text dimColor>regras       </Text>
                  {Object.values(step.ctx.rulesByPath).reduce((n, r) => n + r.length, 0)} declarada(s)
                  em {Object.keys(step.ctx.rulesByPath).length} projeto(s)
                </Text>
              ) : null}
            </Box>
          </Panel>
          <Box marginTop={1} flexDirection="column">
            <Text dimColor>Rode `sinapse scan` para gerar as notas no vault.</Text>
            {step.ctx.consentedPaths.size < step.ctx.selected.length ? (
              <Text dimColor>Use `sinapse projects consent &lt;nome&gt;` para liberar os demais depois.</Text>
            ) : null}
          </Box>
          <ExitOnMount exit={exit} />
        </Box>
      );

    case "error":
      return (
        <Box flexDirection="column">
          <Panel title="Erro" color="red">
            <Text color="red">{step.message}</Text>
          </Panel>
          <FailAndExit exit={exit} />
        </Box>
      );
  }
}

function renderVaultChoice(ctx: Ctx, setStep: (s: Step) => void): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Panel title="Vault do Obsidian">
        <Text>Onde fica o vault?</Text>
        <Box marginTop={1}>
          <SelectInput
            items={[
              { label: `Criar vault novo em ${DEFAULT_VAULT_PATH} (padrao)`, value: "new-default" },
              { label: "Criar vault novo em outro caminho", value: "new-custom" },
              { label: "Usar um vault existente", value: "existing" },
            ]}
            onSelect={(item) => {
              if (item.value === "new-default") {
                setStep({
                  kind: "detectingEngines",
                  ctx: { ...ctx, vaultPath: DEFAULT_VAULT_PATH, vaultIsNew: true },
                });
              } else if (item.value === "new-custom") {
                setStep({
                  kind: "vaultPath",
                  ctx: { ...ctx, vaultIsNew: true },
                  label: "Caminho para o novo vault:",
                });
              } else {
                setStep({
                  kind: "vaultPath",
                  ctx: { ...ctx, vaultIsNew: false },
                  label: "Caminho do vault existente:",
                });
              }
            }}
          />
        </Box>
      </Panel>
      <Box marginTop={1}>
        <HelpBar keys={SELECT_KEYS} />
      </Box>
    </Box>
  );
}

function ExitOnMount({ exit }: { exit: () => void }): null {
  useEffect(() => {
    exit();
  }, [exit]);
  return null;
}

/**
 * Terminal failure states used to render and then just sit there: Ink keeps the
 * process alive on a raw-mode TTY, so the user's terminal hung until Ctrl+C and
 * the command still exited 0.
 */
function FailAndExit({ exit }: { exit: () => void }): null {
  useEffect(() => {
    process.exitCode = 1;
    exit();
  }, [exit]);
  return null;
}

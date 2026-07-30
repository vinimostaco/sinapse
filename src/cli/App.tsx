import fs from "node:fs/promises";
import os from "node:os";
import React, { useEffect, useState } from "react";
import { Box, Text, useApp } from "ink";
import SelectInput from "ink-select-input";
import { Header } from "./components/Header.js";
import { MultiSelect } from "./components/MultiSelect.js";
import { PathInput } from "./components/PathInput.js";
import { discoverProjects } from "../core/scanner.js";
import { DEFAULT_VAULT_PATH, expandUserPath } from "../core/paths.js";
import { ensureSinapseHome, saveConfig, saveProjects } from "../core/config.js";
import { projectIdFor } from "../core/projectId.js";
import { detectAllAdapters, type DetectedAdapter } from "../adapters/registry.js";
import { ObsidianVaultBackend } from "../vault/obsidian.js";
import type { DiscoveredProject, ProjectRecord, ScanMode, SinapseConfig } from "../core/types.js";

type Step =
  | { kind: "mode" }
  | { kind: "roots"; mode: ScanMode }
  | { kind: "discovering"; mode: ScanMode; root: string }
  | { kind: "projects"; mode: ScanMode; root: string; discovered: DiscoveredProject[] }
  | { kind: "vaultChoice"; ctx: Ctx }
  | { kind: "vaultPath"; ctx: Ctx; label: string }
  | { kind: "detectingEngines"; ctx: Ctx }
  | { kind: "enginePick"; ctx: Ctx; detected: DetectedAdapter[] }
  | { kind: "consent"; ctx: Ctx }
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
  aiEngineId: string;
  /** Paths of projects the user explicitly agreed to send to the AI engine. */
  consentedPaths: Set<string>;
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

  return (
    <Box flexDirection="column">
      <Header />
      {renderStep(step, setStep, exit)}
    </Box>
  );
}

async function saveOnboarding(ctx: Ctx): Promise<void> {
  await ensureSinapseHome();

  if (ctx.vaultIsNew) {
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
    vault: { path: ctx.vaultPath, created: ctx.vaultIsNew },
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
    };
  });
  await saveProjects(projects);
}

function renderStep(step: Step, setStep: (s: Step) => void, exit: () => void): React.ReactElement {
  switch (step.kind) {
    case "mode":
      return (
        <Box flexDirection="column">
          <Text>Habilitar o Sinapse para qual escopo de projetos?</Text>
          <SelectInput
            items={[
              { label: "Qualquer projeto detectado na maquina", value: "global" as ScanMode },
              { label: "Selecionar projetos especificos", value: "selected" as ScanMode },
            ]}
            onSelect={(item) => setStep({ kind: "roots", mode: item.value })}
          />
        </Box>
      );

    case "roots":
      return (
        <Box flexDirection="column">
          <Text>Raiz de busca (o Sinapse nunca varre o disco inteiro — confirme ou edite):</Text>
          <PathInput
            initialValue={os.homedir()}
            onSubmit={(value) => {
              // An empty field used to fall back to "/", launching a walk of the
              // entire filesystem — the exact opposite of the promise above it.
              const root = expandUserPath(value) || os.homedir();
              setStep({ kind: "discovering", mode: step.mode, root });
            }}
          />
        </Box>
      );

    case "discovering":
      return <Text color="cyan">Procurando projetos em {step.root}...</Text>;

    case "projects": {
      if (step.discovered.length === 0) {
        return (
          <Box flexDirection="column">
            <Text color="yellow">Nenhum projeto encontrado em {step.root}.</Text>
            <Text dimColor>Marcadores procurados: .git, package.json, pyproject.toml, go.mod, Cargo.toml, etc.</Text>
            <FailAndExit exit={exit} />
          </Box>
        );
      }
      if (step.mode === "global") {
        const ctx: Ctx = {
          mode: step.mode,
          root: step.root,
          selected: step.discovered,
          vaultPath: DEFAULT_VAULT_PATH,
          vaultIsNew: true,
          aiEngineId: "",
          consentedPaths: new Set(),
        };
        return renderVaultChoice(ctx, setStep);
      }
      return (
        <Box flexDirection="column">
          <Text>Selecione os projetos ({step.discovered.length} encontrados):</Text>
          <MultiSelect
            items={step.discovered.map((p) => ({ label: p.name, value: p, hint: p.path }))}
            onSubmit={(selected) =>
              setStep({
                kind: "vaultChoice",
                ctx: {
                  mode: step.mode,
                  root: step.root,
                  selected,
                  vaultPath: DEFAULT_VAULT_PATH,
                  vaultIsNew: true,
                  aiEngineId: "",
                  consentedPaths: new Set(),
                },
              })
            }
          />
        </Box>
      );
    }

    case "vaultChoice":
      return renderVaultChoice(step.ctx, setStep);

    case "vaultPath":
      return (
        <Box flexDirection="column">
          <Text>{step.label}</Text>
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
      );

    case "detectingEngines":
      return <Text color="cyan">Detectando motores de IA disponiveis na maquina...</Text>;

    case "enginePick": {
      const installed = step.detected.filter((d) => d.detection.installed);
      if (installed.length === 0) {
        return (
          <Box flexDirection="column">
            <Text color="red">Nenhum motor de IA detectado na maquina.</Text>
            <Text dimColor>
              Instale/configure uma CLI suportada (ex: Claude Code) ou defina uma env var de API key
              (ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_API_KEY) e rode `sinapse` novamente.
            </Text>
            <FailAndExit exit={exit} />
          </Box>
        );
      }
      return (
        <Box flexDirection="column">
          <Text>Qual motor de IA usar para analisar os projetos?</Text>
          <SelectInput
            items={installed.map((d) => ({
              label: `${d.adapter.displayName}${d.detection.canIncurCost ? " (pode gerar custo)" : ""}`,
              value: d.adapter.id,
            }))}
            onSelect={(item) => setStep({ kind: "consent", ctx: { ...step.ctx, aiEngineId: item.value } })}
          />
        </Box>
      );
    }

    case "consent":
      return (
        <Box flexDirection="column">
          <Text>
            Selecione quais projetos podem ter o codigo enviado para{" "}
            <Text bold>{step.ctx.aiEngineId}</Text>:
          </Text>
          <Text dimColor>
            Nada e enviado sem consentimento explicito — nenhum projeto vem pre-selecionado.
          </Text>
          <MultiSelect
            items={step.ctx.selected.map((p) => ({ label: p.name, value: p.path, hint: p.path }))}
            onSubmit={(consented) =>
              setStep({
                kind: "saving",
                ctx: { ...step.ctx, consentedPaths: new Set(consented) },
              })
            }
          />
        </Box>
      );

    case "saving":
      return <Text color="cyan">Salvando configuracao...</Text>;

    case "done":
      return (
        <Box flexDirection="column">
          <Text color="green">Configuracao concluida.</Text>
          <Text>Vault: {step.ctx.vaultPath}</Text>
          <Text>Projetos habilitados: {step.ctx.selected.length}</Text>
          <Text>Com consentimento para envio a IA: {step.ctx.consentedPaths.size}</Text>
          <Text>Motor de IA: {step.ctx.aiEngineId}</Text>
          <Box marginTop={1}>
            <Text dimColor>Rode `sinapse scan` para gerar as notas no vault.</Text>
            {step.ctx.consentedPaths.size < step.ctx.selected.length ? (
              <Text dimColor>
                Use `sinapse projects consent &lt;nome&gt;` para liberar os demais depois.
              </Text>
            ) : null}
          </Box>
          <ExitOnMount exit={exit} />
        </Box>
      );

    case "error":
      return (
        <Box flexDirection="column">
          <Text color="red">Erro: {step.message}</Text>
          <FailAndExit exit={exit} />
        </Box>
      );
  }
}

function renderVaultChoice(ctx: Ctx, setStep: (s: Step) => void): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Text>Onde fica o vault do Obsidian?</Text>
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

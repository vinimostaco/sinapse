#!/usr/bin/env node
import React from "react";
import { render } from "ink";
import { Bootstrap } from "./Bootstrap.js";
import { DashboardApp } from "./DashboardApp.js";
import { ReviewApp } from "./ReviewApp.js";
import { RelationsReviewApp } from "./RelationsReviewApp.js";
import { runScan } from "./commands/scan.js";
import {
  daemonInstall,
  daemonLogs,
  daemonPause,
  daemonResume,
  daemonScan,
  daemonStart,
  daemonStatus,
  daemonStop,
} from "./commands/daemon.js";
import {
  projectsAdd,
  projectsConsent,
  projectsList,
  projectsMcpAllow,
  projectsMcpDeny,
  projectsRemove,
  projectsRevoke,
  projectsRulesAdd,
  projectsRulesList,
  projectsRulesRemove,
} from "./commands/projects.js";
import { relationsList, relationsScan } from "./commands/relations.js";
import { runExport } from "./commands/export.js";
import { mcpRevoke, mcpSetup, mcpStatus } from "./commands/mcp.js";
import { resolveEngineAdapter } from "../adapters/registry.js";
import { loadConfig } from "../core/config.js";
import { runDaemon } from "../daemon/server.js";

function printHelp(): void {
  console.log(`Uso:
  sinapse                    Onboarding interativo
  sinapse scan [--force]     Atualiza o vault (só o que mudou; --force reanalisa tudo)
  sinapse review             Revisa notas em conflito (aceitar/manter a sua)
  sinapse dashboard          Painel ao vivo do daemon

  sinapse projects list             Lista projetos habilitados
  sinapse projects add <caminho>    Habilita um projeto sem refazer o onboarding
  sinapse projects remove <nome>    Remove um projeto (as notas no vault ficam)
  sinapse projects consent [nome]   Autoriza envio do codigo a IA (todos, se omitido)
  sinapse projects revoke <nome>    Revoga o consentimento de um projeto
  sinapse projects rules list <nome>          Lista as regras principais do projeto
  sinapse projects rules add <nome> <regra>   Adiciona uma regra principal
  sinapse projects rules remove <nome> <n>    Remove a regra de indice n (ver 'rules list')

  sinapse projects mcp allow <nome>   Volta a servir o projeto pelo MCP
  sinapse projects mcp deny <nome>    Tira o projeto do servidor MCP

  sinapse mcp setup [--yes]  Autoriza o servidor MCP a expor os projetos
  sinapse mcp status         Mostra o consentimento e o que esta exposto
  sinapse mcp revoke         Revoga o consentimento (nada mais e exposto)

  sinapse export <nome>      Escreve CLAUDE.md e AGENTS.md na raiz do projeto
    --path <dir>             Escolhe outro destino (lembrado nas proximas vezes)
    --force                  Reescreve mesmo com edicao manual na secao do Sinapse
  sinapse export --all       Exporta todos os projetos habilitados

  sinapse relations scan     Detecta candidatas de relacao entre projetos (heuristica local)
  sinapse relations review   Revisa candidatas pendentes (aceitar/rejeitar com motivo)
  sinapse relations list     Lista todas as relacoes e seus status

  sinapse daemon start       Inicia o daemon em background
  sinapse daemon stop        Encerra o daemon
  sinapse daemon status      Mostra estado, fila e projetos observados
  sinapse daemon scan        Pede um scan imediato ao daemon
  sinapse daemon pause       Suspende o processamento da fila
  sinapse daemon resume      Retoma o processamento
  sinapse daemon logs [n]    Mostra as ultimas n linhas do log (padrao 50)
  sinapse daemon install     Instala servico do SO (systemd --user / launchd) para iniciar na sessao
  sinapse daemon run         Roda o daemon em primeiro plano (uso interno)

  sinapse help               Mostra esta mensagem`);
}

function requireTTY(what: string): boolean {
  if (process.stdin.isTTY) return true;
  console.error(`${what} precisa rodar em um terminal (TTY).`);
  process.exitCode = 1;
  return false;
}

async function handleProjects(sub: string | undefined, rest: string[]): Promise<void> {
  switch (sub) {
    case "list":
      return projectsList();
    case "add":
      return projectsAdd(rest[0]);
    case "remove":
      return projectsRemove(rest[0]);
    case "consent":
      return projectsConsent(rest[0]);
    case "revoke":
      return projectsRevoke(rest[0]);
    case "rules":
      return handleProjectsRules(rest[0], rest[1], rest[2]);
    case "mcp":
      return handleProjectsMcp(rest[0], rest[1]);
    default:
      console.error(`Subcomando desconhecido: sinapse projects ${sub ?? ""}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

async function handleProjectsMcp(
  action: string | undefined,
  nameOrPath: string | undefined,
): Promise<void> {
  switch (action) {
    case "allow":
      return projectsMcpAllow(nameOrPath);
    case "deny":
      return projectsMcpDeny(nameOrPath);
    default:
      console.error(`Subcomando desconhecido: sinapse projects mcp ${action ?? ""}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

async function handleMcp(sub: string | undefined, rest: string[]): Promise<void> {
  switch (sub) {
    // No subcommand: the client spawns `sinapse mcp` and speaks the protocol.
    case undefined:
      return (await import("../mcp/server.js")).runMcpServer();
    case "setup":
      return mcpSetup(rest);
    case "status":
      return mcpStatus();
    case "revoke":
      return mcpRevoke();
    default:
      console.error(`Subcomando desconhecido: sinapse mcp ${sub ?? ""}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

async function handleProjectsRules(
  action: string | undefined,
  nameOrPath: string | undefined,
  arg: string | undefined,
): Promise<void> {
  switch (action) {
    case "list":
      return projectsRulesList(nameOrPath);
    case "add":
      return projectsRulesAdd(nameOrPath, arg);
    case "remove":
      return projectsRulesRemove(nameOrPath, arg);
    default:
      console.error(`Subcomando desconhecido: sinapse projects rules ${action ?? ""}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

async function handleRelations(sub: string | undefined, _rest: string[]): Promise<void> {
  switch (sub) {
    case "scan":
      return relationsScan();
    case "list":
      return relationsList();
    case "review": {
      const config = await loadConfig();
      if (!config) {
        console.error("Nenhuma configuracao encontrada. Rode `sinapse` primeiro.");
        process.exitCode = 1;
        return;
      }
      const adapter = resolveEngineAdapter(config.aiEngine);
      if (!adapter) {
        console.error(`Motor de IA '${config.aiEngine.adapterId}' nao encontrado no registro de adapters.`);
        process.exitCode = 1;
        return;
      }
      if (requireTTY("A revisao de relacoes")) {
        render(
          <RelationsReviewApp
            config={config}
            reconcileStrategy={config.reconcileStrategy}
            adapter={adapter}
          />,
        );
      }
      return;
    }
    default:
      console.error(`Subcomando desconhecido: sinapse relations ${sub ?? ""}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

async function handleDaemon(sub: string | undefined, rest: string[]): Promise<void> {
  switch (sub) {
    case "start":
      return daemonStart();
    case "stop":
      return daemonStop();
    case "status":
      return daemonStatus();
    case "scan":
      return daemonScan(rest[0]);
    case "pause":
      return daemonPause();
    case "resume":
      return daemonResume();
    case "logs":
      return daemonLogs(Number(rest[0]) || 50);
    case "install":
      return daemonInstall();
    case "run":
      return runDaemon();
    default:
      console.error(`Subcomando desconhecido: sinapse daemon ${sub ?? ""}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  switch (command) {
    case undefined:
      if (requireTTY("O onboarding interativo")) render(<Bootstrap />);
      return;

    case "scan": {
      // Unknown args used to be ignored while a real, billed analysis ran anyway.
      const force = rest.includes("--force");
      const unknown = rest.filter((a) => a !== "--force");
      if (unknown.length > 0) {
        console.error(`Argumento desconhecido para \`sinapse scan\`: ${unknown.join(" ")}`);
        console.error("Uso: sinapse scan [--force]");
        process.exitCode = 1;
        return;
      }
      return runScan({ force });
    }

    case "daemon":
      return handleDaemon(rest[0], rest.slice(1));

    case "projects":
      return handleProjects(rest[0], rest.slice(1));

    case "relations":
      return handleRelations(rest[0], rest.slice(1));

    case "export":
      return runExport(rest);

    case "mcp":
      return handleMcp(rest[0], rest.slice(1));

    case "review": {
      const config = await loadConfig();
      if (!config) {
        console.error("Nenhuma configuracao encontrada. Rode `sinapse` primeiro.");
        process.exitCode = 1;
        return;
      }
      if (requireTTY("A revisao interativa")) render(<ReviewApp config={config} />);
      return;
    }

    case "dashboard":
      if (requireTTY("O dashboard")) render(<DashboardApp />);
      return;

    case "help":
    case "--help":
    case "-h":
      printHelp();
      return;

    default:
      console.error(`Comando desconhecido: ${command}\n`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});

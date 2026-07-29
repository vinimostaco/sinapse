#!/usr/bin/env node
import React from "react";
import { render } from "ink";
import { App } from "./App.js";
import { runScan } from "./commands/scan.js";

function printHelp(): void {
  console.log("Uso:");
  console.log("  sinapse         Inicia o onboarding interativo");
  console.log("  sinapse scan    Escaneia os projetos habilitados e atualiza o vault");
  console.log("  sinapse help    Mostra esta mensagem");
}

async function main(): Promise<void> {
  const command = process.argv[2];

  if (command === "scan") {
    await runScan();
    return;
  }

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command) {
    console.error(`Comando desconhecido: ${command}\n`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  if (!process.stdin.isTTY) {
    console.error(
      "O onboarding interativo do Sinapse precisa rodar em um terminal (TTY).\n" +
        "Rode `sinapse scan` depois de configurar ~/.sinapse/config.json manualmente.",
    );
    process.exitCode = 1;
    return;
  }

  render(<App />);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

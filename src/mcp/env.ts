import os from "node:os";
import path from "node:path";
import { SINAPSE_HOME } from "../core/paths.js";
import { selfInvocation } from "../daemon/supervisor.js";
import type { SinapseConfig } from "../core/types.js";

export interface EnvRequirement {
  name: string;
  why: string;
  /** Whether the variable is set in the environment this process is running in. */
  present: boolean;
}

const DEFAULT_HOME = path.join(os.homedir(), ".sinapse");

/**
 * Environment the MCP server needs that a client will not supply on its own.
 *
 * The client spawns `sinapse mcp` as a bare child process — it does not source a
 * shell profile, so nothing exported in `.zshrc` reaches the server. This is the
 * same trap `systemd --user` set for the daemon (a PATH without `~/.local/bin`
 * made every analysis fail with ENOENT, see daemon/supervisor.ts), and it bites
 * harder here because the failure is at boot: the Notion backend reads its token
 * in the constructor, so a missing variable is a server that dies during the
 * handshake with no useful output.
 */
export function requiredEnv(
  config: SinapseConfig,
  env: NodeJS.ProcessEnv = process.env,
): EnvRequirement[] {
  const required: EnvRequirement[] = [];

  // Only when it differs from the default: forwarding the default would bake a
  // path into the client config that stops being right if the home moves.
  if (SINAPSE_HOME !== DEFAULT_HOME) {
    required.push({
      name: "SINAPSE_HOME",
      why: `seu estado nao esta no caminho padrao (${SINAPSE_HOME})`,
      present: typeof env.SINAPSE_HOME === "string" && env.SINAPSE_HOME !== "",
    });
  }

  if ((config.vault.backend ?? "obsidian") === "notion") {
    required.push({
      name: "NOTION_TOKEN",
      why: "seu vault e o Notion, e o servidor le as notas pela API",
      present:
        (typeof env.NOTION_TOKEN === "string" && env.NOTION_TOKEN.trim() !== "") ||
        (typeof env.NOTION_API_KEY === "string" && env.NOTION_API_KEY.trim() !== ""),
    });
  }

  return required;
}

/**
 * The line to paste into the client, with the env vars that have to travel with
 * it. Values are placeholders — printing a real token to a terminal puts it in
 * scrollback and shell history.
 */
export function registrationCommand(required: EnvRequirement[]): string {
  const { command, args } = selfInvocation(["mcp"]);
  const envFlags = required.map((r) => `--env ${r.name}=<${r.name.toLowerCase()}> `).join("");
  return `claude mcp add sinapse ${envFlags}-- ${[command, ...args].join(" ")}`;
}

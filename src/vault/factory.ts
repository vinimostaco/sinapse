import type { SinapseConfig } from "../core/types.js";
import { ObsidianVaultBackend } from "./obsidian.js";
import { NotionVaultBackend } from "./notion/backend.js";
import type { VaultBackend } from "./types.js";

/**
 * Builds the configured vault backend. Every caller goes through here so
 * adding a backend never means hunting down `new ObsidianVaultBackend(...)`
 * call sites again.
 */
export function createVaultBackend(config: SinapseConfig): VaultBackend {
  // Absent means Obsidian: configs written before this field existed describe
  // a working Obsidian vault and must keep loading unchanged.
  if ((config.vault.backend ?? "obsidian") === "notion") {
    const notion = config.vault.notion;
    if (!notion?.parentPageId) {
      throw new Error(
        "Backend do Notion configurado sem pagina-raiz. Rode `sinapse` para reconfigurar o vault.",
      );
    }
    return new NotionVaultBackend({
      parentPageId: notion.parentPageId,
      databaseId: notion.databaseId,
    });
  }

  return new ObsidianVaultBackend(config.vault.path);
}

/** Human-readable description of where notes go, for status output. */
export function describeVault(config: SinapseConfig): string {
  return (config.vault.backend ?? "obsidian") === "notion"
    ? `Notion (pagina ${config.vault.notion?.parentPageId ?? "?"})`
    : config.vault.path;
}

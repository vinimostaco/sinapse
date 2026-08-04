import { createVaultBackend } from "../vault/factory.js";
import type { SinapseConfig } from "../core/types.js";
import type { VaultBackend } from "../vault/types.js";

let cached: Promise<VaultBackend> | null = null;

/**
 * The vault, built on first use rather than at startup.
 *
 * Eager construction would take the whole server down for a Notion user whose
 * client did not forward `NOTION_TOKEN`: the backend reads the token in its
 * constructor and throws, so the process would die during the handshake. Built
 * lazily, that failure lands on the one tool that needed a note, as an error the
 * caller can read — while `list_projects`, `get_project_rules` and
 * `get_project_relations`, which only touch local state, keep working.
 *
 * Memoized because `init()` on Notion is a network round trip (it finds or
 * creates the database), and every note read would otherwise pay for it.
 */
export function getVault(config: SinapseConfig): Promise<VaultBackend> {
  cached ??= (async () => {
    const backend = createVaultBackend(config);
    await backend.init();
    return backend;
  })().catch((err) => {
    // Do not memoize a failure: the user can export the token and retry without
    // restarting the client, which is the difference between a fixable mistake
    // and one that looks like a broken server.
    cached = null;
    throw new Error(`Vault indisponivel: ${err instanceof Error ? err.message : String(err)}`);
  });
  return cached;
}

/** Test seam — the memo is process-wide and would leak between cases. */
export function resetVaultCache(): void {
  cached = null;
}

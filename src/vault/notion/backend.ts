import { sha256 } from "../../core/hash.js";
import { asNoteStatus } from "../types.js";
import { DEFAULT_SEARCH_LIMIT, firstHit } from "../search.js";
import type {
  ConflictNote,
  GeneratedNoteInput,
  NoteSearchHit,
  NoteSearchResult,
  NoteStatus,
  ReconcileOutcome,
  StoredNote,
  VaultBackend,
} from "../types.js";
import {
  MAX_CHILDREN_PER_REQUEST,
  blocksToMarkdown,
  canonicalize,
  markdownToBlocks,
  richTextToPlain,
  type NotionBlock,
} from "./blocks.js";
import { NotionClient, NotionApiError, notionTokenFromEnv } from "./client.js";

const DATABASE_TITLE = "Sinapse";
/**
 * Notes whose body the search will fetch before giving up. At ~3 requests per
 * second this is already ~15s in the worst case — past what a client waits.
 */
const NOTION_SEARCH_MAX_NOTES = 40;
/** Toggle titles double as the region delimiters — Notion has no HTML comments. */
export const GENERATED_TITLE = "Gerado pelo Sinapse";
export const PROPOSED_TITLE = "Atualizacao proposta pelo Sinapse (revisar)";

const PROP = {
  title: "Nome",
  path: "Caminho",
  status: "Status",
  sourceHash: "Hash da fonte",
  noteHash: "Hash da nota",
  generatedAt: "Gerado em",
  generatedBy: "Gerado por",
  sourcePaths: "Arquivos",
} as const;

export interface NotionVaultOptions {
  parentPageId: string;
  databaseId?: string;
  client?: NotionClient;
}

function text(content: string) {
  return [{ type: "text", text: { content: content.slice(0, 2000) } }];
}

function toggle(title: string, children: NotionBlock[]): NotionBlock {
  return {
    object: "block",
    type: "toggle",
    toggle: { rich_text: text(title), children },
  };
}

/**
 * Stores notes as rows of a Notion database, one page per note.
 *
 * Two things differ from the Obsidian backend, both forced by Notion's data model:
 *
 * 1. Frontmatter becomes database properties. A Notion page outside a database
 *    has no place to hang metadata, and the reconciliation state has to live
 *    with the note — the local cache is explicitly disposable (principle 1).
 *
 * 2. Edit detection does not hash markdown. Rendering blocks back to markdown is
 *    not the inverse of parsing markdown into blocks, so a markdown hash would
 *    differ on every scan and pin every note in permanent false conflict — the
 *    note would never update again. Instead both sides of the comparison come
 *    from Notion's own block representation (see canonicalize), and that is
 *    cross-checked against `last_edited_by`, which Obsidian has no equivalent of.
 */
export class NotionVaultBackend implements VaultBackend {
  private readonly client: NotionClient;
  private databaseId: string | null;

  constructor(private readonly options: NotionVaultOptions) {
    this.client = options.client ?? new NotionClient({ token: notionTokenFromEnv() });
    this.databaseId = options.databaseId ?? null;
  }

  async init(): Promise<void> {
    if (this.databaseId) {
      try {
        await this.client.retrieveDatabase(this.databaseId);
        return;
      } catch (err) {
        // A database that was deleted, or that this integration lost access to,
        // must not wedge every future scan — fall through and look again.
        if (!(err instanceof NotionApiError) || (err.status !== 404 && err.status !== 403)) throw err;
        this.databaseId = null;
      }
    }

    const found = (await this.client.search(DATABASE_TITLE, { value: "database", property: "object" }))
      .filter((d: any) => d?.parent?.page_id?.replace(/-/g, "") === this.options.parentPageId.replace(/-/g, ""))
      .find((d: any) => richTextToPlain(d.title) === DATABASE_TITLE);

    this.databaseId = found ? found.id : (await this.createDatabase()).id;
  }

  private async createDatabase(): Promise<any> {
    return this.client.createDatabase({
      parent: { type: "page_id", page_id: this.options.parentPageId },
      title: text(DATABASE_TITLE),
      description: text(
        "Notas geradas pelo Sinapse a partir do seu codigo. Edite a vontade fora do bloco 'Gerado pelo Sinapse' — essa parte nunca e sobrescrita.",
      ),
      properties: {
        [PROP.title]: { title: {} },
        [PROP.path]: { rich_text: {} },
        [PROP.status]: {
          select: {
            options: [
              { name: "current", color: "green" },
              { name: "stale", color: "yellow" },
              { name: "conflict", color: "red" },
              { name: "user-override", color: "blue" },
            ],
          },
        },
        [PROP.sourceHash]: { rich_text: {} },
        [PROP.noteHash]: { rich_text: {} },
        [PROP.generatedAt]: { date: {} },
        [PROP.generatedBy]: { rich_text: {} },
        [PROP.sourcePaths]: { rich_text: {} },
      },
    });
  }

  private requireDatabase(): string {
    if (!this.databaseId) throw new Error("Backend do Notion usado antes de init().");
    return this.databaseId;
  }

  /** The row for a note, or null. `Caminho` is the stable key, not the title. */
  private async findPage(relPath: string): Promise<any | null> {
    const rows = await this.client.queryDatabase(this.requireDatabase(), {
      filter: { property: PROP.path, rich_text: { equals: relPath } },
    });
    return rows[0] ?? null;
  }

  private async findToggle(pageId: string, title: string): Promise<any | null> {
    const children = await this.client.listChildren(pageId);
    return (
      children.find((b: any) => b.type === "toggle" && richTextToPlain(b.toggle?.rich_text) === title) ??
      null
    );
  }

  async readNoteRaw(relPath: string): Promise<string | null> {
    const page = await this.findPage(relPath);
    if (!page) return null;
    return blocksToMarkdown(await this.client.listChildren(page.id));
  }

  async readNote(relPath: string): Promise<StoredNote | null> {
    const page = await this.findPage(relPath);
    if (!page) return null;

    const children = await this.client.listChildren(page.id);
    const isToggle = (b: any, title: string) =>
      b.type === "toggle" && richTextToPlain(b.toggle?.rich_text) === title;

    const generated = children.find((b: any) => isToggle(b, GENERATED_TITLE));
    // Everything outside the two Sinapse toggles is the user's. Notion has no
    // delimited user region to read — the page itself is the region, minus what
    // Sinapse owns.
    const userBlocks = children.filter(
      (b: any) => !isToggle(b, GENERATED_TITLE) && !isToggle(b, PROPOSED_TITLE),
    );
    const userNotes = blocksToMarkdown(userBlocks).trim();

    return {
      relPath,
      title: plainProp(page, PROP.title) ?? relPath,
      generated: generated
        ? blocksToMarkdown(await this.client.listChildren(generated.id)).trim()
        : "",
      userNotes: userNotes === "" ? null : userNotes,
      status: asNoteStatus(plainProp(page, PROP.status)),
      generatedAt: page.properties?.[PROP.generatedAt]?.date?.start ?? null,
      generatedBy: plainProp(page, PROP.generatedBy),
    };
  }

  /**
   * Sweeps the database rows, reading each page's blocks to match on body text.
   *
   * Capped by default, unlike the Obsidian sweep: listing rows is one paginated
   * query, but the body of each note is another paced request (~3/s), so a vault
   * with 200 notes would take over a minute and the client would give up first.
   * Cutting the sweep is the right call; hiding that it was cut is not, which is
   * why `truncated` is part of the result.
   */
  async searchNotes(
    query: string,
    opts: { limit?: number; maxNotes?: number } = {},
  ): Promise<NoteSearchResult> {
    const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
    const maxNotes = opts.maxNotes ?? NOTION_SEARCH_MAX_NOTES;

    const rows = await this.client.queryDatabase(this.requireDatabase(), {});
    const hits: NoteSearchHit[] = [];
    let scanned = 0;
    let truncated = rows.length > maxNotes;

    for (const row of rows.slice(0, maxNotes)) {
      scanned++;
      const relPath = plainProp(row, PROP.path);
      if (!relPath) continue;

      const note = await this.readNote(relPath);
      if (!note) continue;

      const hit = firstHit(note, query);
      if (!hit) continue;

      hits.push(hit);
      if (hits.length >= limit) {
        truncated = true;
        break;
      }
    }

    return { hits, scanned, truncated };
  }

  async writeNote(
    input: GeneratedNoteInput,
    opts: { reconcileStrategy: "propose" | "auto" },
  ): Promise<ReconcileOutcome> {
    const newBlocks = markdownToBlocks(input.generatedBody);
    const page = await this.findPage(input.relPath);

    if (!page) {
      await this.createNote(input, newBlocks);
      return { relPath: input.relPath, status: "current", wrote: true };
    }

    const generated = await this.findToggle(page.id, GENERATED_TITLE);
    if (!generated) {
      // The user removed our block entirely. Recreating it silently would fight
      // them every scan; treat the page as theirs and propose instead.
      return this.propose(input, page, newBlocks, "conflict");
    }

    const currentChildren = await this.client.listChildren(generated.id);
    const currentCanonical = canonicalize(currentChildren);
    const newCanonical = canonicalize(newBlocks);
    const storedHash = plainProp(page, PROP.noteHash);
    const status = plainProp(page, PROP.status);

    const self = await this.client.self();
    const editedByHuman = currentChildren.some(
      (b: any) => b.last_edited_by?.id && b.last_edited_by.id !== self.id,
    );
    // A missing stored hash means we cannot prove the block is still ours —
    // same fail-closed rule the Obsidian backend applies to a missing note_hash.
    const contentDrifted = storedHash === null || storedHash !== sha256(currentCanonical);
    const noteIsUserOwned = status === "user-override" || status === "conflict";
    const mustPropose = editedByHuman || contentDrifted || noteIsUserOwned;

    if (opts.reconcileStrategy === "auto" || !mustPropose) {
      if (currentCanonical === newCanonical) {
        // Unchanged — skip the write so a rescan costs one query, not a rewrite.
        return { relPath: input.relPath, status: "current", wrote: false };
      }
      await this.replaceChildren(generated.id, newBlocks);
      await this.removeToggle(page.id, PROPOSED_TITLE);
      await this.updateProperties(page.id, input, "current", sha256(newCanonical));
      return { relPath: input.relPath, status: "current", wrote: true };
    }

    if (currentCanonical === newCanonical) {
      // Their edit happens to match what we would write — nothing to propose.
      if (status === "user-override") {
        return { relPath: input.relPath, status: "user-override", wrote: false };
      }
      await this.removeToggle(page.id, PROPOSED_TITLE);
      await this.updateProperties(page.id, input, "user-override", sha256(currentCanonical));
      return { relPath: input.relPath, status: "user-override", wrote: true };
    }

    return this.propose(input, page, newBlocks, "conflict", sha256(currentCanonical));
  }

  private async createNote(input: GeneratedNoteInput, blocks: NotionBlock[]): Promise<void> {
    const [first, ...rest] = chunk(blocks, MAX_CHILDREN_PER_REQUEST);
    const created = await this.client.createPage({
      parent: { type: "database_id", database_id: this.requireDatabase() },
      properties: this.buildProperties(input, "current", sha256(canonicalize(blocks))),
      children: [toggle(GENERATED_TITLE, first ?? [])],
    });

    if (rest.length > 0) {
      const generated = await this.findToggle(created.id, GENERATED_TITLE);
      if (generated) {
        for (const batch of rest) await this.client.appendChildren(generated.id, batch);
      }
    }
  }

  private async propose(
    input: GeneratedNoteInput,
    page: any,
    blocks: NotionBlock[],
    status: NoteStatus,
    noteHash?: string,
  ): Promise<ReconcileOutcome> {
    if (input.generatedBody.trim() === "") {
      // An empty proposal strands the note in a conflict nobody can act on.
      return { relPath: input.relPath, status, wrote: false };
    }

    const existing = await this.findToggle(page.id, PROPOSED_TITLE);
    if (existing) {
      // Compare content only: the callout is Sinapse's own explanation, and
      // counting it made every proposal look different from the one already
      // pending — so each scan rewrote the block and reset the user's review.
      const pending = (await this.client.listChildren(existing.id)).filter(
        (b: any) => b.type !== "callout",
      );
      if (canonicalize(pending) === canonicalize(blocks)) {
        // Same proposal already awaiting review; leave the page alone.
        return { relPath: input.relPath, status, wrote: false };
      }
      await this.client.deleteBlock(existing.id);
    }

    const [first, ...rest] = chunk(blocks, MAX_CHILDREN_PER_REQUEST - 1);
    await this.client.appendChildren(page.id, [
      toggle(PROPOSED_TITLE, [
        {
          object: "block",
          type: "callout",
          callout: {
            icon: { type: "emoji", emoji: "⚠️" },
            color: "yellow_background",
            rich_text: text(
              "O codigo mudou, mas o bloco gerado foi editado a mao — o Sinapse nao sobrescreveu. " +
                "Rode `sinapse review` para aceitar ou descartar esta proposta.",
            ),
          },
        },
        ...(first ?? []),
      ]),
    ]);

    if (rest.length > 0) {
      const proposed = await this.findToggle(page.id, PROPOSED_TITLE);
      if (proposed) {
        for (const batch of rest) await this.client.appendChildren(proposed.id, batch);
      }
    }

    await this.updateProperties(page.id, input, status, noteHash);
    return { relPath: input.relPath, status, wrote: true };
  }

  /**
   * Notion has no bulk child replace. Deleting the toggle itself would be one
   * call instead of N, but appends always land at the end of the page, so the
   * generated block would drift below whatever the user wrote. Keeping the
   * toggle and replacing its children preserves position; the cost only lands
   * on scans where the content actually changed.
   */
  private async replaceChildren(blockId: string, blocks: NotionBlock[]): Promise<void> {
    for (const existing of await this.client.listChildren(blockId)) {
      await this.client.deleteBlock(existing.id);
    }
    for (const batch of chunk(blocks, MAX_CHILDREN_PER_REQUEST)) {
      await this.client.appendChildren(blockId, batch);
    }
  }

  private async removeToggle(pageId: string, title: string): Promise<void> {
    const found = await this.findToggle(pageId, title);
    if (found) await this.client.deleteBlock(found.id);
  }

  private buildProperties(
    input: GeneratedNoteInput,
    status: NoteStatus,
    noteHash?: string,
  ): Record<string, unknown> {
    return {
      [PROP.title]: { title: text(input.title) },
      [PROP.path]: { rich_text: text(input.relPath) },
      [PROP.status]: { select: { name: status } },
      [PROP.sourceHash]: { rich_text: text(input.sourceHash) },
      ...(noteHash ? { [PROP.noteHash]: { rich_text: text(noteHash) } } : {}),
      [PROP.generatedAt]: { date: { start: input.generatedAt } },
      [PROP.generatedBy]: { rich_text: text(input.generatedBy) },
      [PROP.sourcePaths]: { rich_text: text(input.sourcePaths.join("\n")) },
    };
  }

  private async updateProperties(
    pageId: string,
    input: GeneratedNoteInput,
    status: NoteStatus,
    noteHash?: string,
  ): Promise<void> {
    await this.client.updatePage(pageId, {
      properties: this.buildProperties(input, status, noteHash),
    });
  }

  async listConflicts(): Promise<ConflictNote[]> {
    const rows = await this.client.queryDatabase(this.requireDatabase(), {
      filter: { property: PROP.status, select: { equals: "conflict" } },
    });

    const conflicts: ConflictNote[] = [];
    for (const row of rows) {
      const [generated, proposed] = await Promise.all([
        this.findToggle(row.id, GENERATED_TITLE),
        this.findToggle(row.id, PROPOSED_TITLE),
      ]);
      // A row flagged conflict with no pending proposal has nothing to decide —
      // listing it would show the user an empty screen they cannot clear.
      if (!proposed) continue;

      const [currentBlocks, proposedBlocks] = await Promise.all([
        generated ? this.client.listChildren(generated.id) : Promise.resolve([]),
        this.client.listChildren(proposed.id),
      ]);

      conflicts.push({
        relPath: plainProp(row, PROP.path) ?? row.id,
        title: plainProp(row, PROP.title) ?? "(sem titulo)",
        generatedAt: row.properties?.[PROP.generatedAt]?.date?.start ?? null,
        currentGenerated: blocksToMarkdown(currentBlocks),
        // Drop the conflict callout: it is Sinapse's own explanation, not part
        // of the proposed content the user is deciding on.
        proposed: blocksToMarkdown(proposedBlocks.filter((b: any) => b.type !== "callout")),
      });
    }
    return conflicts;
  }

  async acceptProposed(relPath: string): Promise<void> {
    const page = await this.requirePage(relPath);
    const proposed = await this.findToggle(page.id, PROPOSED_TITLE);
    if (!proposed) return;

    const blocks = (await this.client.listChildren(proposed.id)).filter(
      (b: any) => b.type !== "callout",
    );
    const generated = await this.findToggle(page.id, GENERATED_TITLE);
    // Re-append rather than move: Notion has no block-move API, so the accepted
    // content is rewritten into the generated toggle as blocks Sinapse owns —
    // which also makes last_edited_by point back at the integration.
    const asInput = blocks.map(stripBlockMetadata);

    if (generated) await this.replaceChildren(generated.id, asInput);
    else await this.client.appendChildren(page.id, [toggle(GENERATED_TITLE, asInput.slice(0, MAX_CHILDREN_PER_REQUEST))]);

    await this.client.deleteBlock(proposed.id);
    await this.client.updatePage(page.id, {
      properties: {
        [PROP.status]: { select: { name: "current" } },
        [PROP.noteHash]: { rich_text: text(sha256(canonicalize(asInput))) },
      },
    });
  }

  async rejectProposed(relPath: string): Promise<void> {
    const page = await this.requirePage(relPath);
    await this.removeToggle(page.id, PROPOSED_TITLE);

    const generated = await this.findToggle(page.id, GENERATED_TITLE);
    const kept = generated ? await this.client.listChildren(generated.id) : [];
    // user-override records that what is on the page is theirs, so the next scan
    // proposes again instead of overwriting.
    await this.client.updatePage(page.id, {
      properties: {
        [PROP.status]: { select: { name: "user-override" } },
        [PROP.noteHash]: { rich_text: text(sha256(canonicalize(kept))) },
      },
    });
  }

  private async requirePage(relPath: string): Promise<any> {
    const page = await this.findPage(relPath);
    if (!page) throw new Error(`Nota nao encontrada no Notion: ${relPath}`);
    return page;
  }
}

/**
 * Turns a block read back from Notion into one that can be written again:
 * ids, timestamps and authorship are server-owned and rejected on create.
 */
function stripBlockMetadata(raw: any): NotionBlock {
  const type = raw?.type ?? "paragraph";
  const payload = raw?.[type] ?? {};
  const { children, ...rest } = payload as Record<string, unknown>;
  return { object: "block", type, [type]: rest };
}

function plainProp(page: any, name: string): string | null {
  const prop = page?.properties?.[name];
  if (!prop) return null;
  if (prop.type === "select") return prop.select?.name ?? null;
  const value = richTextToPlain(prop.rich_text ?? prop.title);
  return value === "" ? null : value;
}

function chunk<T>(items: T[], size: number): T[][] {
  if (items.length === 0) return [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

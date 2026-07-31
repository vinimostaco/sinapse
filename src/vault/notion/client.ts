/**
 * Minimal Notion API client.
 *
 * Written against fetch rather than @notionhq/client for the same reason the
 * direct-API-key engine adapter is: this binary is self-contained and ships
 * with a handful of dependencies, and what Sinapse needs from Notion is a dozen
 * REST calls with no streaming and no state.
 */

/** Pinned deliberately: Notion's newer versions reshape databases into data sources. */
const DEFAULT_NOTION_VERSION = "2022-06-28";

/**
 * Notion's published limit is an average of three requests per second, and it
 * answers a burst with 429. A full scan writes one page per module, so a big
 * project would trip that immediately without pacing.
 */
const MIN_REQUEST_INTERVAL_MS = 340;
const MAX_RETRIES = 3;

export class NotionApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "NotionApiError";
  }
}

export interface NotionUser {
  id: string;
  name?: string;
  type?: string;
}

/**
 * Reads the integration token at call time and never writes it anywhere —
 * constitution principle 3: Sinapse stores no secrets of its own.
 */
export function notionTokenFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const token = env.NOTION_TOKEN?.trim() || env.NOTION_API_KEY?.trim();
  if (!token) {
    throw new Error(
      "Nenhum token do Notion encontrado. Crie uma integracao interna em " +
        "https://www.notion.so/my-integrations, compartilhe a pagina-raiz com ela, " +
        "e exporte NOTION_TOKEN.",
    );
  }
  return token;
}

export interface NotionClientOptions {
  token: string;
  baseUrl?: string;
  version?: string;
  /** Overridable so tests aren't paced at Notion's real rate limit. */
  minIntervalMs?: number;
}

export class NotionClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly version: string;
  private readonly minIntervalMs: number;
  /** Serializes every request through one chain so the pacing below actually holds. */
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  private cachedSelf: NotionUser | null = null;

  constructor(options: NotionClientOptions) {
    this.token = options.token;
    this.baseUrl = options.baseUrl ?? process.env.NOTION_BASE_URL?.trim() ?? "https://api.notion.com";
    this.version = options.version ?? process.env.NOTION_VERSION?.trim() ?? DEFAULT_NOTION_VERSION;
    this.minIntervalMs = options.minIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
  }

  private async pace(): Promise<void> {
    const wait = this.lastRequestAt + this.minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastRequestAt = Date.now();
  }

  private async send(method: string, path: string, body?: unknown): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      await this.pace();

      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          "notion-version": this.version,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (res.ok) return res.json();

      const payload = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
      const code = payload.code ?? String(res.status);

      // 429 and 5xx are the transient ones. Notion sends Retry-After on 429; a
      // scan that gives up here would leave the vault half-written.
      const transient = res.status === 429 || res.status >= 500;
      if (transient && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : this.minIntervalMs * 2 ** (attempt + 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      throw new NotionApiError(
        res.status,
        code,
        payload.message ?? `Notion respondeu ${res.status} em ${method} ${path}`,
      );
    }
  }

  /** All traffic funnels through here so pacing is global, not per-call-site. */
  private request(method: string, path: string, body?: unknown): Promise<any> {
    const result = this.queue.then(() => this.send(method, path, body));
    // Keep the chain alive after a rejection, or one failed call wedges every
    // later request behind a permanently rejected promise.
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** The integration's own user id — how "written by Sinapse" is recognized later. */
  async self(): Promise<NotionUser> {
    if (!this.cachedSelf) this.cachedSelf = (await this.request("GET", "/v1/users/me")) as NotionUser;
    return this.cachedSelf;
  }

  async search(query: string, filter?: { value: "page" | "database"; property: "object" }): Promise<any[]> {
    const body: Record<string, unknown> = { query, page_size: 100 };
    if (filter) body.filter = filter;
    const res = await this.request("POST", "/v1/search", body);
    return res.results ?? [];
  }

  async createDatabase(body: unknown): Promise<any> {
    return this.request("POST", "/v1/databases", body);
  }

  async retrieveDatabase(databaseId: string): Promise<any> {
    return this.request("GET", `/v1/databases/${databaseId}`);
  }

  async queryDatabase(databaseId: string, body: unknown): Promise<any[]> {
    return this.paginate((cursor) =>
      this.request("POST", `/v1/databases/${databaseId}/query`, {
        ...(body as object),
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      }),
    );
  }

  async createPage(body: unknown): Promise<any> {
    return this.request("POST", "/v1/pages", body);
  }

  async updatePage(pageId: string, body: unknown): Promise<any> {
    return this.request("PATCH", `/v1/pages/${pageId}`, body);
  }

  async listChildren(blockId: string): Promise<any[]> {
    return this.paginate((cursor) =>
      this.request(
        "GET",
        `/v1/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`,
      ),
    );
  }

  async appendChildren(blockId: string, children: unknown[]): Promise<any> {
    return this.request("PATCH", `/v1/blocks/${blockId}/children`, { children });
  }

  async deleteBlock(blockId: string): Promise<any> {
    return this.request("DELETE", `/v1/blocks/${blockId}`);
  }

  /**
   * Notion caps every list at 100 items. A project with many modules exceeds
   * that on the database query, and a long note exceeds it on block children —
   * reading only the first page would silently truncate a note.
   */
  private async paginate(fetchPage: (cursor?: string) => Promise<any>): Promise<any[]> {
    const all: any[] = [];
    let cursor: string | undefined;
    do {
      const page = await fetchPage(cursor);
      all.push(...(page.results ?? []));
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (cursor);
    return all;
  }
}

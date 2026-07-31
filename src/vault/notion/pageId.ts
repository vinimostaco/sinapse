/**
 * Extracts a Notion page id from whatever the user pastes.
 *
 * Nobody copies a bare id: the "Copy link" button yields
 * `https://www.notion.so/Some-Title-<32 hex>?pvs=4`, and the title itself can
 * contain hex-looking words. Taking the LAST 32-hex run avoids matching a slug,
 * and the API accepts the id dashed or not — it is normalized to the dashed
 * form so config files are readable.
 */
export function notionPageIdFrom(input: string): string {
  const cleaned = input.trim().split(/[?#]/)[0];
  const matches = cleaned.match(/[0-9a-f]{32}/gi);

  if (!matches || matches.length === 0) {
    const dashed = cleaned.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    if (dashed) return dashed[0].toLowerCase();
    throw new Error(
      `Nao encontrei um ID de pagina em "${input.trim()}". Use "Copiar link" na pagina do Notion e cole a URL inteira.`,
    );
  }

  const raw = matches[matches.length - 1].toLowerCase();
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`;
}

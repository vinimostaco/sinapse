import type { NoteSearchHit, StoredNote } from "./types.js";

/** Default page of hits — enough to be useful, small enough to read. */
export const DEFAULT_SEARCH_LIMIT = 20;

/**
 * First match in a note, or null.
 *
 * The user's own section is searched before the generated one and reported as
 * such: when a human wrote about something, that is the more authoritative
 * mention, and the caller should be able to see which half it came from.
 */
export function firstHit(note: StoredNote, query: string): NoteSearchHit | null {
  const base = {
    relPath: note.relPath,
    title: note.title,
    status: note.status,
    generatedAt: note.generatedAt,
  };

  const userExcerpt = note.userNotes === null ? null : matchExcerpt(note.userNotes, query);
  if (userExcerpt) return { ...base, excerpt: userExcerpt, origem: "anotacao-do-usuario" };

  const generatedExcerpt = matchExcerpt(note.generated, query);
  if (generatedExcerpt) return { ...base, excerpt: generatedExcerpt, origem: "gerado" };

  // A title-only match still matters — the note is about the thing even when
  // the word never appears in the body.
  return matchExcerpt(note.title, query)
    ? { ...base, excerpt: note.title, origem: "gerado" }
    : null;
}

const EXCERPT_RADIUS = 90;

/**
 * A snippet around the first match, or null when the text does not match.
 *
 * Case- and accent-insensitive: the notes are written in Portuguese by a model,
 * and a user searching "migracao" should find "migração". Matching literally
 * would make the feature look broken for exactly the words that carry meaning
 * in this vault.
 */
export function matchExcerpt(text: string, query: string): string | null {
  const haystack = fold(text);
  const needle = fold(query);
  if (needle === "") return null;

  const at = haystack.indexOf(needle);
  if (at === -1) return null;

  // Sliced on the folded string, which is index-aligned with the original
  // because folding maps each character to exactly one character.
  const from = Math.max(0, at - EXCERPT_RADIUS);
  const to = Math.min(text.length, at + needle.length + EXCERPT_RADIUS);
  const slice = text.slice(from, to).replace(/\s+/g, " ").trim();

  return `${from > 0 ? "…" : ""}${slice}${to < text.length ? "…" : ""}`;
}

/**
 * Lowercases and strips diacritics without changing string length: NFD would
 * split "ç" into two code points and shift every index after it, which would
 * make the excerpt window land in the wrong place.
 */
function fold(value: string): string {
  return value.toLowerCase().replace(/[áàâãäéèêëíìîïóòôõöúùûüçñ]/g, (ch) => ACCENTS[ch] ?? ch);
}

const ACCENTS: Record<string, string> = {
  á: "a", à: "a", â: "a", ã: "a", ä: "a",
  é: "e", è: "e", ê: "e", ë: "e",
  í: "i", ì: "i", î: "i", ï: "i",
  ó: "o", ò: "o", ô: "o", õ: "o", ö: "o",
  ú: "u", ù: "u", û: "u", ü: "u",
  ç: "c", ñ: "n",
};

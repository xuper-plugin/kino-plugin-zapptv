// The title's trailer (Kino 0.9.100, enhancements."40"). ZappTV has none and carries no TMDB/IMDb id, so the IMDb id comes from
// Kino's own TMDB lookup by title (kino.meta, apiVersion 9; ZappTV's titles are TMDB's es-MX ones), else IMDb's search when the
// title matches exactly; API KIMDb (door "imdb") gives the video. Any failure is null: Kino then shows no trailer button.
import { get } from "./api.js";
import { msg, str, num } from "./proto.js";
import { parseSeason } from "./mappers.js";

const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const asNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);

/** What Kino's meta and IMDb need to know about a ZappTV title: ResInfo { title=2, category=4 (1 movie, 2 series), year=6 }. */
export async function subject(id) {
  const info = msg(await get(`video/detail?id=${encodeURIComponent(id)}`), 1);
  if (!info) return null;
  const kind = num(info, 4) === 2 ? "series" : "movie";
  let title = str(info, 2);
  let year = num(info, 6) || undefined;
  const season = kind === "series" ? parseSeason(title) : null;
  if (season) {
    title = season.base;
    if (season.number > 1) year = undefined; // a later season's year is not the show's first one TMDB/IMDb keep
  }
  return title ? { kind, title, year } : null;
}

export async function imdbId({ kind, title, year }) {
  if (typeof kino.meta === "function" && kino.meta.byTitle === true) {
    const m = await kino.meta({ type: kind, title, ...(year ? { year } : {}) }).catch(() => null);
    if (m && m.ids && /^tt\d{5,10}$/.test(String(m.ids.imdb || ""))) return m.ids.imdb;
  }
  const hits = await kino.plugins.call("imdb", "search", { q: title, ...(year ? { year } : {}) });
  return (pickImdb(Array.isArray(hits) ? hits : [], { kind, title, year }) || {}).id || null;
}

/** IMDb's hit for a ZappTV title: same kind, and the same title (a year off at most), or, with the year matching too, the
 * title before its colon ("Stick: El swing perfecto" is IMDb's "Stick"). Anything looser risks another title's trailer. */
export function pickImdb(hits, { kind, title, year }) {
  const near = (h) => !year || !h.year || Math.abs(h.year - year) <= 1;
  const head = title.includes(":") ? norm(title.split(":")[0]) : "";
  return (
    hits.find((h) => h && h.kind === kind && norm(h.title) === norm(title) && near(h)) ||
    (head && year ? hits.find((h) => h && h.kind === kind && h.year && norm(h.title) === head && Math.abs(h.year - year) <= 1) : null) ||
    null
  );
}

async function lookup(ref) {
  const id = String(ref || "").split(":")[0];
  if (!id) return null;
  const s = await subject(id);
  const imdb = s && (await imdbId(s));
  if (!imdb) return null;
  const a = await kino.plugins.call("imdb", "trailer", { id: imdb });
  if (!a) return null;
  const sources = Array.isArray(a.sources) && a.sources.length ? a.sources : a.url ? [{ url: a.url, ...(a.mime ? { mime: a.mime } : {}) }] : [];
  if (!sources.length) return null;
  return {
    sources,
    ...(asNum(a.expiresInSeconds) > 0 ? { expiresInSeconds: Number(a.expiresInSeconds) } : {}),
    ...(a.thumbnail ? { thumbnail: a.thumbnail } : {}),
    title: a.name || s.title,
  };
}

// No own time cap: Kino's sandbox has no setTimeout, and Kino ends the call at 10 s (a timeout is just no trailer).
export async function trailer(ref) {
  try { return await lookup(ref); } catch { return null; }
}

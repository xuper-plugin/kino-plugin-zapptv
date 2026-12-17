import { get } from "./api.js";
import { repeatedMsg } from "./proto.js";
import { streamToKinoStream, subtitleToKinoSubtitle } from "./mappers.js";

// ZappTV's CDN keeps renditions its app never offers (2026-12-02: 1080p for most movies the app serves at 720p): each one is
// the same path with another LAST /<n>p/ folder. The best one that answers plays first; ZappTV's own copies follow.
const HIGHER = [2160, 1440, 1080];
const LAST_Q = /\/(\d{3,4})p\/(?!.*\/\d{3,4}p\/)/;
const PROBE_MS = 3000;

/** The quality folder of a ZappTV URL (1080 for ".../1080p/index.m3u8"), or 0. */
export const qualityOfUrl = (url) => Number((LAST_Q.exec(String(url)) || [])[1]) || 0;

/** `url` with its last /<n>p/ folder set to `q` (a number), or null when it has none. */
export function renditionUrl(url, q) {
  const s = String(url);
  const m = LAST_Q.exec(s);
  return m ? s.slice(0, m.index) + "/" + q + "p/" + s.slice(m.index + m[0].length) : null;
}

const hls = (url) => (url.includes(".m3u8") ? "application/x-mpegURL" : undefined);
const nameOf = (s) => [qualityOfUrl(s.url) ? qualityOfUrl(s.url) + "p" : s.quality, s.lang].filter(Boolean).join(" · ").slice(0, 48);

/** True when `url` answers as an HLS playlist (only its first bytes matter). */
async function answers(url) {
  try {
    const r = await kino.fetch(url, { method: "GET", cookies: false, timeoutMs: PROBE_MS });
    return !!r.ok && String(await r.text()).startsWith("#EXTM3U");
  } catch (_) {
    return false;
  }
}

/** The renditions above every copy ZappTV gave that its CDN still has, best first (same language as the best copy). */
export async function higherCopies(streams) {
  const best = streams[0];
  const top = Math.max(...streams.map((s) => qualityOfUrl(s.url)));
  if (!top || !best.url.includes(".m3u8")) return [];
  const have = new Set(streams.map((s) => s.url));
  const cands = HIGHER.filter((q) => q > top).map((q) => ({ q, url: renditionUrl(best.url, q) })).filter((c) => c.url && !have.has(c.url));
  const ok = await Promise.all(cands.map((c) => answers(c.url)));
  return cands.filter((_, i) => ok[i]).map((c) => ({ url: c.url, quality: c.q + "p", lang: best.lang }));
}

// 2026-12-17: movies come signed from preview.play.myzapptv.com, but their segments are relative and the player drops the
// query when it resolves them (403). The same path on gb.aiphotoalbum1.com answers unsigned, playlist and segments.
const SIGNED = /^https?:\/\/preview\.play\.myzapptv\.com(\/[^?#]*)/;

/** The unsigned gb.aiphotoalbum1.com copy of every signed preview copy that answers, in the same order. */
export async function unsignedCopies(streams) {
  const cands = streams.map((s) => ({ s, m: SIGNED.exec(s.url) })).filter((c) => c.m).map((c) => ({ ...c.s, url: "http://gb.aiphotoalbum1.com" + c.m[1] }));
  const ok = await Promise.all(cands.map((c) => answers(c.url)));
  return cands.filter((_, i) => ok[i]);
}

export async function resolve(ref, _options) {
  const [id, epId] = String(ref).split(":");
  if (!id) throw kino.error("not_found", "referencia de ZappTV inválida");
  const path = `video/playback/v5?id=${encodeURIComponent(id)}&epId=${encodeURIComponent(epId || "")}&resume=false&audioLang=`;
  const fields = await get(path);

  // Playback { streams=6 (repeated Stream), subtitles=2 (repeated Subtitle) }
  const given = repeatedMsg(fields, 6).map(streamToKinoStream).filter(Boolean);
  if (!given.length) throw kino.error("not_found", "ZappTV no tiene un stream para este título");
  const subtitles = repeatedMsg(fields, 2).map(subtitleToKinoSubtitle).filter(Boolean);

  const copies = [...(await unsignedCopies(given)), ...given];
  const streams = [...(await higherCopies(copies)), ...copies];
  const [best, ...rest] = streams;
  return {
    ...best,
    label: nameOf(best) || undefined,
    mime: hls(best.url),
    subtitles: subtitles.length ? subtitles : undefined,
    alternatives: rest.length ? rest.slice(0, 8).map((s) => ({ ...s, label: nameOf(s) || undefined, mime: hls(s.url) })) : undefined,
  };
}

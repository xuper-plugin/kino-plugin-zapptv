// Offline: the renditions ZappTV's app never offers (its CDN keeps 1080p beside the 720p it serves).
import { test } from "node:test";
import assert from "node:assert/strict";
import { renditionUrl, qualityOfUrl, higherCopies } from "../src/resolve.js";

const B = "http://gb.aiphotoalbum1.com/movie/1847405937/1080p/xp_tv";

test("the LAST /<n>p/ folder is the quality, swapped alone", () => {
  assert.equal(qualityOfUrl(`${B}/720p/es_stream_0.m3u8`), 720);
  assert.equal(renditionUrl(`${B}/720p/es_stream_0.m3u8`, 1080), `${B}/1080p/es_stream_0.m3u8`);
  assert.equal(renditionUrl("http://gb.aiphotoalbum1.com/movie/3b5d1c50/720p/index.m3u8", 1080), "http://gb.aiphotoalbum1.com/movie/3b5d1c50/1080p/index.m3u8");
  assert.equal(renditionUrl("http://x.test/no-quality/index.m3u8", 1080), null);
});

test("a higher rendition that answers goes first; one that does not is left out", async () => {
  const asked = [];
  globalThis.kino = {
    fetch: async (url) => {
      asked.push(url);
      const ok = url === `${B}/1080p/es_stream_0.m3u8`;
      return { ok, text: async () => (ok ? "#EXTM3U\n#EXT-X-VERSION:3\n" : "<html>404</html>") };
    },
  };
  const given = [{ url: `${B}/720p/es_stream_0.m3u8`, quality: "HD", lang: "es" }, { url: `${B}/480p/es_stream_0.m3u8`, lang: "es" }];
  const up = await higherCopies(given);
  assert.deepEqual(up, [{ url: `${B}/1080p/es_stream_0.m3u8`, quality: "1080p", lang: "es" }]);
  assert.deepEqual(asked.sort(), [`${B}/1080p/es_stream_0.m3u8`, `${B}/1440p/es_stream_0.m3u8`, `${B}/2160p/es_stream_0.m3u8`].sort());
});

test("already the best, or not HLS: nothing is asked", async () => {
  let n = 0;
  globalThis.kino = { fetch: async () => { n++; return { ok: false, text: async () => "" }; } };
  assert.deepEqual(await higherCopies([{ url: `${B}/2160p/es_stream_0.m3u8` }]), []);
  assert.deepEqual(await higherCopies([{ url: "http://x.test/movie/9/720p/file.mp4" }]), []);
  assert.equal(n, 0);
});

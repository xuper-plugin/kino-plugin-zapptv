// Offline: how a ZappTV title finds its IMDb id (Kino's TMDB lookup by title first, IMDb's search as the fallback).
import { test } from "node:test";
import assert from "node:assert/strict";
import { imdbId, pickImdb } from "../src/trailer.js";

const stick = { kind: "series", title: "Stick: El swing perfecto", year: 2025 };

test("kino.meta by title gives the id; IMDb is not asked", async () => {
  const asked = [];
  const meta = async (q) => { asked.push(q); return { ids: { imdb: "tt31710249", tmdb: 1 }, sources: ["tmdb"] }; };
  meta.byTitle = true;
  globalThis.kino = { meta, plugins: { call: async () => { throw new Error("not asked"); } } };
  assert.equal(await imdbId(stick), "tt31710249");
  assert.deepEqual(asked, [{ type: "series", title: "Stick: El swing perfecto", year: 2025 }]);
});

test("no kino.meta by title (or no hit): IMDb's search, matched strictly", async () => {
  const hits = [{ id: "tt1", kind: "series", year: 2025, title: "Stick" }, { id: "tt2", kind: "series", year: 2023, title: "Full Swing" }];
  globalThis.kino = { meta: async () => null, plugins: { call: async (door, call) => (call === "search" ? hits : null) } };
  assert.equal(await imdbId(stick), "tt1");
});

test("IMDb's hits that are another title are refused", () => {
  const hits = [{ id: "tt9", kind: "series", year: 2026, title: "Tantara" }];
  assert.equal(pickImdb(hits, { kind: "series", title: "A paso lento e intenso", year: 2026 }), null);
  assert.equal(pickImdb([{ id: "tt1", kind: "movie", year: 2025, title: "Stick" }], stick), null); // kind differs
  assert.equal(pickImdb([{ id: "tt1", kind: "series", year: 2019, title: "Stick" }], stick), null); // colon rule needs the year
  assert.equal(pickImdb([{ id: "tt1", kind: "series", title: "Stick" }], { ...stick, year: undefined }), null);
  assert.equal(pickImdb([{ id: "tt5", kind: "movie", year: 2026, title: "En Nombre de Otro" }], { kind: "movie", title: "En nombre de otro", year: 2026 }).id, "tt5");
});

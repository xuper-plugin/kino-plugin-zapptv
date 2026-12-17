// kino.catalog.importFile / importStatus (Kino 0.9.97) as the kit runs them, mirroring the app's CatalogImports: download, sha256,
// AES-256-GCM (tag = last 16 bytes), gunzip, file format v1, all-or-nothing write, busy, not_found, cancellation by clear().
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { contract } from "../contract.mjs";
import { createKino } from "../kino-shim.mjs";

const manifest = { id: "demo", name: "Demo", version: "1.0.0", apiVersion: 13, entry: "plugin.js", hosts: ["cdn.example.com"], capabilities: ["search", "resolve", "catalog"], secrets: { catKey: "x" } };
const sha = (b) => createHash("sha256").update(b).digest("hex");
const KEY = randomBytes(32), IV = randomBytes(12);
const encrypt = (b) => { const c = createCipheriv("aes-256-gcm", KEY, IV); return Buffer.concat([c.update(b), c.final(), c.getAuthTag()]); };
const file = (extra = {}) => Buffer.from(JSON.stringify({ v: 1, upsert: [{ id: "t:1", title: "Uno", sort: 1, data: { a: 1 } }, { id: "t:2", title: "Dos", sort: 2 }], remove: ["gone"], summary: { lists: [[1, 2]] }, ...extra }));

function setup(body, status = 200, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "catimp-"));
  writeFileSync(join(dir, ".kino-secrets.json"), JSON.stringify({ catKey: KEY.toString("hex") }));
  const fetchImpl = async () => new Response(body, { status });
  return createKino(manifest, { secretsFile: join(dir, ".kino-secrets.json"), fetchImpl, ...extra }).kino;
}
async function finish(kino, job) {
  for (let i = 0; i < 200; i++) { const s = await kino.catalog.importStatus(job); if (s.state !== "running") return s; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error("never finished");
}
const url = "https://cdn.example.com/p1.bin";

test("contract: the four limits and the feature's release", () => {
  assert.deepEqual([contract.catalog.importMaxFileBytes, contract.catalog.importMaxInflatedBytes, contract.catalog.importMaxSummaryBytes, contract.catalog.importStatusKeepMs], [33554432, 67108864, 262144, 600000]);
  assert.equal(contract.additiveFromApp["catalog.importFile"], "0.9.97");
});

test("encrypted + gzip file: importFile returns a job, the status reaches done with the summary, the items are searchable", async () => {
  const body = encrypt(gzipSync(file()));
  const kino = setup(body);
  await kino.catalog.upsert([{ id: "gone", title: "Old" }]);
  const { job } = await kino.catalog.importFile({ url, sha256: sha(body), gzip: true, decrypt: { alg: "aes-256-gcm", key: kino.secret("catKey"), iv: IV.toString("hex") } });
  const s = await finish(kino, job);
  assert.deepEqual(s, { state: "done", result: { upserted: 2, removed: 1, summary: { lists: [[1, 2]] } } });
  assert.equal(await kino.catalog.count(), 2);
  assert.equal((await kino.catalog.get(["t:1"]))[0].data.a, 1);
});

test("a file may remove more than maxUpsertBatch ids: applied in batches, as the app's bulkWrite does (published chunks remove thousands)", async () => {
  const old = Array.from({ length: 1200 }, (_, i) => ({ id: "old:" + i, title: "Viejo " + i }));
  const body = encrypt(gzipSync(file({ remove: old.map((x) => x.id) })));
  const kino = setup(body);
  for (let i = 0; i < old.length; i += 500) await kino.catalog.upsert(old.slice(i, i + 500));
  assert.equal(await kino.catalog.count(), 1200);
  const { job } = await kino.catalog.importFile({ url, sha256: sha(body), gzip: true, decrypt: { alg: "aes-256-gcm", key: kino.secret("catKey"), iv: IV.toString("hex") } });
  const s = await finish(kino, job);
  assert.deepEqual(s, { state: "done", result: { upserted: 2, removed: 1200, summary: { lists: [[1, 2]] } } });
  assert.equal(await kino.catalog.count(), 2);
  await assert.rejects(() => kino.catalog.remove(old.map((x) => x.id)), (e) => e.code === "too_large", "a plugin's own remove call stays capped");
});

test("a plain file with a literal hex key works too; the key never shows in a failure", async () => {
  const body = encrypt(file());
  const kino = setup(body);
  const bad = await kino.catalog.importFile({ url, sha256: sha(body), decrypt: { alg: "aes-256-gcm", key: "11".repeat(32), iv: IV.toString("hex") } });
  const s = await finish(kino, bad.job);
  assert.equal(s.error.code, "decrypt_failed");
  assert.ok(!JSON.stringify(s).includes("11".repeat(32)));
});

test("failures: bad_hash, bad_format (v and item), network with the status, not_found, busy", async () => {
  const good = file();
  let kino = setup(good);
  assert.equal((await finish(kino, (await kino.catalog.importFile({ url, sha256: "0".repeat(64) })).job)).error.code, "bad_hash");
  const badV = file({ v: 2 });
  kino = setup(badV);
  assert.equal((await finish(kino, (await kino.catalog.importFile({ url, sha256: sha(badV) })).job)).error.code, "bad_format");
  const badItem = file({ upsert: [{ id: "a", title: "ok", sort: 1 }, { id: "", title: "x", sort: 1 }] });
  kino = setup(badItem);
  const s = await finish(kino, (await kino.catalog.importFile({ url, sha256: sha(badItem) })).job);
  assert.equal(s.error.code, "bad_format");
  assert.match(s.error.message, /item 1/);
  assert.equal(await kino.catalog.count(), 0, "all or nothing");
  kino = setup("nope", 503);
  const n = await finish(kino, (await kino.catalog.importFile({ url, sha256: "0".repeat(64) })).job);
  assert.equal(n.error.code, "network");
  assert.match(n.error.message, /503/);
  await assert.rejects(kino.catalog.importStatus("unknown"), { code: "not_found" });
  kino = setup(good);
  const first = await kino.catalog.importFile({ url, sha256: sha(good) });
  await assert.rejects(kino.catalog.importFile({ url, sha256: sha(good) }), { code: "busy" });
  assert.equal((await finish(kino, first.job)).state, "done");
});

test("clear() cancels a running import", async () => {
  const good = file();
  const kino = setup(good);
  const { job } = await kino.catalog.importFile({ url, sha256: sha(good) });
  await kino.catalog.clear();
  const s = await finish(kino, job);
  assert.equal(s.error.code, "cancelled");
  assert.equal(await kino.catalog.count(), 0);
});

test("argument checks are invalid_request", async () => {
  const kino = setup(file());
  for (const o of [null, {}, { url, sha256: "zz" }, { url, sha256: "0".repeat(64), gzip: "yes" }, { url, sha256: "0".repeat(64), decrypt: { alg: "aes-256-gcm", key: "k" } }]) {
    await assert.rejects(kino.catalog.importFile(o), { code: "invalid_request" });
  }
  assert.equal(typeof kino.catalog.importFile, "function");
});

test("a 6 MB file imports (kino.fetch's 5 MB body cap does not apply), and one over 32 MiB is too_large", async () => {
  const big = Buffer.from(JSON.stringify({ v: 1, upsert: [{ id: "a", title: "A", sort: 1 }], pad: "x".repeat(6 * 1024 * 1024) }));
  let kino = setup(big);
  assert.equal((await finish(kino, (await kino.catalog.importFile({ url, sha256: sha(big) })).job)).state, "done");
  const huge = Buffer.alloc(contract.catalog.importMaxFileBytes + 1, 97);
  kino = setup(huge);
  assert.equal((await finish(kino, (await kino.catalog.importFile({ url, sha256: sha(huge) })).job)).error.code, "too_large");
});

test("only https urls; a failed import's status resolves; a finished job expires after 10 minutes; the status is a copy", async () => {
  let t = 1000;
  const good = file();
  const kino = setup(good, 200, { now: () => t });
  await assert.rejects(kino.catalog.importFile({ url: "http://cdn.example.com/p", sha256: sha(good) }), { code: "invalid_request" });
  const { job } = await kino.catalog.importFile({ url, sha256: "0".repeat(64) });
  const s = await finish(kino, job);
  assert.equal(s.error.code, "bad_hash");
  s.state = "mutated";
  assert.equal((await kino.catalog.importStatus(job)).state, "failed");
  t += contract.catalog.importStatusKeepMs;
  await assert.rejects(kino.catalog.importStatus(job), { code: "not_found" });
});

test("items follow upsert's rules: missing/null sort is 0, null data is none, a quoted sort or v is bad_format, null upsert/remove is bad_format", async () => {
  const run = async (doc) => { const b = Buffer.from(JSON.stringify(doc)); const kino = setup(b); const s = await finish(kino, (await kino.catalog.importFile({ url, sha256: sha(b) })).job); return { kino, s }; };
  const ok = await run({ v: 1, upsert: [{ id: "a", title: "A" }, { id: "b", title: "B", sort: null, data: null }] });
  assert.equal(ok.s.state, "done");
  const got = await ok.kino.catalog.get(["a", "b"]);
  assert.deepEqual(got.map((i) => [i.sort, i.data]), [[0, null], [0, null]]);
  for (const bad of [{ v: 1, upsert: [{ id: "a", title: "A", sort: "123" }] }, { v: "1", upsert: [] }, { v: 1, upsert: null }, { v: 1, remove: null }]) {
    assert.equal((await run(bad)).s.error.code, "bad_format", JSON.stringify(bad));
  }
});

test("an encrypted file over 16 MiB is too_large; a write failure message has no kino.catalog.upsert prefix; the contract lists the codes", async () => {
  assert.equal(contract.catalog.importMaxEncryptedBytes, 16777216);
  assert.deepEqual(contract.catalog.importErrorCodes, ["busy", "network", "bad_hash", "decrypt_failed", "bad_format", "limit", "no_space", "too_large", "not_found", "cancelled", "unavailable"]);
  const big = Buffer.alloc(contract.catalog.importMaxEncryptedBytes + 1, 1);
  const kino = setup(big);
  const s = await finish(kino, (await kino.catalog.importFile({ url, sha256: sha(big), decrypt: { alg: "aes-256-gcm", key: "11".repeat(32), iv: IV.toString("hex") } })).job);
  assert.equal(s.error.code, "too_large");
  const many = Buffer.from(JSON.stringify({ v: 1, upsert: Array.from({ length: 100001 }, (_, i) => ({ id: "i" + i, title: "t" })) }));
  const k2 = setup(many);
  const l = await finish(k2, (await k2.catalog.importFile({ url, sha256: sha(many) })).job);
  assert.equal(l.error.code, "limit");
  assert.ok(!l.error.message.includes("kino.catalog.upsert"), l.error.message);
});

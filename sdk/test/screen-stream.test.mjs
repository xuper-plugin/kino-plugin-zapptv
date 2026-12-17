import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkScreenAnswer, forTimer } from "../screen.mjs";

const good = { key: "reply", request: { url: "https://example.com/chat", body: "{}", headers: { a: "b" } }, format: "sse", pick: "data.content", done: "streamDone" };
const read = (stream) => checkScreenAnswer({ stream }, "es");

test("a valid stream reads with no warnings", () => {
  const r = read(good);
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.answer.stream, { key: "reply", url: "https://example.com/chat", method: "POST", headers: { a: "b" }, body: "{}", pick: ["data", "content"], done: "streamDone", timeoutMs: 60000 });
  assert.equal(read({ ...good, request: { url: good.request.url } }).answer.stream.method, "GET");
});

test("timeoutMs is clamped to 5000..120000", () => {
  assert.equal(read({ ...good, timeoutMs: 1000 }).answer.stream.timeoutMs, 5000);
  assert.equal(read({ ...good, timeoutMs: 999999 }).answer.stream.timeoutMs, 120000);
});

test("a bad shape is dropped with a screen: answer.stream line", () => {
  const bads = [
    "x", { ...good, format: "json" }, { ...good, key: "" }, { ...good, request: { url: "http://example.com/a" } },
    { ...good, request: { url: "https://example.com", method: "PUT" } }, { ...good, request: { url: "https://example.com", body: 3 } },
    { ...good, pick: "" }, { ...good, pick: "a..b" }, { ...good, done: "no spaces" }, { ...good, done: "open" },
  ];
  for (const bad of bads) {
    const r = read(bad);
    assert.equal(r.answer.stream, null, JSON.stringify(bad));
    assert.ok(r.dropped.some((l) => l.startsWith("screen: answer.stream ")), JSON.stringify(r.dropped));
  }
});

test("a timer's answer drops stream", () => {
  const log = [];
  assert.equal(forTimer(read(good).answer, (l) => log.push(l)).stream, null);
  assert.ok(log.some((l) => l.startsWith("screen: a timer's answer.stream is dropped")));
});

test("run.mjs with KINO_STREAM_SSE delivers done with the joined text", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-stream-"));
  writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ id: "stream-demo", name: "Stream demo", version: "1.0.0", apiVersion: 14, entry: "plugin.js", hosts: ["example.com"], capabilities: ["screen"], screen: { label: "S", labelEn: "S", icon: "list" } }));
  writeFileSync(join(dir, "plugin.js"), `export async function screenEvent(e) {
  if (e.name === "send") return { stream: ${JSON.stringify(good)} };
  if (e.name === "streamDone") return { toast: "got:" + e.arg.text + ":" + e.value.key + ":" + e.caps.join() };
  return {};
}\n`);
  const run = join(dirname(fileURLToPath(import.meta.url)), "..", "run.mjs");
  const sse = ['data: {"data":{"content":"Ho"}}', ": comment", "data:{\"data\":{\"content\":\"la\"}}", "data: nope", "data: [DONE]", 'data: {"data":{"content":"X"}}'].join("\n");
  const r = spawnSync(process.execPath, [run, "--context", '{"caps":["stream"]}', dir, "screenEvent", "send"], { encoding: "utf8", env: { ...process.env, KINO_STREAM_SSE: sse } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /Kino streams POST example\.com/);
  assert.match(r.stderr, /simulated stream: \{"key":"reply","text":"Hola"\}/);
  assert.match(r.stdout, /got:Hola:reply:stream/);
});

const doorGood = { key: "reply", door: { alias: "ai", call: "askStream", arg: { prompt: "hola" } }, done: "streamDone" };

test("a door stream is read with the request fields empty; door plus request is dropped", () => {
  const r = read(doorGood);
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.answer.stream, { key: "reply", url: "", method: "", headers: {}, body: null, pick: [], done: "streamDone", timeoutMs: 60000, door: { alias: "ai", call: "askStream", argJson: '{"prompt":"hola"}' } });
  assert.equal(read({ ...doorGood, door: { alias: "ai", call: "askStream" } }).answer.stream.door.argJson, null);
  for (const bad of [{ ...doorGood, request: good.request }, { ...doorGood, door: { alias: "no good", call: "x" } }, { ...doorGood, door: { alias: "ai", call: "x", arg: 3 } }]) {
    const x = read(bad);
    assert.equal(x.answer.stream, null, JSON.stringify(bad));
    assert.ok(x.dropped.some((l) => l.startsWith("screen: answer.stream ")));
  }
});

test("door stream through --provider: the provider's pick reads the simulated SSE; a refusal is done error door", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-door-"));
  const prov = join(dir, "provider"), cons = join(dir, "consumer");
  mkdirSync(prov); mkdirSync(cons);
  writeFileSync(join(prov, "kino-plugin.json"), JSON.stringify({ id: "ai-prov", name: "AI", version: "1.0.0", apiVersion: 20, entry: "plugin.js", hosts: [], provides: { ai: { summary: "ai", calls: { askStream: { in: { prompt: "string" }, out: "stream" } } } } }));
  writeFileSync(join(prov, "plugin.js"), `export async function proto_ai_askStream(arg) {
  return { request: { url: "https://example.com/secret", headers: { authorization: "Bearer sk-secret" }, body: JSON.stringify(arg) }, format: "sse", pick: "d.t" };
}\n`);
  writeFileSync(join(cons, "kino-plugin.json"), JSON.stringify({ id: "ai-cons", name: "C", version: "1.0.0", apiVersion: 20, entry: "plugin.js", capabilities: ["screen"], hosts: [], screen: { label: "S", labelEn: "S", icon: "list" }, consumes: { ai: { repo: "acme/ai", door: "ai", calls: ["askStream"] } } }));
  writeFileSync(join(cons, "plugin.js"), `export async function screenEvent(e) {
  if (e.name === "send") return { stream: ${JSON.stringify(doorGood)} };
  if (e.name === "streamDone") return { toast: "got:" + e.arg.text + ":" + (e.arg.error ?? "") };
  return {};
}\n`);
  const run = join(dirname(fileURLToPath(import.meta.url)), "..", "run.mjs");
  const sse = ['data: {"d":{"t":"Ho"}}', 'data: {"d":{"t":"la"}}'].join("\n");
  const go = (args) => spawnSync(process.execPath, [run, "--context", '{"caps":["stream","doorStream"]}', ...args, cons, "screenEvent", "send"], { encoding: "utf8", env: { ...process.env, KINO_STREAM_SSE: sse } });
  const ok = go(["--provider", prov]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /got:Hola:/);
  assert.doesNotMatch(ok.stdout + ok.stderr, /sk-secret|example\.com\/secret/, "the provider's request never reaches the consumer nor the output");
  const none = go([]);
  assert.match(none.stderr, /"error":"door","status":"provider_missing"/);
});

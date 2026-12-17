import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkScreenTree } from "../screen.mjs";
import { contract } from "../contract.mjs";

const tree = (lifecycle) => checkScreenTree({ type: "col", lifecycle, children: [] }, "es");

test("the contract lists lifecycle in caps and its events", () => {
  assert.ok(contract.manifest.screen.context.capsValues.includes("lifecycle"));
  assert.deepEqual(contract.manifest.screen.lifecycle.events, ["ready", "show", "hide", "close"]);
});

test("a tree with lifecycle gives no warnings", () => {
  const r = tree({ ready: "r", show: "s", hide: "h", close: "c" });
  assert.deepEqual(r.dropped, []);
  assert.deepEqual(r.lifecycle, { ready: "r", show: "s", hide: "h", close: "c" });
  assert.equal(checkScreenTree({ type: "col", children: [] }, "es").lifecycle, null);
});

test("a bad entry is dropped with a screen: lifecycle line", () => {
  const r = tree({ ready: "r", show: "no spaces", hide: 3, close: "open", other: "x" });
  assert.deepEqual(r.lifecycle, { ready: "r", show: null, hide: null, close: null });
  assert.equal(r.dropped.filter((l) => l.startsWith("screen: lifecycle.")).length, 4);
});

test("run.mjs lists the declared lifecycle events", () => {
  const dir = mkdtempSync(join(tmpdir(), "kino-life-"));
  writeFileSync(join(dir, "kino-plugin.json"), JSON.stringify({ id: "life-demo", name: "Life demo", version: "1.0.0", apiVersion: 14, entry: "plugin.js", hosts: ["example.com"], capabilities: ["screen"], screen: { label: "S", labelEn: "S", icon: "list" } }));
  writeFileSync(join(dir, "plugin.js"), `export async function screen() { return { type: "col", lifecycle: { ready: "r", close: "c" }, children: [] }; }\n`);
  const run = join(dirname(fileURLToPath(import.meta.url)), "..", "run.mjs");
  const r = spawnSync(process.execPath, [run, "--context", '{"caps":["lifecycle"]}', dir, "screen"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /lifecycle: ready "r", close "c"/);
});

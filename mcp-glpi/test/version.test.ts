/**
 * The version announced in `initialize` (and in the hosted /healthz) is the package version.
 * 3.9.0 and 3.9.1 went out still announcing 3.8.5: the constant is written by hand.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SERVER_VERSION } from "../src/create-server.js";

const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));

test("SERVER_VERSION, server.json and package-lock follow package.json", () => {
  const version = read("package.json").version;
  assert.equal(SERVER_VERSION, version);
  const server = read("server.json");
  assert.equal(server.version, version);
  for (const p of server.packages ?? []) assert.equal(p.version, version);
  assert.equal(read("package-lock.json").version, version);
});

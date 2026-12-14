/**
 * The profile an API v2 connection acts with (nextool-mcp-glpi#6): glpi_v2_get_active_profile and
 * glpi_v2_change_active_profile, and the v1 names on a v2-only connection, call the NexTool MCP Connect module routes
 * (/Nextool/mcpconnect/Session/Profile, API 2.3). The state lives in GLPI: this server keeps nothing.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { TOOLSETS } from "../src/toolsets.js";
import { buildInstructions } from "../src/instructions.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A GLPI with the module: profiles 14 (default, allowed) and 15 (not allowed), one switch at a time. */
function glpi(opts: { module?: boolean } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  let sw: { id: number; entity: number | null } | null = null;
  const state = () => ({
    active_profile: { id: sw?.id ?? 14, name: sw?.id === 15 ? "Admin" : "Technician" },
    source: sw ? "switch" : "default",
    profiles: [{ id: 14, name: "Technician", allowed: true }, { id: 15, name: "Admin", allowed: false }],
    switch: sw ? { profile: { id: sw.id }, entity_id: sw.entity } : null,
  });
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname, body });
    if (u.pathname.endsWith("/Nextool/mcpconnect/Session/Profile")) {
      if (opts.module === false) return new Response("", { status: 404 });
      if (method === "GET") return json(state());
      if (body.profile_id === 15) {
        return json({ status: "ERROR_RIGHT_MISSING", title: "no", detail: "The GLPI administrator does not allow the AI assistant to act with the profile \"Admin\". Profiles you can use: Technician." }, 403);
      }
      sw = body.profile_id === 0 && body.entity_id === undefined ? null : { id: body.profile_id || 14, entity: body.entity_id ?? null };
      return json(state());
    }
    return json({ status: "ERROR", title: `unexpected ${method} ${u.pathname}` }, 404);
  };
  return { fetchImpl, calls };
}

async function connect(fetchImpl: FetchImpl, v1Compat = true) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `profile-${process.pid}-${n}`,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `profile-${n}` },
    v1Compat,
    toolsets: ["core"],
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "profile", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };

describe("active profile on API v2 connections (#6)", () => {
  it("core holds the profile tools (v2 and the v1 names), so the hosted default can switch", async () => {
    assert.ok(TOOLSETS.core.tools.includes("glpi_v2_get_active_profile"));
    assert.ok(TOOLSETS.core.tools.includes("glpi_v2_change_active_profile"));
    assert.ok(TOOLSETS.core.tools.includes("glpi_change_active_profile"));
    const client = await connect(glpi().fetchImpl);
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ["glpi_v2_get_active_profile", "glpi_v2_change_active_profile", "glpi_change_active_profile", "glpi_change_active_entities"]) {
      assert.ok(names.includes(n), n);
    }
    await client.close();
  });

  it("reads and switches through the module routes on API 2.3", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const read = (await client.callTool({ name: "glpi_v2_get_active_profile", arguments: {} })) as Res;
    assert.equal((read.structuredContent?.active_profile as { id: number }).id, 14);
    assert.match(g.calls[0].path, /\/api\.php\/v2(\.3)?\/Nextool\/mcpconnect\/Session\/Profile$/);

    const sw = (await client.callTool({ name: "glpi_v2_change_active_profile", arguments: { profile_id: 14, entity_id: 3, is_recursive: false } })) as Res;
    assert.equal(sw.structuredContent?.source, "switch");
    assert.deepEqual(g.calls.at(-1)?.body, { profile_id: 14, entity_id: 3, is_recursive: false });

    const back = (await client.callTool({ name: "glpi_v2_change_active_profile", arguments: { profile_id: 0 } })) as Res;
    assert.equal(back.structuredContent?.source, "default");
    assert.deepEqual(g.calls.at(-1)?.body, { profile_id: 0 });
    await client.close();
  });

  it("a profile the administrator does not allow comes back with GLPI's reason", async () => {
    const client = await connect(glpi().fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_change_active_profile", arguments: { profile_id: 15 } })) as Res;
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /does not allow the AI assistant to act with the profile/);
    assert.match(res.content[0].text, /Profiles you can use: Technician/);
    await client.close();
  });

  it("without the module, says what is needed instead of a bare 404", async () => {
    const client = await connect(glpi({ module: false }).fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_get_active_profile", arguments: {} })) as Res;
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /NexTool MCP Connect module/);
    await client.close();
  });

  it("v1 names: glpi_change_active_profile (0 allowed) and glpi_change_active_entities keep the current profile", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const p = (await client.callTool({ name: "glpi_change_active_profile", arguments: { profileId: 14 } })) as Res;
    assert.equal(p.isError, undefined);
    assert.deepEqual(g.calls.at(-1)?.body, { profile_id: 14 });
    const z = (await client.callTool({ name: "glpi_change_active_profile", arguments: { profileId: 0 } })) as Res;
    assert.equal(z.isError, undefined);
    const e = (await client.callTool({ name: "glpi_change_active_entities", arguments: { entityId: 0, is_recursive: true } })) as Res;
    assert.equal(e.isError, undefined);
    assert.deepEqual(g.calls.at(-1)?.body, { profile_id: 14, entity_id: 0, is_recursive: true });
    await client.close();
  });

  it("the instructions say to name the profile and how to switch", () => {
    const text = buildInstructions(["glpi_list_tickets", "glpi_v2_get_active_profile", "glpi_v2_change_active_profile"], { v1: false, v2: true });
    assert.match(text, /say which profile was used/);
    assert.match(text, /switch with glpi_v2_change_active_profile/);
  });
});

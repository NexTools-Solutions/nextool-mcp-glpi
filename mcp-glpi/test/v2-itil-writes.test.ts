/**
 * glpi_v2_* ITIL writes with the field names models actually send.
 *
 * Seen on a customer GLPI 11 (2026-12): the assistant created tickets with
 * itilcategories_id / locations_id / _users_id_requester. The v2 API answered
 * 201 and dropped all three, so category, location and requester stayed empty.
 * The requester was then tried through glpi_v2_add_team_member with the example
 * of its own description ({ itemtype, items_id, type: 1 }), which GLPI answers
 * with 500; the client repeated the POST three times and gave up.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { teamMemberInput } from "../src/itil-input.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A v2 GLPI that, like the real one, answers 500 to a team member it cannot read. */
function glpi() {
  const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
  const team: { type: string; id: number; role: string; name: string }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, path: u.pathname, body });
    if (/\/session$/i.test(u.pathname)) return json({ user_id: 124, name: "demo.rafael.souza" });
    if (/\/Assistance\/(Ticket|Change|Problem)$/.test(u.pathname) && method === "POST") return json({ id: 77, href: "/x/77" }, 201);
    if (/\/Assistance\/(Ticket|Change|Problem)\/77$/.test(u.pathname) && method === "PATCH") return json({ id: 77 });
    if (/\/TeamMember$/.test(u.pathname) && method === "GET") return json(team);
    if (/\/TeamMember$/.test(u.pathname) && method === "POST") {
      const ok = ["User", "Group", "Supplier"].includes(String(body?.type)) && Number.isInteger(body?.id)
        && ["requester", "assigned", "observer"].includes(String(body?.role));
      if (!ok) return json({ title: "Internal Server Error" }, 500);
      // Like GLPI 11: a member already there with that role, or an ID that does not exist, is a 400.
      const dup = team.some((m) => m.type === body?.type && m.id === body?.id && m.role === body?.role);
      if (dup || body?.id === 99999) return json({ status: "ERROR_INVALID_PARAMETER", title: "One or more parameters are invalid", detail: null }, 400);
      team.push({ type: String(body?.type), id: Number(body?.id), role: String(body?.role), name: "x" });
      return new Response("", { status: 201 });
    }
    return json({ title: "not found" }, 404);
  };
  return { calls, fetchImpl };
}

async function connect(fetchImpl: FetchImpl) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `v2-itil-${process.pid}-${n}`,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `v2-itil-${n}` },
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "v2-itil", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

describe("glpi_v2 ITIL writes", () => {
  it("create_ticket converts v1 names, sets the requester through the team", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({
      name: "glpi_v2_create_ticket",
      arguments: { input: { name: "Sem rede", content: "x", itilcategories_id: 3, locations_id: 2, entities_id: 0, _users_id_requester: 691 } },
    })) as Res;
    assert.equal(res.isError, undefined, res.content[0]?.text);
    const posts = g.calls.filter((c) => c.method === "POST");
    assert.deepEqual(posts[0].body, { name: "Sem rede", content: "x", category: 3, location: 2, entity: 0 });
    assert.deepEqual(posts.slice(1).map((c) => c.body), [{ type: "User", id: 691, role: "requester" }]);
    await client.close();
  });

  it("create_ticket keeps v2 names as they are and makes the connected user the requester when none is named", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({ name: "glpi_v2_create_ticket", arguments: { input: { name: "A", category: 3, location: 2 } } });
    const posts = g.calls.filter((c) => c.method === "POST");
    assert.deepEqual(posts[0].body, { name: "A", category: 3, location: 2 });
    assert.deepEqual(posts[1].body, { type: "User", id: 124, role: "requester" });
    await client.close();
  });

  it("update_ticket converts v1 names and adds people; a refused one is reported, not lost", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({
      name: "glpi_v2_update_ticket",
      arguments: { ticketId: 77, input: { itilcategories_id: 4, locations_id: 1, _users_id_requester: [691, "x"], _groups_id_assign: 5 } },
    })) as Res;
    assert.equal(res.isError, undefined, res.content[0]?.text);
    const patch = g.calls.find((c) => c.method === "PATCH");
    assert.deepEqual(patch?.body, { category: 4, location: 1 });
    assert.deepEqual(g.calls.filter((c) => c.method === "POST").map((c) => c.body), [
      { type: "User", id: 691, role: "requester" },
      { type: "Group", id: 5, role: "assigned" },
    ]);
    await client.close();
  });

  it("change and problem writes get the same conversion (no requester added on their own)", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({ name: "glpi_v2_create_change", arguments: { input: { name: "C", itilcategories_id: 3 } } });
    await client.callTool({ name: "glpi_v2_update_problem", arguments: { problemId: 77, input: { locations_id: 2 } } });
    const writes = g.calls.filter((c) => c.method !== "GET");
    assert.deepEqual(writes.map((c) => [c.method, c.path.replace(/^.*\/Assistance/, ""), c.body]), [
      ["POST", "/Change", { name: "C", category: 3 }],
      ["PATCH", "/Problem/77", { location: 2 }],
    ]);
    await client.close();
  });

  it("add_team_member accepts the v1 shape its old description taught, and the v2 one", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    for (const input of [
      { itemtype: "User", items_id: 691, type: 1 },
      { type: "User", id: 691, role: "requester" },
      { users_id: 691, role: "requester" },
    ]) {
      const res = (await client.callTool({ name: "glpi_v2_add_team_member", arguments: { itemtype: "Ticket", itemId: 77, input } })) as Res;
      assert.equal(res.isError, undefined, `${JSON.stringify(input)}: ${res.content[0]?.text}`);
    }
    assert.deepEqual(
      g.calls.filter((c) => c.method === "POST").map((c) => c.body),
      Array(3).fill({ type: "User", id: 691, role: "requester" }),
    );
    await client.close();
  });

  it("add_team_member without a role refuses before calling GLPI, saying the shape", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({
      name: "glpi_v2_add_team_member", arguments: { itemtype: "Ticket", itemId: 77, input: { type: "User", id: 691 } },
    })) as Res;
    assert.equal(res.isError, true);
    assert.match(JSON.parse(res.content[0].text).error, /"role": "requester"/);
    assert.equal(g.calls.filter((c) => c.method === "POST").length, 0);
    await client.close();
  });

  it("a POST answered with 5xx is not repeated", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchImpl = async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return json({ title: "Internal Server Error" }, 500);
    };
    const client = await connect(fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_create_ticket", arguments: { input: { name: "x" } } })) as Res;
    assert.equal(res.isError, true);
    assert.equal(calls.filter((c) => c.startsWith("POST")).length, 1);
    await client.close();
  });

  it("add_team_member of someone already on the ticket with that role is ok, not a 400 (the requester set on create)", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({ name: "glpi_v2_create_ticket", arguments: { input: { name: "A" } } });
    const res = (await client.callTool({
      name: "glpi_v2_add_team_member",
      arguments: { itemtype: "Ticket", itemId: 77, input: { type: "User", id: 124, role: "requester" } },
    })) as Res;
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.equal(res.structuredContent?.already_member, true);
    const other = (await client.callTool({
      name: "glpi_v2_add_team_member",
      arguments: { itemtype: "Ticket", itemId: 77, input: { type: "User", id: 124, role: "observer" } },
    })) as Res;
    assert.equal(other.isError, undefined, other.content[0]?.text);
    assert.equal(other.structuredContent?.already_member, undefined);
    await client.close();
  });

  it("add_team_member refused with 400 for an unknown ID says what to check", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({
      name: "glpi_v2_add_team_member",
      arguments: { itemtype: "Ticket", itemId: 77, input: { type: "User", id: 99999, role: "assigned" } },
    })) as Res;
    assert.equal(res.isError, true);
    assert.match(JSON.parse(res.content[0].text).error, /User 99999 as assigned .*exists and is visible/);
    assert.equal(g.calls.filter((c) => c.method === "POST" && /TeamMember$/.test(c.path)).length, 1);
    await client.close();
  });

  it("update_ticket naming the requester already there does not report it as refused", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({ name: "glpi_v2_create_ticket", arguments: { input: { name: "A" } } });
    const res = (await client.callTool({
      name: "glpi_v2_update_ticket", arguments: { ticketId: 77, input: { _users_id_requester: 124 } },
    })) as Res;
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.equal(res.structuredContent?.actors_not_set, undefined, res.content[0].text);
    await client.close();
  });

  it("teamMemberInput maps the role names and numbers", () => {
    assert.deepEqual(teamMemberInput({ type: "group", id: "#5", role: "assign" }), { type: "Group", id: 5, role: "assigned" });
    assert.deepEqual(teamMemberInput({ itemtype: "Supplier", items_id: 2, type: 3 }), { type: "Supplier", id: 2, role: "observer" });
    assert.throws(() => teamMemberInput({ type: 2, id: 5 }), /Team member needs/);
  });
});

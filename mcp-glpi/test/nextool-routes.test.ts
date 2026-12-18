/**
 * NexTool module routes (nextool-modules-v2.ts): the catalogue at /Nextool/Contract, reads, and writes split by the
 * kind of right of the route (use = everyday work, in core; admin = module configuration, admin preset only).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { TOOLSETS, ADMIN_WRITE_TOOLS } from "../src/toolsets.js";
import { buildInstructions } from "../src/instructions.js";
import { matchesTemplate } from "../src/nextool-modules-v2.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const ROUTES = [
  {
    operation: "workflow.eligibleFlows", module: "workflow", path: "/Nextool/workflow/Ticket/{id}/EligibleFlows",
    methods: ["GET"], requirements: { id: "\\d+" }, effect: "read", right_kind: "use", description: "Flows a ticket can start",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" }, pii: false }], pii_fields: [], callable: true,
  },
  {
    operation: "workflow.startFlow", module: "workflow", path: "/Nextool/workflow/Ticket/{id}/Flow",
    methods: ["POST"], requirements: { id: "\\d+" }, effect: "write", right_kind: "use", description: "Start a flow",
    parameters: [
      { name: "id", in: "path", required: true, schema: { type: "integer" }, pii: false },
      { name: "flows_id", in: "body", required: false, schema: { type: "integer", "x-pii": false }, pii: false },
    ],
    pii_fields: [], callable: true,
  },
  {
    operation: "smartnotify.updateAnnouncement", module: "smartnotify", path: "/Nextool/smartnotify/Announcement/{id}",
    methods: ["PUT"], requirements: { id: "\\d+" }, effect: "write", right_kind: "admin", parameters: [], pii_fields: [], callable: true,
  },
  {
    operation: "smartnotify.deleteAnnouncement", module: "smartnotify", path: "/Nextool/smartnotify/Announcement/{id}",
    methods: ["DELETE"], requirements: { id: "\\d+" }, effect: "write", right_kind: "admin", parameters: [], pii_fields: [], callable: true,
  },
  {
    operation: "mydashboard.deleteDashboard", module: "mydashboard", path: "/Nextool/mydashboard/Dashboard/{key}",
    methods: ["DELETE"], requirements: [], effect: "write", right_kind: "use", parameters: [], pii_fields: [], callable: true,
  },
  {
    operation: "glpisync.syncTicket", module: "glpisync", path: "/Nextool/glpisync/Ticket/{id}/Sync",
    methods: ["POST"], requirements: { id: "\\d+" }, effect: "write", right_kind: "use", parameters: [], pii_fields: [], callable: false,
  },
];

/** A GLPI 11 with the NexTool base serving /Nextool/Contract (or not, with contract: false). */
function glpi(opts: { contract?: boolean } = {}) {
  const calls: { method: string; path: string; query: string; body: unknown }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname, query: u.search, body });
    const path = u.pathname.replace(/^\/api\.php\/v[0-9.]+/, "");
    if (path === "/Nextool/Contract") {
      if (opts.contract === false) return new Response("", { status: 404 });
      const mod = u.searchParams.get("module");
      const all = u.searchParams.get("include_unavailable") === "1";
      return json({
        contract_version: 1,
        routes: ROUTES.filter((r) => (!mod || r.module === mod) && (all || r.callable)),
      });
    }
    if (path === "/Nextool/workflow/Ticket/7/EligibleFlows") return json([{ id: 3, name: "Onboarding" }]);
    if (path === "/Nextool/workflow/Ticket/7/Flow" && method === "POST") return json({ id: 55, flows_id: body?.flows_id });
    if (path === "/Nextool/smartnotify/Announcement/4" && method === "PUT") return json({ id: 4 });
    if (path === "/Nextool/smartnotify/Announcement/4" && method === "DELETE") return new Response(null, { status: 204 });
    if (path === "/Nextool/mydashboard/Dashboard/abc" && method === "DELETE") return new Response(null, { status: 204 });
    return json({ status: "ERROR", title: `unexpected ${method} ${path}` }, 404);
  };
  return { fetchImpl, calls };
}

async function connect(
  fetchImpl: FetchImpl,
  o: { toolsets?: string[]; allowDelete?: boolean; readOnly?: boolean; url?: string } = {},
) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `nextool-${process.pid}-${n}`,
    v2: { url: o.url ?? "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `nextool-${n}` },
    toolsets: o.toolsets ?? ["core"],
    policy: { allowDelete: o.allowDelete ?? false, readOnly: o.readOnly ?? false },
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "nextool", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };
const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args }) as Promise<Res>;

describe("NexTool module routes", () => {
  it("presets: core lists, reads and runs everyday actions; deletes in nextool; module configuration only in admin", () => {
    const core = TOOLSETS.core.tools;
    for (const t of ["glpi_v2_list_nextool_routes", "glpi_v2_get_nextool_data", "glpi_v2_run_nextool_action"]) assert.ok(core.includes(t), t);
    for (const t of ["glpi_v2_delete_nextool_item", "glpi_v2_run_nextool_admin_action", "glpi_v2_delete_nextool_admin_item"]) {
      assert.ok(!core.includes(t), t);
    }
    assert.ok(TOOLSETS.nextool.tools.includes("glpi_v2_delete_nextool_item"));
    assert.ok(!TOOLSETS.nextool.tools.some((t) => t.includes("_admin_")));
    for (const t of ["glpi_v2_run_nextool_admin_action", "glpi_v2_delete_nextool_admin_item"]) {
      assert.ok(ADMIN_WRITE_TOOLS.includes(t), t);
      assert.ok(TOOLSETS.admin.tools.includes(t), t);
    }
  });

  it("annotations follow what each tool does", async () => {
    const client = await connect(glpi().fetchImpl, { toolsets: ["nextool", "admin"] });
    const tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t]));
    await client.close();
    assert.equal(tools.glpi_v2_list_nextool_routes.annotations?.readOnlyHint, true);
    assert.equal(tools.glpi_v2_get_nextool_data.annotations?.readOnlyHint, true);
    assert.equal(tools.glpi_v2_run_nextool_action.annotations?.readOnlyHint, false);
    assert.equal(tools.glpi_v2_delete_nextool_item.annotations?.destructiveHint, true);
    assert.equal(tools.glpi_v2_delete_nextool_admin_item.annotations?.destructiveHint, true);
    assert.ok("reason" in ((tools.glpi_v2_delete_nextool_item.inputSchema as { properties?: object }).properties ?? {}));
  });

  it("lists a summary per module, then a module's routes in full, on API 2.3", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl, { url: "https://glpi.example.com/api.php/v2.2" });
    const sum = await call(client, "glpi_v2_list_nextool_routes", {});
    assert.ok(!sum.isError, sum.content[0].text);
    const mods = sum.structuredContent?.modules as { module: string; routes: Record<string, unknown>[] }[];
    assert.deepEqual(mods.map((m) => m.module), ["workflow", "smartnotify", "mydashboard"]);
    assert.equal(mods[0].routes[0].parameters, undefined, "the summary has no parameters");
    assert.equal(sum.structuredContent?.total, 5, "routes the user cannot call stay out by default");

    const full = await call(client, "glpi_v2_list_nextool_routes", { module: "workflow" });
    const routes = full.structuredContent?.routes as { parameters: Record<string, unknown>[] }[];
    assert.equal(routes.length, 2);
    assert.equal((routes[1].parameters[1].schema as Record<string, unknown>)["x-pii"], undefined);
    await client.close();
    const contractCalls = g.calls.filter((c) => c.path.endsWith("/Nextool/Contract"));
    assert.ok(contractCalls.every((c) => c.path === "/api.php/v2/Nextool/Contract"), "a v2.2 pin is lifted to 2.3");
    assert.match(contractCalls[1].query, /module=workflow/);
  });

  it("a GLPI without the catalogue gets an explanation, not a bare 404", async () => {
    const client = await connect(glpi({ contract: false }).fetchImpl);
    const r = await call(client, "glpi_v2_list_nextool_routes", {});
    await client.close();
    assert.ok(r.isError);
    assert.match(r.content[0].text, /does not serve the NexTool module route catalogue/);
  });

  it("reads a route with query parameters; refuses a path that is not a NexTool route", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const r = await call(client, "glpi_v2_get_nextool_data", { path: "/Nextool/workflow/Ticket/7/EligibleFlows", query: { all: true, ids: [1, 2] } });
    assert.ok(!r.isError, r.content[0].text);
    assert.deepEqual(r.structuredContent?.data, [{ id: 3, name: "Onboarding" }]);
    assert.equal(g.calls.at(-1)?.query, "?all=1&ids=1%2C2");
    for (const bad of ["/Nextool/workflow/../../Ticket", "/Administration/User", "/Nextool/workflow/Ticket/7?x=1", "https://evil.example/Nextool/a"]) {
      const before = g.calls.length;
      const e = await call(client, "glpi_v2_get_nextool_data", { path: bad });
      assert.ok(e.isError, bad);
      assert.match(e.content[0].text, /is not a NexTool module route/, bad);
      assert.equal(g.calls.length, before, `${bad} must not reach GLPI`);
    }
    await client.close();
  });

  it("runs an everyday action after finding it in the catalogue", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const r = await call(client, "glpi_v2_run_nextool_action", { method: "POST", path: "/Nextool/workflow/Ticket/7/Flow", body: { flows_id: 3 } });
    await client.close();
    assert.ok(!r.isError, r.content[0].text);
    assert.equal(r.structuredContent?.operation, "workflow.startFlow");
    assert.deepEqual(r.structuredContent?.result, { id: 55, flows_id: 3 });
    const post = g.calls.find((c) => c.method === "POST");
    assert.deepEqual(post?.body, { flows_id: 3 });
    assert.match(g.calls[0].query, /module=workflow/);
    assert.match(g.calls[0].query, /include_unavailable=1/);
  });

  it("refuses, before any write reaches GLPI: admin route, wrong method, read route, unknown route, route not callable", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ method: "PUT", path: "/Nextool/smartnotify/Announcement/4", body: {} }, /administration route.*glpi_v2_run_nextool_admin_action/],
      [{ method: "PUT", path: "/Nextool/workflow/Ticket/7/Flow" }, /does not accept PUT; it accepts POST/],
      [{ method: "POST", path: "/Nextool/workflow/Ticket/7/EligibleFlows" }, /does not accept POST/],
      [{ method: "POST", path: "/Nextool/workflow/Ticket/abc/Flow" }, /No NexTool route matches/],
      [{ method: "POST", path: "/Nextool/glpisync/Ticket/7/Sync" }, /cannot call POST .* now/],
    ];
    for (const [args, re] of cases) {
      const r = await call(client, "glpi_v2_run_nextool_action", args);
      assert.ok(r.isError, JSON.stringify(args));
      assert.match(r.content[0].text, re);
    }
    await client.close();
    assert.ok(g.calls.every((c) => c.method === "GET"), "only catalogue reads went out");
  });

  it("module configuration goes through the admin tools; deletes need the policy and a reason", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl, { toolsets: ["nextool", "admin"], allowDelete: true });
    const put = await call(client, "glpi_v2_run_nextool_admin_action", { method: "PUT", path: "/Nextool/smartnotify/Announcement/4", body: { name: "x" } });
    assert.ok(!put.isError, put.content[0].text);
    const wrongKind = await call(client, "glpi_v2_run_nextool_admin_action", { method: "POST", path: "/Nextool/workflow/Ticket/7/Flow" });
    assert.match(wrongKind.content[0].text, /everyday work.*glpi_v2_run_nextool_action/);
    const del = await call(client, "glpi_v2_delete_nextool_item", { path: "/Nextool/mydashboard/Dashboard/abc", reason: "user asked to remove it" });
    assert.ok(!del.isError, del.content[0].text);
    assert.equal(del.structuredContent?.done, true);
    const delAdmin = await call(client, "glpi_v2_delete_nextool_item", { path: "/Nextool/smartnotify/Announcement/4", reason: "user asked to remove it" });
    assert.match(delAdmin.content[0].text, /glpi_v2_delete_nextool_admin_item/);
    await client.close();

    const locked = await connect(glpi().fetchImpl, { toolsets: ["nextool"] });
    const blocked = await call(locked, "glpi_v2_delete_nextool_item", { path: "/Nextool/mydashboard/Dashboard/abc", reason: "user asked to remove it" });
    await locked.close();
    assert.ok(blocked.isError);
  });

  it("read-only connections still list and read, and never run an action", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl, { readOnly: true });
    assert.ok(!(await call(client, "glpi_v2_list_nextool_routes", {})).isError);
    const r = await call(client, "glpi_v2_run_nextool_action", { method: "POST", path: "/Nextool/workflow/Ticket/7/Flow" });
    await client.close();
    assert.ok(r.isError);
    assert.ok(!g.calls.some((c) => c.method === "POST"));
  });

  it("route templates match with their requirements", () => {
    assert.ok(matchesTemplate("/Nextool/a/Ticket/{id}/Card", { id: "\\d+" }, "/Nextool/a/Ticket/12/Card"));
    assert.ok(!matchesTemplate("/Nextool/a/Ticket/{id}/Card", { id: "\\d+" }, "/Nextool/a/Ticket/x/Card"));
    assert.ok(matchesTemplate("/Nextool/a/Dashboard/{key}", [], "/Nextool/a/Dashboard/my-key"));
    assert.ok(!matchesTemplate("/Nextool/a/Dashboard/{key}", [], "/Nextool/a/Dashboard/my/key"));
  });

  it("instructions point to the catalogue when the tools are there", () => {
    const text = buildInstructions(["glpi_v2_list_nextool_routes", "glpi_v2_get_nextool_data", "glpi_v2_run_nextool_action"], { v1: false, v2: true });
    assert.match(text, /glpi_v2_list_nextool_routes/);
    assert.match(text, /glpi_v2_get_nextool_data or glpi_v2_run_nextool_action/);
    assert.doesNotMatch(buildInstructions(["glpi_v2_get_ticket"], { v1: false, v2: true }), /nextool/);
  });
});

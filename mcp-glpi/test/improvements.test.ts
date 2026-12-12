/**
 * Capabilities added after the review of every tool (2026-12-11): people and links of tickets, changes and
 * problems; my groups' tickets; status on changes and problems; text search on listings; switching the active
 * profile; uploading a file; the documents of an item; totals and more fields on API v2.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";

let seq = 0;
type Seen = { method: string; path: string; search: string; body: any; form?: FormData };
type Route = (method: string, path: string, search: string, body: any) => Response | undefined;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

async function connect(mode: "v1" | "v2", route: Route, extra: Record<string, unknown> = {}) {
  const seen: Seen[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const raw = init?.body as unknown;
    const form = raw instanceof FormData ? raw : undefined;
    const body = form ? undefined : raw ? JSON.parse(String(raw)) : undefined;
    seen.push({ method, path: u.pathname, search: decodeURIComponent(u.search), body, form });
    if (u.pathname.endsWith("/initSession")) return json({ session_token: "s1" });
    if (u.pathname.endsWith("/getFullSession")) return json({ session: { glpilanguage: "en_GB", glpiID: 7 } });
    return route(method, u.pathname, decodeURIComponent(u.search), body)
      ?? json({ status: "ERROR", title: `unexpected ${method} ${u.pathname}` }, 404);
  };
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `imp-${process.pid}-${n}`,
    ...(mode === "v1"
      ? { v1: { url: "https://glpi.example.com", userToken: `u-${n}` } }
      : { v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `imp-${n}` } }),
    ...extra,
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "improvements", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { call, seen, close: () => client.close() };
}

const out = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);

describe("people and links of tickets, changes and problems (v1)", () => {
  it("assigns a group to a change, lists its people with names, removes one", async () => {
    const c = await connect("v1", (m, p, q) => {
      if (m === "POST") return json({ id: 31, message: "" }, 201);
      if (m === "DELETE") return json([{ 31: true, message: "" }]);
      if (p.endsWith("/Change_User") && /changes_id\]=\^12\$/.test(q)) return json([{ id: 5, changes_id: 12, users_id: 7, type: 1 }]);
      if (p.endsWith("/Change_Group") && /changes_id\]=\^12\$/.test(q)) return json([{ id: 31, changes_id: 12, groups_id: 3, type: 2 }]);
      if (p.endsWith("/Change_Supplier")) return json([]);
      if (/\/User\/7$/.test(p)) return json({ id: 7, firstname: "Ana", realname: "Lima" });
      if (/\/Group\/3$/.test(p)) return json({ id: 3, completename: "N2" });
      return undefined;
    }, { policy: { allowDelete: true } });
    await c.call("glpi_add_itil_actor", { itemtype: "Change", itemId: 12, actor: "group", actorId: 3, role: "assigned" });
    const post = c.seen.find((s) => s.method === "POST")!;
    assert.equal(post.path, "/apirest.php/Change_Group");
    assert.deepEqual(post.body, { input: { changes_id: 12, groups_id: 3, type: 2 } });
    const list = out(await c.call("glpi_list_itil_actors", { itemtype: "Change", itemId: 12 }));
    assert.deepEqual(list.data.map((r: any) => [r.actor, r.id, r.role, r.name]), [["user", 7, "requester", "Ana Lima"], ["group", 3, "assigned", "N2"]]);
    await c.call("glpi_delete_itil_actor", { itemtype: "Change", actor: "group", linkId: 31, reason: "wrong group was set" });
    assert.equal(c.seen.find((s) => s.method === "DELETE")!.path, "/apirest.php/Change_Group/31");
    const sup = await c.call("glpi_add_itil_actor", { itemtype: "Problem", itemId: 1, actor: "supplier", actorId: 2, role: "observer" });
    assert.equal(sup.isError, true);
    await c.close();
  });

  it("links a ticket to a problem on GLPI's own class and field order; ticket relations read from each side", async () => {
    const c = await connect("v1", (m, p, q) => {
      if (m === "POST") return json({ id: 9, message: "" }, 201);
      if (p.endsWith("/Ticket_Ticket") && /tickets_id_1\]=\^5\$/.test(q)) return json([{ id: 1, tickets_id_1: 5, tickets_id_2: 8, link: 3 }]);
      if (p.endsWith("/Ticket_Ticket") && /tickets_id_2\]=\^5\$/.test(q)) return json([{ id: 2, tickets_id_1: 4, tickets_id_2: 5, link: 3 }]);
      if (p.endsWith("/Problem_Ticket")) return json([{ id: 3, problems_id: 12, tickets_id: 5 }]);
      if (p.endsWith("/Change_Ticket")) return json([]);
      if (/\/(Ticket|Problem)\/\d+$/.test(p)) return json({ id: 1, name: "x" });
      return undefined;
    });
    await c.call("glpi_add_itil_link", { itemtype: "Ticket", itemId: 5, other_itemtype: "Problem", other_id: 12 });
    const post = c.seen.find((s) => s.method === "POST")!;
    assert.equal(post.path, "/apirest.php/Problem_Ticket");
    assert.deepEqual(post.body, { input: { problems_id: 12, tickets_id: 5 } });
    const bad = await c.call("glpi_add_itil_link", { itemtype: "Ticket", itemId: 5, other_itemtype: "Problem", other_id: 12, relation: "child_of" });
    assert.equal(bad.isError, true);
    const links = out(await c.call("glpi_list_itil_links", { itemtype: "Ticket", itemId: 5 }));
    const rel = links.data.filter((l: any) => l.link_itemtype === "Ticket_Ticket").map((l: any) => [l.id, l.relation]);
    assert.deepEqual(rel, [[8, "child_of"], [4, "parent_of"]]);
    assert.ok(links.data.some((l: any) => l.link_itemtype === "Problem_Ticket" && l.itemtype === "Problem" && l.id === 12));
    await c.close();
  });
});

describe("listings (v1)", () => {
  it("my groups' queue: assigned_group searches GLPI's mygroups", async () => {
    const c = await connect("v1", (m, p) => (p.includes("/search/Ticket") ? json({ totalcount: 0, data: [] }) : undefined));
    const r = await c.call("glpi_list_my_tickets", { role: "assigned_group" });
    assert.equal(r.isError, undefined, r.content[0]?.text);
    assert.match(c.seen.find((s) => s.path.includes("/search/Ticket"))!.search, /criteria\[0\]\[field\]=8&criteria\[0\]\[searchtype\]=equals&criteria\[0\]\[value\]=mygroups/);
    await c.close();
  });

  it("changes by status go through the search, with the total", async () => {
    const c = await connect("v1", (m, p) =>
      p.includes("/search/Change")
        ? json({ totalcount: 31, data: [{ 2: 4, 1: "Upgrade", 12: 9, 3: 3, 15: "2026-12-01", 19: "2026-12-02", 7: "Infra", 80: "Root" }] })
        : undefined);
    const r = out(await c.call("glpi_list_changes", { status: "open" }));
    assert.equal(r.total, 31);
    assert.equal(r.data[0].id, 4);
    assert.equal(r.data[0].status_name, "Evaluation");
    assert.match(c.seen.find((s) => s.path.includes("/search/Change"))!.search, /value\]=notold/);
    await c.close();
  });

  it("text search and order on plain listings; the documents of a ticket", async () => {
    const c = await connect("v1", () => json([]));
    await c.call("glpi_list_knowbase_items", { search: "VPN", sort: "date_mod", order: "desc" });
    assert.match(c.seen.at(-1)!.search, /searchText\[name\]=VPN&sort=date_mod&order=DESC/);
    await c.call("glpi_list_groups", { search: "N2" });
    assert.match(c.seen.at(-1)!.search, /searchText\[completename\]=N2/);
    await c.call("glpi_list_document_items", { itemtype: "Ticket", items_id: 44 });
    assert.equal(c.seen.at(-1)!.path, "/apirest.php/Ticket/44/Document_Item");
    await c.close();
  });
});

describe("session and documents (v1)", () => {
  it("switches the active profile", async () => {
    const c = await connect("v1", (m, p) => (p.endsWith("/changeActiveProfile") ? json(true) : undefined));
    await c.call("glpi_change_active_profile", { profileId: 6 });
    assert.deepEqual(c.seen.find((s) => s.path.endsWith("/changeActiveProfile"))!.body, { profiles_id: 6 });
    await c.close();
  });

  it("uploads a file as a document attached to a ticket (multipart uploadManifest)", async () => {
    const c = await connect("v1", (m, p) => (m === "POST" && p.endsWith("/Document") ? json({ id: 70, message: "" }, 201) : undefined));
    const r = await c.call("glpi_add_document", {
      filename: "erro.txt", content_base64: Buffer.from("hello").toString("base64"), mime_type: "text/plain", itemtype: "Ticket", items_id: 44,
    });
    assert.equal(r.isError, undefined, r.content[0]?.text);
    const form = c.seen.find((s) => s.method === "POST" && s.path.endsWith("/Document"))!.form!;
    assert.deepEqual(JSON.parse(String(form.get("uploadManifest"))), {
      input: { name: "erro.txt", _filename: ["erro.txt"], itemtype: "Ticket", items_id: 44 },
    });
    const file = form.get("filename[0]") as File;
    assert.equal(await file.text(), "hello");
    const bad = await c.call("glpi_add_document", { filename: "x.txt", content_base64: "%%%" });
    assert.equal(bad.isError, true);
    await c.close();
  });
});

describe("API v2", () => {
  it("listings carry GLPI's total from Content-Range", async () => {
    const c = await connect("v2", (m, p) =>
      p.endsWith("/Administration/User") ? json([{ id: 1 }, { id: 2 }], 200, { "Content-Range": "0-1/57" }) : undefined);
    const r = out(await c.call("glpi_v2_list_users", { limit: 2 }));
    assert.equal(r.total, 57);
    assert.equal(r.data.length, 2);
    await c.close();
  });

  it("entity contact fields and v1 date / SLA names are sent", async () => {
    const c = await connect("v2", (m) => (m === "POST" || m === "PATCH" ? json({ id: 9 }, 201) : json({ id: 9, team: [] })));
    await c.call("glpi_v2_create_entity", { input: { name: "Filial", phone: "+55 11 1234", email: "ti@filial.example", town: "Campinas" } });
    const ent = c.seen.find((s) => s.path.endsWith("/Administration/Entity"))!.body;
    assert.deepEqual(ent, { name: "Filial", comment: "", city: "Campinas", phone: "+55 11 1234", email: "ti@filial.example" });
    await c.call("glpi_v2_update_ticket", { ticketId: 9, input: { time_to_resolve: "2026-12-20 18:00:00", slas_id_ttr: 2 } });
    const patch = c.seen.find((s) => s.method === "PATCH")!.body;
    assert.deepEqual(patch, { resolution_date: "2026-12-20 18:00:00", sla_ttr: 2 });
    await c.close();
  });

  it("a v2-only connection lists the people of a change and explains links", async () => {
    const c = await connect("v2", (m, p) =>
      /\/Assistance\/Change\/3$/.test(p) ? json({ id: 3, team: [{ type: "Group", id: 4, role: "assigned", name: "CAB" }] }) : undefined,
      { v1Compat: true });
    const r = out(await c.call("glpi_list_itil_actors", { itemtype: "Change", itemId: 3 }));
    assert.deepEqual(r.data, [{ actor: "group", id: 4, role: "assigned", name: "CAB" }]);
    const l = await c.call("glpi_add_itil_link", { itemtype: "Ticket", itemId: 1, other_itemtype: "Problem", other_id: 2 });
    assert.equal(l.isError, true);
    assert.match(l.content[0].text, /not reachable through this connection/);
    await c.close();
  });
});

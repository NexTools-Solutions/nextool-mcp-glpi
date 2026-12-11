/**
 * Fixes from the review of every tool (2026-12-11): real failures of the hosted service (400 on pages past the end,
 * on criteria and on knowledge base categories, 403 on dropdowns, 500 on API v2 timeline writes) and what a check of
 * GLPI 10, 11 and 12 showed (rules on GLPI 10, approval status 10, wrong v2 routes and property names).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { statusCodes, statusCriterion } from "../src/ticket-lists.js";
import { checkCriteria } from "../src/glpi-client.js";

let seq = 0;
type Seen = { method: string; path: string; search: string; body: any };
type Route = (method: string, path: string, search: string, body: any) => Response | undefined;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

async function connect(mode: "v1" | "v2", route: Route, extra: Record<string, unknown> = {}) {
  const seen: Seen[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, path: u.pathname, search: decodeURIComponent(u.search), body });
    if (u.pathname.endsWith("/initSession")) return json({ session_token: "s1" });
    if (u.pathname.endsWith("/getFullSession")) return json({ session: { glpilanguage: "en_GB" } });
    return route(method, u.pathname, decodeURIComponent(u.search), body)
      ?? json({ status: "ERROR", title: `unexpected ${method} ${u.pathname}` }, 404);
  };
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `fix-${process.pid}-${n}`,
    ...(mode === "v1"
      ? { v1: { url: "https://glpi.example.com", userToken: `u-${n}` } }
      : { v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `fix-${n}` } }),
    ...extra,
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "fixes", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const tools = async () => (await client.listTools()).tools as Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
  return { call, tools, seen, close: () => client.close() };
}

describe("API v1 listings and errors", () => {
  it("a page past the end is an empty page, not a 400; GLPI's code stays in other errors", async () => {
    const c = await connect("v1", (m, p) => {
      if (p.endsWith("/KnowbaseItemCategory")) return json(["ERROR_RANGE_EXCEED_TOTAL", "Provided range exceed total count of data: 21"], 400);
      if (p.endsWith("/Location/9")) return json(["ERROR_ITEM_NOT_FOUND", "Item not found"], 404);
      return undefined;
    });
    const page = await c.call("glpi_list_knowbase_categories", { range: "500-549" });
    assert.equal(page.isError, undefined, page.content[0].text);
    assert.match(page.content[0].text, /"data": \[\]/);
    const nf = await c.call("glpi_get_location", { locationId: 9 });
    assert.match(nf.content[0].text, /Item not found \[ERROR_ITEM_NOT_FOUND\]/);
    const bad = await c.call("glpi_list_locations", { range: "0..49" });
    assert.equal(bad.isError, true);
    await c.close();
  });

  it("knowledge base categories on GLPI 12 (class removed) are explained", async () => {
    const c = await connect("v1", (m, p) =>
      p.includes("/KnowbaseItemCategory") ? json(["ERROR_RESOURCE_NOT_FOUND_NOR_COMMONDBTM", "resource not found"], 400) : undefined);
    const r = await c.call("glpi_list_knowbase_categories", {});
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /GLPI 12 replaced them with parent articles/);
    await c.close();
  });

  it("rules: GLPI 10 cannot list /RuleTicket, /Rule filtered on sub_type is used", async () => {
    const c = await connect("v1", (m, p) => {
      if (p.endsWith("/RuleTicket")) return json(["ERROR_FIELD_NOT_FOUND", "Field sub_type is not valid for RuleTicket"], 400);
      if (p.endsWith("/Rule")) return json([{ id: 77, sub_type: "RuleTicket", name: "r" }]);
      return undefined;
    });
    const r = await c.call("glpi_list_rules", {});
    assert.equal(r.isError, undefined, r.content[0]?.text);
    assert.match(r.content[0].text, /"id": 77/);
    assert.ok(c.seen.some((s) => s.path.endsWith("/Rule") && /searchText\[sub_type\]=\^RuleTicket\$/.test(s.search)));
    await c.close();
  });

  it("rule criteria of one rule are filtered by GLPI, not cut from a first page", async () => {
    const c = await connect("v1", (m, p) => (p.endsWith("/RuleCriteria") ? json([{ id: 1, rules_id: 3909 }]) : undefined));
    await c.call("glpi_list_rule_criteria", { rules_id: 3909 });
    assert.match(c.seen.find((s) => s.path.endsWith("/RuleCriteria"))!.search, /searchText\[rules_id\]=\^3909\$/);
    await c.close();
  });

  it("search criteria are checked before GLPI answers a bare 400", () => {
    assert.throws(() => checkCriteria([{ field: "name", searchtype: "contains", value: "x" }]), /numeric search option ID/);
    assert.throws(() => checkCriteria([{ field: 1, value: "x" }]), /searchtype is required/);
    assert.throws(() => checkCriteria([{ field: 1, searchtype: "contains" }]), /value is required/);
    assert.throws(() => checkCriteria([{ criteria: [{ field: 12, searchtype: "equals", value: 1 }] }, { link: "XOR", field: 1, searchtype: "contains", value: "" }]), /link must be/);
    checkCriteria([{ field: "12", searchtype: "equals", value: "notold" }, { link: "AND", criteria: [{ field: 4, searchtype: "equals", value: 5 }] }]);
  });

  it("dropdowns the profile cannot read: the 403 says which right and what still works", async () => {
    const c = await connect("v1", (m, p) => (p.endsWith("/ITILCategory") ? json(["ERROR_RIGHT_MISSING", "You don't have permission"], 403) : undefined));
    const r = await c.call("glpi_list_itil_categories", {});
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /READ on \\?"ITIL categories/);
    await c.close();
  });
});

describe("tickets and approvals on API v1", () => {
  it("open includes 10 (Approval, GLPI 11+) and approval filters it alone", () => {
    assert.deepEqual(statusCodes(["open"]), [1, 2, 3, 4, 10]);
    assert.deepEqual(statusCriterion(["open"]), { field: 12, searchtype: "equals", value: "notold" });
    assert.deepEqual(statusCriterion(["approval"]), { field: 12, searchtype: "equals", value: 10 });
  });

  it("answering an approval sends GLPI's integer status; refusing needs the reason", async () => {
    const c = await connect("v1", (m, p) => (m === "PUT" ? json([{ "3": true, message: "" }]) : undefined));
    const first = await c.call("glpi_update_ticket_validation", { validationId: 3, answer: "approve" });
    assert.equal(first.isError, undefined, first.content[0]?.text);
    assert.deepEqual(c.seen.find((s) => s.method === "PUT")!.body, { input: { status: 3 } });
    const refuse = await c.call("glpi_update_ticket_validation", { validationId: 3, answer: "refuse" });
    assert.equal(refuse.isError, true);
    await c.call("glpi_update_ticket_validation", { validationId: 3, input: { status: "refused", comment_validation: "No budget" } });
    assert.deepEqual(c.seen.filter((s) => s.method === "PUT")[1].body, { input: { status: 4, comment_validation: "No budget" } });
    await c.close();
  });

  it("a category the profile cannot read is named through a visible ticket (add_keys_names)", async () => {
    const c = await connect("v1", (m, p, q) => {
      if (/\/Ticket\/5$/.test(p)) return json({ id: 5, name: "T", itilcategories_id: 7, status: 2 });
      if (/\/ITILCategory\/7$/.test(p)) return json(["ERROR_RIGHT_MISSING", "no"], 403);
      if (p.endsWith("/Ticket") && /searchText\[itilcategories_id\]=\^7\$/.test(q)) {
        return json([{ id: 1, _keys_names: { itilcategories_id: "Network > Wi-Fi" } }]);
      }
      if (p.includes("/Ticket/5/")) return json([]);
      return undefined;
    });
    const r = await c.call("glpi_get_ticket", { ticketId: 5 });
    assert.match(r.content[0].text, /"category_name": "Network > Wi-Fi"/);
    await c.close();
  });

  it("a change's timeline includes its approvals (ChangeValidation)", async () => {
    const c = await connect("v1", (m, p) => {
      if (p.endsWith("/Change/4/ChangeValidation")) return json([{ id: 1, users_id: 2, itemtype_target: "Group", items_id_target: 9, status: 2, submission_date: "2026-12-01 10:00:00" }]);
      if (p.startsWith("/apirest.php/Change/4/")) return json([]);
      if (/\/Group\/9$/.test(p)) return json({ id: 9, name: "CAB" });
      if (/\/User\/2$/.test(p)) return json({ id: 2, name: "glpi" });
      return undefined;
    });
    const r = await c.call("glpi_list_timeline", { itemtype: "Change", itemId: 4 });
    assert.equal(r.isError, undefined, r.content[0]?.text);
    assert.match(r.content[0].text, /"validator_name": "CAB"/);
    await c.close();
  });

  it("users_id (author) on glpi_add_followup only where the administration tools are enabled", async () => {
    const route: Route = (m) => (m === "POST" ? json({ id: 1, message: "" }, 201) : undefined);
    const plain = await connect("v1", route, { toolsets: ["tickets"] });
    const t1 = (await plain.tools()).find((t) => t.name === "glpi_add_followup")!;
    assert.equal("users_id" in (t1.inputSchema.properties ?? {}), false);
    await plain.call("glpi_add_followup", { ticketId: 1, content: "x", users_id: 9 });
    assert.equal(plain.seen.find((s) => s.method === "POST")!.body.input.users_id, undefined);
    await plain.close();
    const admin = await connect("v1", route);
    const t2 = (await admin.tools()).find((t) => t.name === "glpi_add_followup")!;
    assert.equal("users_id" in (t2.inputSchema.properties ?? {}), true);
    await admin.call("glpi_add_followup", { ticketId: 1, content: "x", users_id: 9 });
    assert.equal(admin.seen.find((s) => s.method === "POST")!.body.input.users_id, 9);
    await admin.close();
  });
});

describe("API v2 fixes", () => {
  it("removing a team member sends type, id and role in the body of DELETE .../TeamMember", async () => {
    const c = await connect("v2", (m, p) => (m === "DELETE" && p.endsWith("/Assistance/Ticket/5/TeamMember") ? json(null) : undefined), { policy: { allowDelete: true } });
    const r = await c.call("glpi_v2_remove_team_member", { itemtype: "Ticket", itemId: 5, input: { type: "User", id: 7, role: "assigned" }, reason: "wrong technician set" });
    assert.equal(r.isError, undefined, r.content[0]?.text);
    assert.deepEqual(c.seen.find((s) => s.method === "DELETE")!.body, { type: "User", id: 7, role: "assigned" });
    await c.close();
  });

  it("v1 names converted: user name -> username, article answer -> content, collection RuleTicket -> Ticket", async () => {
    const c = await connect("v2", (m, p) => (m === "POST" ? json({ id: 3 }, 201) : m === "GET" && p.includes("/Rule/Collection/Ticket/Rule") ? json([]) : undefined));
    await c.call("glpi_v2_create_user", { input: { name: "jdoe", realname: "Doe" } });
    await c.call("glpi_v2_create_kb_article", { input: { name: "How to", answer: "<p>Steps</p>" } });
    const posts = c.seen.filter((s) => s.method === "POST");
    assert.deepEqual(posts[0].body, { realname: "Doe", username: "jdoe" });
    assert.deepEqual(posts[1].body, { name: "How to", content: "<p>Steps</p>" });
    const rules = await c.call("glpi_v2_list_rules", { collection: "RuleTicket" });
    assert.equal(rules.isError, undefined, rules.content[0]?.text);
    await c.close();
  });

  it("problems have no approvals: refused before any request", async () => {
    const c = await connect("v2", () => undefined);
    const r = await c.call("glpi_v2_add_validation", { itemtype: "Problem", itemId: 1, input: { requested_approver_type: "User", requested_approver_id: 2 } });
    assert.equal(r.isError, true);
    assert.equal(c.seen.filter((s) => s.method === "POST" && !s.path.includes("token")).length, 0);
    await c.close();
  });

  it("task values GLPI would turn into a 500 are refused with the reason, nothing sent", async () => {
    const c = await connect("v2", (m) => (m === "POST" ? json({ id: 1 }, 201) : undefined));
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ content: "x", planned_begin: "amanha 14h", planned_end: "2026-12-12 15:00:00" }, /planned_begin must be a date/],
      [{ content: "x", planned_begin: "2026-12-12 15:00", planned_end: "2026-12-12 14:00" }, /after planned_begin/],
      [{ content: "x", user_tech: "joao" }, /user_tech must be a numeric GLPI ID/],
      [{ content: "x", state: "done" }, /state must be 0/],
      [{ content: "x", duration: "1h" }, /whole number of seconds/],
      [{ content: "x", user: 9 }, /author is always the connected user/],
    ];
    for (const [input, re] of cases) {
      const r = await c.call("glpi_v2_add_task", { itemtype: "Ticket", itemId: 5, input });
      assert.equal(r.isError, true, JSON.stringify(input));
      assert.match(r.content[0].text, re);
    }
    assert.equal(c.seen.filter((s) => s.method === "POST" && s.path.includes("Timeline")).length, 0);
    const ok = await c.call("glpi_v2_add_task", {
      itemtype: "Ticket", itemId: 5, input: { content: "x", user_tech: "#5", state: "1", planned_begin: "2026-12-12T14:00", duration: 1800 },
    });
    assert.equal(ok.isError, undefined, ok.content[0]?.text);
    assert.deepEqual(c.seen.find((s) => s.method === "POST" && s.path.includes("Timeline"))!.body, {
      content: "x", user_tech: 5, state: 1, planned_begin: "2026-12-12 14:00:00", duration: 1800, planned_end: "2026-12-12 14:30:00",
    });
    await c.close();
  });

  it("the timeline comes oldest first, paged 25 by default", async () => {
    const entries = [
      { type: "Followup", item: { id: 1, date: "2026-12-03 10:00:00" } },
      { type: "Task", item: { id: 2, date: "2026-12-01 10:00:00" } },
      { type: "Solution", item: { id: 3, date_creation: "2026-12-02 10:00:00" } },
      ...Array.from({ length: 30 }, (_, i) => ({ type: "Followup", item: { id: 10 + i, date: `2026-12-1${i % 10} 0${i % 9}:00:00` } })),
    ];
    const c = await connect("v2", (m, p) => (p.endsWith("/Timeline") ? json(entries) : undefined));
    const r = await c.call("glpi_v2_list_timeline", { itemtype: "Ticket", itemId: 5 });
    const out = JSON.parse(r.content[0].text) as { data: Array<{ item: { id: number } }>; total: number };
    assert.deepEqual(out.data.slice(0, 3).map((e) => e.item.id), [2, 3, 1]);
    assert.equal(out.data.length, 25);
    assert.equal(out.total, 33);
    await c.close();
  });
});

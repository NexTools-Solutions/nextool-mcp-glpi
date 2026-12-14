/**
 * How glpi_v2_* report what GLPI refused or silently ignored.
 *
 * Seen on GLPI 11 (2026-12, client report "Erro HTTP 500 ao solucionar"): the HL API answers EVERY refused
 * create/update/delete with 500 "Failed to <action> item(s)" and the reason in additional_messages ("The item is
 * already solved...", "Mandatory fields are not filled."); the assistant only showed "HTTP 500". And a filter on a
 * field the item does not have (users have `username`, not `name`; `status==2` instead of `status.id==2`) is ignored
 * without an error: the answer was the unfiltered list.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { describeCrudRefusal, ignoredFilterProblem, rsqlProperties } from "../src/glpi-v2-client.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const refused = (action: string, messages: string[]) =>
  json({
    status: "ERROR",
    title: `Failed to ${action} item(s)`,
    detail: null,
    additional_messages: messages.map((message) => ({ priority: "error", message })),
  }, 500);

const USERS = [
  { id: 7, username: "maria.silva", firstname: "Maria", realname: "Silva", emails: [{ id: 1, email: "m@x.com" }], entity: null },
  { id: 8, username: "joao", firstname: "João", realname: "Souza", emails: [], entity: { id: 0, name: "Raiz" } },
];
const TICKETS = [{ id: 1, name: "Impressora", status: { id: 2, name: "Em atendimento" }, entity: { id: 0, name: "Raiz" } }];

function glpi() {
  const calls: { method: string; path: string; search: string }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    calls.push({ method, path: u.pathname, search: u.search });
    if (/\/Ticket\/525\/Timeline\/Solution$/.test(u.pathname)) {
      return refused("create", ["The item is already solved, did anyone pushed a solution before you?"]);
    }
    if (/\/Ticket\/526\/Timeline\/Solution$/.test(u.pathname)) return refused("create", ["Mandatory fields are not filled."]);
    if (/\/Assistance\/Ticket\/600$/.test(u.pathname) && method === "PATCH") return refused("update", []);
    if (/\/Assistance\/Ticket\/600$/.test(u.pathname)) return json({ id: 600, team: [] });
    if (u.pathname.endsWith("/Administration/User")) {
      return json(u.searchParams.get("filter") === "username=like=*zzz*" ? [] : USERS);
    }
    if (u.pathname.endsWith("/Assistance/Ticket")) {
      if (/^\(?team\.id==7\)?(;is_deleted==false)?$/.test(u.searchParams.get("filter") ?? "")) {
        return json({ status: "ERROR", title: "An error occurred while processing your request", detail: null }, 500);
      }
      return json(TICKETS);
    }
    return json({ title: "not found" }, 404);
  };
  return { calls, fetchImpl };
}

async function connect(fetchImpl: FetchImpl, v1Compat = false) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `v2-errors-${process.pid}-${n}`,
    v1Compat,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `v2-err-${n}` },
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "v2-errors", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = { isError?: boolean; content: { text: string }[] };
const call = async (client: Client, name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as Res;

describe("API v2 refusals (500 Failed to ... item(s))", () => {
  it("add_solution puts GLPI's reason first, says nothing was saved and is not retried", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = await call(client, "glpi_v2_add_solution", { itemtype: "Ticket", itemId: 525, input: { content: "ok" } });
    assert.equal(res.isError, true);
    const t = res.content[0].text;
    assert.match(t, /GLPI refused to create the item: \\"The item is already solved/);
    assert.match(t, /not a server failure; nothing was saved/);
    assert.match(t, /read its timeline instead of adding another one/);
    assert.doesNotMatch(t, /Internal Server Error/);
    assert.equal(g.calls.filter((c) => c.method === "POST").length, 1);
    await client.close();
  });

  it("mandatory fields get the hint to fill the parent's template fields; same text through the v1 name (v1Compat)", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl, true);
    const res = await call(client, "glpi_add_solution", { ticketId: 526, content: "ok" });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Mandatory fields are not filled\..*Fill the mandatory fields of the parent/s);
    await client.close();
  });

  it("an update refused without a reason is reported as such and the PATCH is sent once", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = await call(client, "glpi_v2_update_ticket", { ticketId: 600, input: { name: "x" } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /GLPI refused to update the item and gave no reason .*the item was not changed/);
    assert.equal(g.calls.filter((c) => c.method === "PATCH").length, 1);
    await client.close();
  });

  it("describeCrudRefusal ignores other answers and decodes the HTML GLPI escapes", () => {
    assert.equal(describeCrudRefusal(JSON.stringify({ status: "ERROR", title: "Not found" })), null);
    assert.equal(describeCrudRefusal("<html>"), null);
    const t = describeCrudRefusal(JSON.stringify({
      title: "Failed to delete item(s)",
      additional_messages: [{ priority: "error", message: "Can&#039;t <b>delete</b>" }],
    }));
    assert.match(t ?? "", /GLPI refused to delete the item: "Can't delete"/);
  });
});

describe("API v2 filters GLPI would ignore", () => {
  it("a field the users do not have (name) is refused with the valid fields, instead of listing everyone", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = await call(client, "glpi_v2_list_users", { filter: "name=like=*maria*" });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /filter not applied.*\\"name\\" is not a field of these items.*username/s);
    await client.close();
  });

  it("comparing a whole object (status==2) is refused; status.id==2, nested null objects and empty answers pass", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const bad = await call(client, "glpi_v2_list_tickets", { filter: "status==2" });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /\\"status\\" is an object: compare one of its fields instead \(e\.g\. \\"status\.id\\"\)/);
    for (const filter of ["status.id==2", "entity.id==0;name=like=*imp*"]) {
      const ok = await call(client, "glpi_v2_list_tickets", { filter });
      assert.equal(ok.isError, undefined, ok.content[0]?.text);
    }
    const users = await call(client, "glpi_v2_list_users", { filter: "entity.id==0,emails.email=like=*m*" });
    assert.equal(users.isError, undefined, users.content[0]?.text);
    const none = await call(client, "glpi_v2_list_users", { filter: "username=like=*zzz*" });
    assert.equal(none.isError, undefined, none.content[0]?.text);
    await client.close();
  });

  it("a GET with a filter that ends in a generic 500 says to simplify the filter", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = await call(client, "glpi_v2_list_tickets", { filter: "team.id==7" });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /simplify the filter/);
    await client.close();
  });

  it("rsqlProperties reads groups, OR/AND and skips quoted values", () => {
    assert.deepEqual(rsqlProperties('(name=like="a;b==c",serial==1);status.id=in=(1,2)'), ["name", "serial", "status.id"]);
    assert.equal(ignoredFilterProblem("x==1", []), null);
    assert.equal(ignoredFilterProblem("x==1", "nope"), null);
  });
});

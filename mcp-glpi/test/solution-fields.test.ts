/**
 * Solution type and solution template on every "add solution" tool (client question, 2026-12-11: the solution
 * could not be given its type). v1 sends solutiontypes_id and _solutiontemplates_id to GLPI, which renders the
 * template; API v2 has no template field, so the template is read and applied by the server.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";

let seq = 0;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TEMPLATES: Record<number, unknown> = {
  3: { id: 3, name: "Reset", content: "<p>Password reset.</p>", type: { id: 4, name: "Remote" } },
  7: { id: 7, name: "Variables", content: "<p>Ticket {{ ticket.id }} closed.</p>", type: { id: 2, name: "On site" } },
};

type Seen = { method: string; path: string; search: string; body: any };

async function connect(mode: "v1" | "v2" | "compat", deny?: RegExp) {
  const seen: Seen[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    seen.push({ method, path: u.pathname, search: u.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (u.pathname.endsWith("/initSession")) return json({ session_token: "s1" });
    if (deny?.test(u.pathname) && method === "GET") {
      return mode === "v1"
        ? json(["ERROR_RIGHT_MISSING", "You don't have permission to perform this action."], 403)
        : json({ status: "ERROR_RIGHT_MISSING", title: "You don't have permission to perform this action." }, 403);
    }
    if (u.pathname.endsWith("/ITILSolution") && method === "POST") return json({ id: 90, message: "" }, 201);
    if (/\/(SolutionType|SolutionTemplate)$/.test(u.pathname) && method === "GET") return json([{ id: 1, name: "x" }]);
    const tpl = /\/Dropdowns\/SolutionTemplate\/(\d+)$/.exec(u.pathname);
    if (tpl) return TEMPLATES[Number(tpl[1])] ? json(TEMPLATES[Number(tpl[1])]) : json({ status: "ERROR_ITEM_NOT_FOUND" }, 404);
    if (/\/Timeline\/Solution$/.test(u.pathname) && method === "POST") return json({ id: 91 }, 201);
    return json({ status: "ERROR", title: `unexpected ${method} ${u.pathname}` }, 404);
  };
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `sol-${process.pid}-${n}`,
    ...(mode === "v1"
      ? { v1: { url: "https://glpi.example.com", userToken: `u-${n}` } }
      : { v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `sol-${n}` } }),
    ...(mode === "compat" ? { v1Compat: true } : {}),
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "solution-fields", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { call, seen, close: () => client.close() };
}

const posts = (seen: Seen[]) => seen.filter((s) => s.method === "POST" && !s.path.endsWith("/initSession"));

describe("solution fields on API v1", () => {
  it("glpi_add_solution sends the type and the template to GLPI", async () => {
    const c = await connect("v1");
    const res = await c.call("glpi_add_solution", { ticketId: 12, content: "Done", solutiontypes_id: 4, solutiontemplates_id: "#3" });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(posts(c.seen)[0].body, {
      input: { itemtype: "Ticket", items_id: 12, content: "Done", solutiontypes_id: 4, _solutiontemplates_id: "3" },
    });
    await c.close();
  });

  it("a template alone is enough: GLPI fills text and type", async () => {
    const c = await connect("v1");
    const res = await c.call("glpi_add_solution", { ticketId: 12, solutiontemplates_id: 3 });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(posts(c.seen)[0].body, { input: { itemtype: "Ticket", items_id: 12, _solutiontemplates_id: 3 } });
    await c.close();
  });

  it("without text and without template nothing is sent", async () => {
    const c = await connect("v1");
    const res = await c.call("glpi_add_solution", { ticketId: 12, solutiontypes_id: 4 });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /needs its text/);
    assert.equal(posts(c.seen).length, 0);
    await c.close();
  });

  it("change and problem solutions take the type too", async () => {
    const c = await connect("v1");
    await c.call("glpi_add_change_solution", { changeId: 5, content: "Applied", solutiontypes_id: 2 });
    await c.call("glpi_add_problem_solution", { problemId: 6, solutiontemplates_id: 3 });
    const [change, problem] = posts(c.seen);
    assert.deepEqual(change.body, { input: { items_id: 5, content: "Applied", solutiontypes_id: 2, itemtype: "Change" } });
    assert.deepEqual(problem.body, { input: { items_id: 6, _solutiontemplates_id: 3, itemtype: "Problem" } });
    await c.close();
  });

  it("lists solution types and templates", async () => {
    const c = await connect("v1");
    for (const [tool, path] of [["glpi_list_solution_types", "/SolutionType"], ["glpi_list_solution_templates", "/SolutionTemplate"]]) {
      const res = await c.call(tool, { range: "0-9" });
      assert.equal(res.isError, undefined, res.content[0]?.text);
      const get = c.seen.filter((s) => s.method === "GET" && s.path.endsWith(path));
      assert.equal(get.length, 1, tool);
      assert.match(get[0].search, /range=0-9/);
    }
    await c.close();
  });
});

describe("solution fields on API v2", () => {
  it("a template fills text and type that were not sent", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_solution", { itemtype: "Ticket", itemId: 8, input: { solution_template: 3 } });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(posts(c.seen)[0].body, { content: "<p>Password reset.</p>", type: 4 });
    await c.close();
  });

  it("text and type sent win over the template's; v1 names are converted", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_solution", {
      itemtype: "Problem", itemId: 8, input: { content: "Mine", solutiontypes_id: 9, solutiontemplates_id: 3 },
    });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(posts(c.seen)[0].body, { content: "Mine", type: 9 });
    await c.close();
  });

  it("a template with variables needs the text: refused before anything is written", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_solution", { itemtype: "Ticket", itemId: 8, input: { solution_template: 7 } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /variables/);
    assert.match(res.content[0].text, /Nothing was saved/);
    assert.equal(posts(c.seen).length, 0);
    await c.close();
  });

  it("with the text sent, a template with variables still gives its type", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_solution", { itemtype: "Ticket", itemId: 8, input: { content: "Closed", solution_template: 7 } });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(posts(c.seen)[0].body, { content: "Closed", type: 2 });
    await c.close();
  });

  it("lists solution types and templates on /Dropdowns", async () => {
    const c = await connect("v2");
    for (const [tool, path] of [["glpi_v2_list_solution_types", "/Dropdowns/SolutionType"], ["glpi_v2_list_solution_templates", "/Dropdowns/SolutionTemplate"]]) {
      const res = await c.call(tool, { limit: 10 });
      assert.equal(res.isError, undefined, res.content[0]?.text);
      assert.equal(c.seen.filter((s) => s.method === "GET" && s.path.endsWith(path)).length, 1, tool);
    }
    await c.close();
  });
});

describe("solution fields on a v2-only connection (v1 names)", () => {
  it("glpi_add_solution converts the type and applies the template", async () => {
    const c = await connect("compat");
    const res = await c.call("glpi_add_solution", { ticketId: 1, solutiontypes_id: 5, solutiontemplates_id: 3 });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    const [post] = posts(c.seen);
    assert.match(post.path, /\/Assistance\/Ticket\/1\/Timeline\/Solution$/);
    assert.deepEqual(post.body, { type: 5, content: "<p>Password reset.</p>" });
    await c.close();
  });

  it("glpi_list_solution_types and glpi_list_solution_templates are served", async () => {
    const c = await connect("compat");
    for (const tool of ["glpi_list_solution_types", "glpi_list_solution_templates"]) {
      const res = await c.call(tool, {});
      assert.equal(res.isError, undefined, `${tool}: ${res.content[0]?.text}`);
    }
    await c.close();
  });
});

describe("profiles without the right to read the catalogues (default Technician)", () => {
  it("v1: listing solution types explains the missing right and that a type ID still works", async () => {
    const c = await connect("v1", /\/SolutionType$/);
    const res = await c.call("glpi_list_solution_types", {});
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /READ on \\?"Dropdowns/);
    assert.match(res.content[0].text, /type ID still works/);
    await c.close();
  });

  it("v2: listing templates explains the right and points to the v1 template", async () => {
    const c = await connect("v2", /\/SolutionTemplate$/);
    const res = await c.call("glpi_v2_list_solution_templates", {});
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /READ on \\?"Solution templates/);
    await c.close();
  });

  it("v2: a template the user cannot read stops the solution, with what to send instead", async () => {
    const c = await connect("v2", /\/SolutionTemplate\/\d+$/);
    const res = await c.call("glpi_v2_add_solution", { itemtype: "Ticket", itemId: 8, input: { solution_template: 3 } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Nothing was saved/);
    assert.match(res.content[0].text, /content and the solution type ID in type/);
    assert.equal(posts(c.seen).length, 0);
    await c.close();
  });

  it("v2: an unknown template is reported as such", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_solution", { itemtype: "Ticket", itemId: 8, input: { solution_template: 404 } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Solution template 404 was not found/);
    assert.equal(posts(c.seen).length, 0);
    await c.close();
  });
});

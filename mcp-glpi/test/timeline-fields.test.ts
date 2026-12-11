/**
 * Followup and task fields beyond the text (2026-12-11): request source, template, Pending with its reason and the
 * answer to a solution on followups; category, technician group, planning, template and Pending on tasks; tasks on
 * changes and problems; a group as approver. API v2 has no field for templates, Pending or the solution answer: the
 * template is read and applied by the server, the other two are refused instead of being dropped.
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

const TEMPLATES: Record<string, Record<number, unknown>> = {
  FollowupTemplate: {
    5: { id: 5, name: "Called", content: "<p>Called the user.</p>", is_private: true, request_type: { id: 2, name: "Phone" } },
    6: { id: 6, name: "Vars", content: "<p>Hello {{ ticket.requester }}</p>", is_private: false, request_type: null },
  },
  TaskTemplate: {
    8: {
      id: 8, name: "Backup", content: "<p>Check backup.</p>", category: { id: 3, name: "Ops" }, duration: 1800,
      state: 1, is_private: false, user_tech: { id: 0 }, group_tech: { id: 9, name: "N2" },
    },
  },
};

type Seen = { method: string; path: string; body: any };

async function connect(mode: "v1" | "v2" | "compat", deny?: RegExp) {
  const seen: Seen[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    seen.push({ method, path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (u.pathname.endsWith("/initSession")) return json({ session_token: "s1" });
    if (deny?.test(u.pathname)) return json({ status: "ERROR_RIGHT_MISSING", title: "You don't have permission" }, 403);
    const tpl = /\/Dropdowns\/(FollowupTemplate|TaskTemplate)\/(\d+)$/.exec(u.pathname);
    if (tpl) {
      const t = TEMPLATES[tpl[1]][Number(tpl[2])];
      return t ? json(t) : json({ status: "ERROR_ITEM_NOT_FOUND" }, 404);
    }
    if (method === "POST") return json({ id: 70, message: "" }, 201);
    return json({ status: "ERROR", title: `unexpected ${method} ${u.pathname}` }, 404);
  };
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `tl-${process.pid}-${n}`,
    ...(mode === "v1"
      ? { v1: { url: "https://glpi.example.com", userToken: `u-${n}` } }
      : { v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `tl-${n}` } }),
    ...(mode === "compat" ? { v1Compat: true } : {}),
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "timeline-fields", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const posts = () => seen.filter((s) => s.method === "POST" && !s.path.endsWith("/initSession"));
  return { call, seen, posts, close: () => client.close() };
}

describe("followups on API v1", () => {
  it("sends request source, template, Pending with its reason and the solution answer", async () => {
    const c = await connect("v1");
    let res = await c.call("glpi_add_followup", {
      ticketId: 12, content: "Waiting for the user", requesttypes_id: 2, itilfollowuptemplates_id: 5, pendingreasons_id: 4,
    });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, {
      input: {
        itemtype: "Ticket", items_id: 12, content: "Waiting for the user", requesttypes_id: 2,
        _itilfollowuptemplates_id: 5, pending: 1, pendingreasons_id: 4,
      },
    });
    res = await c.call("glpi_add_followup", { ticketId: 12, solution_response: "approve" });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[1].body, { input: { itemtype: "Ticket", items_id: 12, add_close: 1 } });
    await c.close();
  });

  it("refusing a solution needs the reason, and a followup needs text or a template", async () => {
    const c = await connect("v1");
    const refuse = await c.call("glpi_add_followup", { ticketId: 12, solution_response: "refuse" });
    assert.equal(refuse.isError, true);
    assert.match(refuse.content[0].text, /reason in content/);
    const empty = await c.call("glpi_add_change_followup", { changeId: 3 });
    assert.equal(empty.isError, true);
    assert.equal(c.posts().length, 0);
    const tpl = await c.call("glpi_add_problem_followup", { problemId: 4, itilfollowuptemplates_id: 5, pending: true });
    assert.equal(tpl.isError, undefined, tpl.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, { input: { items_id: 4, _itilfollowuptemplates_id: 5, pending: 1, itemtype: "Problem" } });
    await c.close();
  });
});

describe("tasks on API v1", () => {
  it("sends category, group, template and the planning as GLPI's form does", async () => {
    const c = await connect("v1");
    const res = await c.call("glpi_add_ticket_task", {
      tickets_id: 12, content: "Visit", taskcategories_id: 3, groups_id_tech: 9, tasktemplates_id: 8,
      begin: "2026-12-12 09:00:00", end: "2026-12-12 10:30:00",
    });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, {
      input: {
        tickets_id: 12, content: "Visit", groups_id_tech: 9, taskcategories_id: 3, _tasktemplates_id: 8,
        plan: { begin: "2026-12-12 09:00:00", end: "2026-12-12 10:30:00" },
      },
    });
    await c.close();
  });

  it("adds tasks to changes and problems; begin alone is refused, begin + actiontime is not", async () => {
    const c = await connect("v1");
    let res = await c.call("glpi_add_change_task", { changeId: 3, content: "Plan rollback", state: 1 });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.equal(c.posts()[0].path, "/apirest.php/ChangeTask");
    assert.deepEqual(c.posts()[0].body, { input: { changes_id: 3, content: "Plan rollback", state: 1 } });
    res = await c.call("glpi_add_problem_task", { problemId: 4, content: "x", begin: "2026-12-12 09:00:00" });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /begin was sent without end/);
    res = await c.call("glpi_add_problem_task", { problemId: 4, content: "x", begin: "2026-12-12 09:00:00", actiontime: 3600 });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[1].body.input.plan, { begin: "2026-12-12 09:00:00", _duration: 3600 });
    assert.equal(c.posts()[1].path, "/apirest.php/ProblemTask");
    await c.close();
  });
});

describe("validations on API v1", () => {
  it("a user goes in both GLPI 10 and GLPI 11+ shapes; a group as target", async () => {
    const c = await connect("v1");
    await c.call("glpi_create_ticket_validation", { ticketId: 12, users_id_validate: 7 });
    assert.deepEqual(c.posts()[0].body.input, { tickets_id: 12, users_id_validate: 7, itemtype_target: "User", items_id_target: 7 });
    await c.call("glpi_create_ticket_validation", { ticketId: 12, groups_id_validate: 9, comment_submission: "Please" });
    assert.deepEqual(c.posts()[1].body.input, {
      tickets_id: 12, itemtype_target: "Group", items_id_target: 9, comment_submission: "Please",
    });
    const none = await c.call("glpi_create_ticket_validation", { ticketId: 12 });
    assert.equal(none.isError, true);
    assert.equal(c.posts().length, 2);
    await c.close();
  });
});

describe("followups and tasks on API v2", () => {
  it("applies a followup template for what was not sent", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_followup", { itemtype: "Ticket", itemId: 12, input: { itilfollowuptemplates_id: 5 } });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, { content: "<p>Called the user.</p>", is_private: true, request_type: 2 });
    await c.close();
  });

  it("a template with variables needs content; Pending and the solution answer are refused, nothing saved", async () => {
    const c = await connect("v2");
    let res = await c.call("glpi_v2_add_followup", { itemtype: "Ticket", itemId: 12, input: { followup_template: 6 } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /variables/);
    res = await c.call("glpi_v2_add_followup", { itemtype: "Ticket", itemId: 12, input: { content: "x", pending: true } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Pending \(4\)/);
    res = await c.call("glpi_v2_add_followup", { itemtype: "Ticket", itemId: 12, input: { content: "ok", add_close: 1 } });
    assert.equal(res.isError, true);
    res = await c.call("glpi_v2_add_task", { itemtype: "Change", itemId: 3, input: { content: "x", pendingreasons_id: 2 } });
    assert.equal(res.isError, true);
    assert.equal(c.posts().length, 0);
    await c.close();
  });

  it("applies a task template, keeping what was sent; v1 planning names converted", async () => {
    const c = await connect("v2");
    const res = await c.call("glpi_v2_add_task", {
      itemtype: "Problem", itemId: 4,
      input: { tasktemplates_id: 8, state: 2, plan: { begin: "2026-12-12 09:00:00", _duration: 5400 } },
    });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, {
      state: 2, planned_begin: "2026-12-12 09:00:00", planned_end: "2026-12-12 10:30:00",
      content: "<p>Check backup.</p>", is_private: false, category: 3, duration: 1800, group_tech: 9,
    });
    await c.close();
  });

  it("a template the profile cannot read is explained", async () => {
    const c = await connect("v2", /TaskTemplate/);
    const res = await c.call("glpi_v2_add_task", { itemtype: "Ticket", itemId: 12, input: { task_template: 8 } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /READ on \\?"Task templates/);
    assert.equal(c.posts().length, 0);
    await c.close();
  });
});

describe("v1-compat (v2-only connection)", () => {
  it("glpi_add_ticket_task keeps the technician (it was dropped) and takes the new fields", async () => {
    const c = await connect("compat");
    const res = await c.call("glpi_add_ticket_task", {
      tickets_id: 12, content: "Visit", users_id_tech: 5, groups_id_tech: 9, taskcategories_id: 3, actiontime: 600,
      begin: "2026-12-12 09:00:00", end: "2026-12-12 09:10:00",
    });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, {
      content: "Visit", duration: 600, user_tech: 5, group_tech: 9, category: 3,
      planned_begin: "2026-12-12 09:00:00", planned_end: "2026-12-12 09:10:00",
    });
    await c.call("glpi_add_ticket_task", { tickets_id: 12, content: "Plan", begin: "2026-12-12 09:00:00", end: "2026-12-12 09:45:00" });
    assert.equal(c.posts()[1].body.duration, 2700);
    await c.close();
  });

  it("glpi_add_followup takes request source and template; validation takes a group", async () => {
    const c = await connect("compat");
    let res = await c.call("glpi_add_followup", { ticketId: 12, content: "Hi", requesttypes_id: 2 });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[0].body, { content: "Hi", request_type: 2 });
    res = await c.call("glpi_create_ticket_validation", { ticketId: 12, groups_id_validate: 9 });
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(c.posts()[1].body, { requested_approver_type: "Group", requested_approver_id: 9 });
    await c.close();
  });
});

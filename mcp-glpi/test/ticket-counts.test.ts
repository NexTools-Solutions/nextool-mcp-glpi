/**
 * Counting on API v2 connections (nextool-mcp-glpi#5): GLPI's API v2 lists trashed tickets with the others, and the
 * v1Compat glpi_list_tickets dropped them after the page came back, without the total, so a model reported one
 * shrunken page as the count. The trash is now filtered on the request and every listing carries `total`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_PAGE_SIZE, type FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { totalOf } from "../src/tools-v2.js";
import { buildInstructions } from "../src/instructions.js";

let seq = 0;

/** 120 open tickets, 16 assigned and 32 pending kept, the rest in the trash, newest first (like date_mod:desc). */
const ITEMS = Array.from({ length: 120 }, (_, i) => {
  const id = 1000 - i;
  const deleted = i % 5 === 0 || i > 60; // trash spread over the most recent ones too
  const status = i % 3 === 0 ? 2 : 4;
  return { id, name: `T${id}`, status: { id: status, name: status === 2 ? "Processing (assigned)" : "Pending" }, is_deleted: deleted, team: [] };
});

/** A GLPI that applies the status and is_deleted RSQL, pages with start/limit and sends Content-Range. */
function glpi() {
  const calls: { path: string; filter: string }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const filter = u.searchParams.get("filter") ?? "";
    calls.push({ path: u.pathname, filter });
    if (/\/(Assistance\/(Ticket|Change|Problem))$/.test(u.pathname) && method === "GET") {
      let rows = ITEMS;
      const st = /status\.id=in=\(([\d,]+)\)/.exec(filter) ?? /status\.id==(\d+)/.exec(filter);
      if (st) {
        const codes = st[1].split(",").map(Number);
        rows = rows.filter((r) => codes.includes(r.status.id));
      }
      if (/is_deleted==false/.test(filter)) rows = rows.filter((r) => !r.is_deleted);
      const start = Number(u.searchParams.get("start") ?? 0);
      const limit = Number(u.searchParams.get("limit") ?? 100);
      const page = rows.slice(start, start + limit);
      const range = page.length ? `${start}-${start + page.length - 1}/${rows.length}` : `*/${rows.length}`;
      return new Response(JSON.stringify(page), {
        status: page.length < rows.length ? 206 : 200,
        headers: { "Content-Type": "application/json", "Content-Range": range },
      });
    }
    return new Response(JSON.stringify({ status: "ERROR", title: `unexpected ${method} ${u.pathname}` }), {
      status: 404, headers: { "Content-Type": "application/json" },
    });
  };
  return { fetchImpl, calls };
}

async function connect(fetchImpl: FetchImpl) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `counts-${process.pid}-${n}`,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `counts-${n}` },
    v1Compat: true,
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "counts", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Page = { data: { id: number; status: number }[]; total?: number; has_more?: boolean; count_note?: string };
const live = ITEMS.filter((r) => !r.is_deleted);

describe("counts on API v2 connections (#5)", () => {
  it("totalOf reads Content-Range, an empty page included", () => {
    assert.deepEqual(totalOf("0-49/48"), { total: 48, hasMore: false });
    assert.deepEqual(totalOf("0-49/120"), { total: 120, hasMore: true });
    assert.deepEqual(totalOf("*/7"), { total: 7, hasMore: false });
    assert.equal(totalOf(null), undefined);
    assert.equal(totalOf("bytes"), undefined);
  });

  it("v1Compat glpi_list_tickets filters the trash on the request and reports the total of every page", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({ name: "glpi_list_tickets", arguments: { status: "open", range: "0-9" } })) as { structuredContent: Page };
    const page = res.structuredContent;
    assert.equal(page.data.length, 10);
    assert.equal(page.total, live.length);
    assert.equal(page.has_more, true);
    assert.match(page.count_note ?? "", new RegExp(`Report ${live.length} as the count`));
    const list = g.calls.find((c) => c.path.endsWith("/Assistance/Ticket"))!;
    assert.match(list.filter, /status\.id=in=\(1,2,3,4,10\)/);
    assert.match(list.filter, /is_deleted==false/);

    const all = (await client.callTool({ name: "glpi_list_tickets", arguments: { status: "open", range: "0-99" } })) as { structuredContent: Page };
    assert.equal(all.structuredContent.data.length, live.length);
    assert.equal(all.structuredContent.has_more, false);
    assert.equal(all.structuredContent.count_note, undefined);
    await client.close();
  });

  it("the default page no longer shrinks: a full page of live tickets, not a page minus the trashed ones", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({ name: "glpi_list_tickets", arguments: { status: "open" } })) as { structuredContent: Page };
    assert.equal(res.structuredContent.data.length, Math.min(DEFAULT_PAGE_SIZE, live.length));
    assert.equal(res.structuredContent.has_more, true);
    assert.equal(res.structuredContent.total, live.length);
    await client.close();
  });

  it("v1Compat glpi_list_changes and glpi_list_problems carry the total and leave the trash out", async () => {
    for (const name of ["glpi_list_changes", "glpi_list_problems"]) {
      const g = glpi();
      const client = await connect(g.fetchImpl);
      const res = (await client.callTool({ name, arguments: {} })) as { structuredContent: Page };
      assert.equal(res.structuredContent.total, live.length, name);
      assert.ok(g.calls.every((c) => !/\/Assistance\//.test(c.path) || /is_deleted==false/.test(c.filter)), name);
      await client.close();
    }
  });

  it("glpi_v2_list_tickets leaves the trash out of rows and total, unless include_deleted", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_list_tickets", arguments: { status: "open", limit: 10 } })) as { structuredContent: Page };
    assert.equal(res.structuredContent.total, live.length);
    assert.equal(res.structuredContent.has_more, true);
    const withTrash = (await client.callTool({
      name: "glpi_v2_list_tickets", arguments: { status: "open", limit: 10, include_deleted: true },
    })) as { structuredContent: Page };
    assert.equal(withTrash.structuredContent.total, ITEMS.length);
    const mine = (await client.callTool({
      name: "glpi_v2_list_tickets", arguments: { filter: "status.id==2", limit: 5 },
    })) as { structuredContent: Page };
    assert.equal(mine.structuredContent.total, live.filter((r) => r.status.id === 2).length);
    assert.ok(g.calls.some((c) => c.filter === "(status.id==2);is_deleted==false"));
    await client.close();
  });

  it("the instructions tell the model to count with the total, not the rows", () => {
    const text = buildInstructions(["glpi_list_tickets", "glpi_get_ticket_stats"], { v1: false, v2: true });
    assert.match(text, /use its total field or glpi_get_ticket_stats, never the number of rows/);
  });
});

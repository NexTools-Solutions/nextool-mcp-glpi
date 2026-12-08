/**
 * History and linked ITIL items of an asset (issue NexTools-Solutions/nextool-mcp-glpi#4).
 * API v1: the Log sub-item and the with_changes/with_problems/with_tickets flags, each linked item checked
 * against the user's rights. API v2: the routes the NexTool MCP Connect module adds under /Nextool/mcpconnect.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { assetHistory, assetItilLinks, historyRowFromLog } from "../src/assets-client.js";
import { LABELS } from "../src/labels.js";
import { createGlpiServer, instanceFromConfig } from "../src/lib.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("historyRowFromLog", () => {
  it("names the field from the search options and the action from linked_action", () => {
    const row = historyRowFromLog(
      { id: 9, date_mod: "2026-12-01 10:20:30", user_name: "tech (7)", id_search_option: 1, linked_action: 0,
        old_value: "pc-old", new_value: "<b>pc-new</b>" },
      { "1": "Name" },
    );
    assert.equal(row.field, "Name");
    assert.equal(row.action, "Update");
    assert.equal(row.new_value, "pc-new");
    assert.equal(row.date?.slice(0, 10), "2026-12-01");
  });

  it("falls back to the linked itemtype and cuts long values to 500 characters", () => {
    const row = historyRowFromLog(
      { id: 10, date_mod: "2026-12-01 10:20:30", id_search_option: 0, linked_action: 4, itemtype_link: "Item_SoftwareVersion#5",
        old_value: "", new_value: "x".repeat(900) },
      {},
    );
    assert.equal(row.field, "Item_SoftwareVersion");
    assert.equal(row.linked_action, 4);
    assert.ok(row.new_value.length <= 501);
  });

  it("names the action in the session language, with GLPI's own text", () => {
    const row = (code: number) => historyRowFromLog({ id: 1, linked_action: code }, {}, LABELS.pt_BR).action;
    assert.equal(row(0), "Atualizar");
    assert.equal(row(20), "Adicionar o item");
    assert.equal(row(28), "Enviar uma webhook agendada");
    assert.equal(row(1000), "Plugin");
    for (const [lang, table] of Object.entries(LABELS)) {
      assert.deepEqual(Object.keys(table.history_action), Object.keys(LABELS.en.history_action), lang);
    }
  });

  it("leaves the field empty when GLPI 10 writes 0 as the linked itemtype", () => {
    const row = historyRowFromLog({ id: 11, date_mod: "2026-11-22 15:05:28", id_search_option: 0, linked_action: 20, itemtype_link: "0" }, {});
    assert.equal(row.field, "");
    assert.equal(row.action, "Add the item");
  });
});

function v1(routes: (path: string, query: URLSearchParams) => Response | undefined) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    const u = new URL(url);
    calls.push(`${u.pathname}${u.search}`);
    if (u.pathname.endsWith("/initSession")) return json({ session_token: "t" });
    return routes(u.pathname.replace(/^\/apirest\.php/, ""), u.searchParams) ?? json(["ERROR_ITEM_NOT_FOUND", "no"], 404);
  };
  return { config: { baseUrl: "https://hist.example.test", userToken: `hist-${++seq}`, fetchImpl }, calls };
}

describe("assetHistory (API v1)", () => {
  it("asks one entry past the page, newest first, and reports more", async () => {
    const { config, calls } = v1((path) => {
      if (path === "/Computer/5/Log") return json([1, 2, 3].map((id) => ({ id, date_mod: "2026-12-01 10:00:00", linked_action: 0, id_search_option: 1 })));
      if (path === "/listSearchOptions/Computer") return json({ common: "x", "1": { name: "Name" } });
    });
    const r = await assetHistory(config, "Computer", 5, { limit: 2 });
    assert.deepEqual(r.rows.map((x) => x.id), [3, 2]);
    assert.equal(r.more, true);
    assert.equal(r.rows[0].field, "Name");
    assert.match(decodeURIComponent(calls.find((c) => c.includes("/Log"))!), /range=0-2.*order=DESC/);
  });

  it("turns a refused Log into a sentence naming the History right, not an empty list", async () => {
    const { config } = v1((path) => (path === "/Computer/5/Log" ? json(["ERROR_RIGHT_MISSING", "no"], 403) : undefined));
    await assert.rejects(assetHistory(config, "Computer", 5), /Historical/);
  });
});

describe("assetItilLinks (API v1)", () => {
  const fixture = () =>
    v1((path) => {
      if (path === "/Computer/5") {
        return json({
          id: 5,
          _changes: [{ id: 30, date: "2026-11-01 08:00:00" }],
          _problems: { error: 401, message: "no right" },
          _tickets: [{ id: 1, date: "2026-12-01 08:00:00" }, { id: 2, date: "2026-10-01 08:00:00" }],
        });
      }
      if (path === "/Change/30") return json({ id: 30, name: "Swap disk", status: 1, date: "2026-11-01 08:00:00", is_deleted: 0 });
      if (path === "/Ticket/1") return json({ id: 1, name: "Mine", status: 2, date: "2026-12-01 08:00:00", is_deleted: 0 });
      // Ticket 2: GLPI lists it (entity restriction only) but the profile may not open it.
      if (path === "/Ticket/2") return json(["ERROR_RIGHT_MISSING", "no"], 403);
    });

  it("keeps only the items the user may open, newest first, and lists refused types in not_allowed", async () => {
    const { config } = fixture();
    const r = await assetItilLinks(config, "Computer", 5);
    assert.deepEqual(r.rows.map((x) => `${x.type}:${x.id}`), ["ticket:1", "change:30"]);
    assert.deepEqual(r.not_allowed, ["problem"]);
    assert.equal(r.total, 2);
    assert.equal(r.truncated, false);
    assert.ok(r.rows[0].status_name);
  });

  it("fails with a clear message when every requested type is refused", async () => {
    const { config } = fixture();
    await assert.rejects(assetItilLinks(config, "Computer", 5, { kind: "problem" }), /cannot read problems/);
  });
});

function v2(routes: (path: string, q: URLSearchParams) => Response | undefined): FetchImpl {
  return async (url) => {
    const u = new URL(url);
    return routes(u.pathname.replace(/^\/api\.php(\/v2(\.\d+)?)?/, ""), u.searchParams) ??
      json({ status: "ERROR_ITEM_NOT_FOUND", title: "not found" }, 404);
  };
}

async function connectV2(fetchImpl: FetchImpl) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `hist-v2-${process.pid}-${n}`,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `hist-v2-${n}` },
    v1Compat: true,
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "hist", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

describe("asset history and ITIL links over API v2 (NexTool MCP Connect)", () => {
  it("serves glpi_v2_list_asset_history and the v1 name from the module route", async () => {
    const client = await connectV2(
      v2((path) =>
        path.endsWith("/Nextool/mcpconnect/Asset/Computer/5/History")
          ? json({ itemtype: "Computer", id: 5, total: 3, rows: [{ id: 3 }, { id: 2 }] })
          : undefined),
    );
    const v2r = (await client.callTool({ name: "glpi_v2_list_asset_history", arguments: { asset_type: "Computer", assetId: 5 } })) as Result;
    assert.ok(!v2r.isError, v2r.content[0]?.text);
    const v1r = (await client.callTool({ name: "glpi_list_asset_history", arguments: { asset_type: "Computer", assetId: 5, limit: 2 } })) as Result;
    assert.ok(!v1r.isError, v1r.content[0]?.text);
    assert.equal((v1r.structuredContent!.data as unknown[]).length, 2);
    assert.equal(v1r.structuredContent!.more, true);
    await client.close();
  });

  it("maps the ITIL route to the v1 shape", async () => {
    const client = await connectV2(
      v2((path, q) =>
        path.endsWith("/Nextool/mcpconnect/Asset/Computer/5/Itil")
          ? json({ total: 1, truncated: false, not_allowed: q.get("kind") ? [] : ["problem"], rows: [{ type: "ticket", id: 1 }] })
          : undefined),
    );
    const r = (await client.callTool({ name: "glpi_list_asset_itil", arguments: { asset_type: "Computer", assetId: 5 } })) as Result;
    assert.ok(!r.isError, r.content[0]?.text);
    assert.deepEqual(r.structuredContent!.not_allowed, ["problem"]);
    assert.equal(r.structuredContent!.total, 1);
    await client.close();
  });

  it("tells a GLPI without the module apart from an asset the user cannot see", async () => {
    const without = await connectV2(v2((path) => (path.endsWith("/Assets/Computer/5") ? json({ id: 5, name: "pc" }) : undefined)));
    const a = (await without.callTool({ name: "glpi_v2_list_asset_itil", arguments: { asset_type: "Computer", assetId: 5 } })) as Result;
    assert.ok(a.isError);
    assert.match(a.content[0].text, /NexTool MCP Connect/);
    await without.close();

    const hidden = await connectV2(v2(() => undefined));
    const b = (await hidden.callTool({ name: "glpi_v2_list_asset_history", arguments: { asset_type: "Computer", assetId: 5 } })) as Result;
    assert.ok(b.isError);
    assert.match(b.content[0].text, /not found or not visible/);
    await hidden.close();
  });

  it("v1Compat serves the asset list and record", async () => {
    const client = await connectV2(
      v2((path) => {
        if (path.endsWith("/Assets/Computer")) return json([{ id: 5, name: "pc" }]);
        if (path.endsWith("/Assets/Computer/5")) return json({ id: 5, name: "pc" });
      }),
    );
    const list = (await client.callTool({ name: "glpi_list_assets", arguments: { asset_type: "Computer" } })) as Result;
    assert.ok(!list.isError, list.content[0]?.text);
    assert.equal((list.structuredContent!.data as unknown[]).length, 1);
    const one = (await client.callTool({ name: "glpi_get_asset", arguments: { asset_type: "Computer", assetId: 5 } })) as Result;
    assert.equal((one.structuredContent!.data as { name: string }).name, "pc");
    await client.close();
  });
});

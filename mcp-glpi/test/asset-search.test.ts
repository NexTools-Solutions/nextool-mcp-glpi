/**
 * Asset search across types, the detail sections of an asset on API v2 and the items of a ticket, on API v1,
 * API v2 (NexTool MCP Connect routes) and v1Compat.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { addTicketItem, assetSearchTypes, deleteTicketItem, searchAssets, ticketItems } from "../src/assets-client.js";
import { assetDetailsV2, assetFilterV2, rsqlQuoted, searchAssetsV2 } from "../src/assets-v2.js";
import { atLeastV23 } from "../src/glpi-v2-client.js";
import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { v1DetailSections } from "../src/tools-v1-compat.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function v1(routes: (path: string, q: URLSearchParams, method: string) => Response | undefined) {
  const calls: string[] = [];
  const fetchImpl = async (url: string, init?: { method?: string }) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u.pathname.replace(/^\/apirest\.php/, "")}`);
    if (u.pathname.endsWith("/initSession")) return json({ session_token: "t" });
    return routes(u.pathname.replace(/^\/apirest\.php/, ""), u.searchParams, method) ?? json(["ERROR_ITEM_NOT_FOUND", "no"], 404);
  };
  return { config: { baseUrl: "https://assets.example.test", userToken: `as-${++seq}`, fetchImpl }, calls };
}

function v2cfg(routes: (path: string, q: URLSearchParams, method: string) => Response | undefined) {
  const calls: string[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const path = u.pathname.replace(/^\/api\.php(\/v2(\.\d+)?)?/, "");
    calls.push(`${method} ${path}${u.search}`);
    return routes(path, u.searchParams, method) ?? json({ status: "ERROR_ITEM_NOT_FOUND", title: "Not found" }, 404);
  };
  const n = ++seq;
  return {
    cfg: {
      baseUrl: "https://glpi.example.com/api.php/v2",
      accessTokenProvider: async () => ({ token: "tok" }),
      cacheKey: `as-v2-${process.pid}-${n}`,
      fetchImpl,
    } as never,
    calls,
  };
}

const UIDS = (t: string) => ({
  "1": { uid: `${t}.name` }, "2": { uid: `${t}.id` }, "5": { uid: `${t}.serial` }, "6": { uid: `${t}.otherserial` },
  "7": { uid: `${t}.contact` }, "70": { uid: `${t}.User.name` }, "3": { uid: `${t}.Location.completename` },
  "31": { uid: `${t}.State.completename` },
});

describe("asset search", () => {
  it("skips the types that lack the field asked", () => {
    assert.ok(!assetSearchTypes({ serial: "X" }).includes("Software"));
    assert.ok(!assetSearchTypes({ user_id: 7 }).includes("Enclosure"));
    assert.ok(assetSearchTypes({ text: "X" }).includes("Software"));
    assert.deepEqual(assetSearchTypes({ text: "X", asset_types: ["Monitor"] }), ["Monitor"]);
  });

  it("API v1: resolves the options by uid, groups the text with OR and puts refused types in not_allowed", async () => {
    let query = "";
    const { config } = v1((path, q) => {
      if (path === "/listSearchOptions/Computer") return json(UIDS("Computer"));
      if (path === "/listSearchOptions/Monitor") return json(["ERROR_RIGHT_MISSING", "no"], 403);
      if (path === "/search/Computer") {
        query = q.toString();
        return json({ totalcount: 1, data: [{ "2": 342, "1": "DESK-0342", "5": "SN1", "6": "INV1", "70": "john", "3": "HQ", "31": "In use" }] });
      }
    });
    const r = await searchAssets(config, { text: "0342", user_id: "7", asset_types: ["Computer", "Monitor"] });
    assert.deepEqual(r.rows, [{
      asset_type: "Computer", id: 342, name: "DESK-0342", serial: "SN1", inventory_number: "INV1", user: "john",
      location: "HQ", status: "In use",
    }]);
    assert.deepEqual(r.not_allowed, ["Monitor"]);
    assert.equal(r.total, 1);
    const p = new URLSearchParams(query);
    assert.equal(p.get("criteria[0][criteria][0][field]"), "1");
    assert.equal(p.get("criteria[0][criteria][3][field]"), "7");
    assert.equal(p.get("criteria[0][criteria][3][link]"), "OR");
    assert.equal(p.get("criteria[1][field]"), "70");
    assert.equal(p.get("criteria[1][value]"), "7");
  });

  it("API v2: RSQL with only the properties of the type, quoted and escaped", () => {
    assert.equal(rsqlQuoted('a"b\\c'), '"a\\"b\\\\c"');
    assert.equal(
      assetFilterV2("Computer", { text: "0342", user_id: 7 }),
      '(name=like="*0342*",serial=like="*0342*",otherserial=like="*0342*",contact=like="*0342*");user.id==7',
    );
    assert.equal(assetFilterV2("Software", { text: "office" }), 'name=like="*office*"');
    assert.equal(assetFilterV2("Rack", { text: "r1" }), '(name=like="*r1*",serial=like="*r1*",otherserial=like="*r1*")');
  });

  it("API v2: maps the rows, counts a full page with Content-Range and lists refused types", async () => {
    const { cfg, calls } = v2cfg((path, q) => {
      if (path === "/Assets/Monitor") return json({ status: "ERROR_RIGHT_MISSING", title: "denied" }, 403);
      if (path === "/Assets/Computer" && q.get("limit") === "1") {
        return new Response("[{}]", { status: 206, headers: { "Content-Type": "application/json", "Content-Range": "0-0/9" } });
      }
      if (path === "/Assets/Computer") {
        return json([
          { id: 1, name: "a", serial: "s", otherserial: "i", user: { id: 7, name: "john" }, location: { name: "HQ" }, status: { name: "On" } },
          { id: 2, name: "b" },
        ]);
      }
    });
    const r = await searchAssetsV2(cfg, { text: "x", asset_types: ["Computer", "Monitor"], limit: 2 });
    assert.equal(r.rows[0].user, "john");
    assert.equal(r.rows[0].inventory_number, "i");
    assert.equal(r.total, 9);
    assert.equal(r.truncated, true);
    assert.deepEqual(r.not_allowed, ["Monitor"]);
    assert.ok(calls.some((c) => c.includes("filter=") && c.includes("Assets/Computer")));
  });
});

describe("items of a ticket (API v1)", () => {
  it("lists the visible items and counts the others as hidden", async () => {
    const { config } = v1((path) => {
      if (path === "/Ticket/9/Item_Ticket") {
        return json([
          { id: 1, tickets_id: 9, itemtype: "Computer", items_id: 342 },
          { id: 2, tickets_id: 9, itemtype: "Monitor", items_id: 5 },
        ]);
      }
      if (path === "/Computer/342") return json({ id: 342, name: "DESK", serial: "SN1", otherserial: "" });
      if (path === "/Monitor/5") return json(["ERROR_RIGHT_MISSING", "no"], 403);
    });
    const r = await ticketItems(config, 9);
    assert.deepEqual(r.rows, [{ link_id: 1, ticket_id: 9, itemtype: "Computer", items_id: 342, name: "DESK", serial: "SN1", otherserial: "" }]);
    assert.equal(r.hidden, 1);
  });

  it("does not link an item twice", async () => {
    const { config, calls } = v1((path) => {
      if (path === "/Ticket/9/Item_Ticket") return json([{ id: 4, tickets_id: 9, itemtype: "Computer", items_id: 342 }]);
    });
    const r = await addTicketItem(config, 9, "Computer", 342);
    assert.equal(r.already_linked, true);
    assert.equal(r.link_id, 4);
    assert.ok(!calls.some((c) => c.startsWith("POST")));
  });

  it("refuses an itemtype that is not a class name, before any request", async () => {
    const { config, calls } = v1(() => undefined);
    await assert.rejects(addTicketItem(config, 9, "../User", 1), /not an itemtype/);
    assert.equal(calls.length, 0);
  });

  it("removes a link only when it belongs to the ticket", async () => {
    const { config, calls } = v1((path, _q, method) => {
      if (path === "/Item_Ticket/4" && method === "GET") return json({ id: 4, tickets_id: 8 });
    });
    await assert.rejects(deleteTicketItem(config, 9, 4), /not an item of ticket 9/);
    assert.ok(!calls.some((c) => c.startsWith("DELETE")));
  });
});

describe("asset details (API v2)", () => {
  it("module routes use API 2.3 even when the credential pins 2.2", () => {
    assert.equal(atLeastV23("/api.php/v2.2"), "/api.php/v2");
    assert.equal(atLeastV23("/api.php/v2.0.1"), "/api.php/v2");
    assert.equal(atLeastV23("/api.php/v2.3"), "/api.php/v2.3");
    assert.equal(atLeastV23("/api.php/v3"), "/api.php/v3");
  });

  it("reads the sections, finds the component types, leaves absent ones out and names refused ones", async () => {
    const { cfg } = v2cfg((path) => {
      if (path === "/Assets/Computer/5") return json({ id: 5, name: "pc" });
      if (path === "/Components") return json([{ itemtype: "DeviceProcessor", href: "/Components/Processor" }, { href: "/Components/Memory" }]);
      if (path === "/Assets/Computer/5/Component/Processor") return json([{ id: 1, itemtype: "Computer", items_id: 5, frequency: 3000, serial: null }]);
      if (path === "/Assets/Computer/5/Component/Memory") return json([]);
      if (path === "/Assets/Computer/5/OSInstallation") return json([{ id: 2, operatingsystem: { name: "Windows" } }]);
      if (path === "/Assets/Computer/5/Antivirus") return json({ status: "ERROR_RIGHT_MISSING", title: "denied" }, 403);
      if (path === "/Assets/Computer/5/Volume") return new Response("", { status: 404 });
    });
    const r = await assetDetailsV2(cfg, "Computer", 5, ["components", "operating_system", "antivirus", "volumes"]);
    assert.deepEqual(r.components, { Processor: [{ id: 1, frequency: 3000 }] });
    assert.deepEqual(r.operating_system, { rows: [{ id: 2, operatingsystem: { name: "Windows" } }] });
    assert.deepEqual(r.not_allowed, ["antivirus"]);
    assert.ok(!("volumes" in r));
  });

  it("software: names from the module; without it the native versions and a note", async () => {
    const withModule = v2cfg((path) => {
      if (path === "/Assets/Computer/5") return json({ id: 5 });
      if (path === "/Nextool/mcpconnect/Asset/Computer/5/Software") return json({ total: 1, rows: [{ software: "Office", version: "2024" }] });
    });
    const a = await assetDetailsV2(withModule.cfg, "Computer", 5, ["software"]);
    assert.deepEqual(a.software, { total: 1, rows: [{ software: "Office", version: "2024" }] });

    const without = v2cfg((path) => {
      if (path === "/Assets/Computer/5") return json({ id: 5 });
      if (path === "/Nextool/mcpconnect/Asset/Computer/5/Software") return new Response("", { status: 404 });
      if (path === "/Assets/Computer/5/SoftwareInstallation") return json([{ id: 3, softwareversion: { id: 8, name: "2024" } }]);
    });
    const b = await assetDetailsV2(without.cfg, "Computer", 5, ["software"]);
    assert.deepEqual(b.software, { rows: [{ id: 3, softwareversion: { id: 8, name: "2024" } }] });
    assert.match(String(b.note), /MCP Connect/);
  });

  it("v1Compat maps the v1 sections and names the ones API v2 lacks", () => {
    assert.deepEqual(v1DetailSections(["devices", "disks"]), { v2Sections: ["operating_system", "components", "volumes"], missing: [] });
    assert.deepEqual(v1DetailSections(["networkports", "softwares"]), { v2Sections: ["software"], missing: ["networkports"] });
  });
});

type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

async function connectCompat(fetchImpl: FetchImpl) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `as-compat-${process.pid}-${n}`,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `as-compat-${n}` },
    v1Compat: true,
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "as", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("items of a ticket over API v2 (NexTool MCP Connect)", () => {
  const routes = (moduleRoutes: boolean, ticketVisible = true) => {
    const posts: unknown[] = [];
    const fetchImpl: FetchImpl = async (url, init) => {
      const path = new URL(url).pathname.replace(/^\/api\.php(\/v2(\.\d+)?)?/, "");
      const method = init?.method ?? "GET";
      if (path === "/Assistance/Ticket/9") return ticketVisible ? json({ id: 9 }) : json({ status: "ERROR_ITEM_NOT_FOUND" }, 404);
      if (!moduleRoutes) return new Response("", { status: 404 });
      if (path === "/Nextool/mcpconnect/Ticket/9/Item" && method === "GET") {
        return json({ ticket_id: 9, total: 2, hidden: 1, rows: [{ link_id: 1, itemtype: "Computer", items_id: 342 }] });
      }
      if (path === "/Nextool/mcpconnect/Ticket/9/Item" && method === "POST") {
        const body = JSON.parse(String(init?.body));
        if (body.items_id === 99) return json({ status: "ERROR_ITEM_NOT_FOUND", title: "Not found" }, 404);
        posts.push(body);
        return json({ link_id: 2, already_linked: false }, 201);
      }
      return json({ status: "ERROR_ITEM_NOT_FOUND", title: "Not found" }, 404);
    };
    return { fetchImpl, posts };
  };

  it("lists and links through the module, under the v2 and the v1 names", async () => {
    const { fetchImpl, posts } = routes(true);
    const client = await connectCompat(fetchImpl);
    const list = (await client.callTool({ name: "glpi_list_ticket_items", arguments: { ticketId: 9 } })) as Result;
    assert.ok(!list.isError, list.content[0]?.text);
    assert.equal(list.structuredContent!.hidden, 1);
    const add = (await client.callTool({
      name: "glpi_v2_add_ticket_item", arguments: { ticketId: 9, itemtype: "Monitor", items_id: "#5" },
    })) as Result;
    assert.ok(!add.isError, add.content[0]?.text);
    assert.deepEqual(posts, [{ itemtype: "Monitor", items_id: 5 }]);
    await client.close();
  });

  it("tells a GLPI without the module apart from a ticket or item the user cannot see", async () => {
    const none = await connectCompat(routes(false).fetchImpl);
    const a = (await none.callTool({ name: "glpi_v2_list_ticket_items", arguments: { ticketId: 9 } })) as Result;
    assert.ok(a.isError);
    assert.match(a.content[0].text, /NexTool MCP Connect module/);
    await none.close();

    const hiddenTicket = await connectCompat(routes(false, false).fetchImpl);
    const b = (await hiddenTicket.callTool({ name: "glpi_v2_list_ticket_items", arguments: { ticketId: 9 } })) as Result;
    assert.match(b.content[0].text, /not found or not visible/);
    await hiddenTicket.close();

    const withModule = await connectCompat(routes(true).fetchImpl);
    const c = (await withModule.callTool({
      name: "glpi_v2_add_ticket_item", arguments: { ticketId: 9, itemtype: "Monitor", items_id: 99 },
    })) as Result;
    assert.ok(c.isError);
    assert.match(c.content[0].text, /Monitor 99, not found or not visible/);
    await withModule.close();
  });

  it("v1Compat serves glpi_get_asset_details from the v2 sections, with a note for the missing ones", async () => {
    const client = await connectCompat(async (url) => {
      const path = new URL(url).pathname.replace(/^\/api\.php(\/v2(\.\d+)?)?/, "");
      if (path === "/Assets/Computer/5") return json({ id: 5, name: "pc" });
      if (path === "/Assets/Computer/5/Volume") return json([{ id: 1, name: "C:" }]);
      return json({ status: "ERROR_ITEM_NOT_FOUND" }, 404);
    });
    const r = (await client.callTool({
      name: "glpi_get_asset_details", arguments: { asset_type: "Computer", assetId: 5, sections: ["disks", "networkports"] },
    })) as Result;
    assert.ok(!r.isError, r.content[0]?.text);
    const data = r.structuredContent!.data as Record<string, unknown>;
    assert.equal(data.name, "pc");
    assert.deepEqual(data._volumes, { rows: [{ id: 1, name: "C:" }] });
    assert.match(String(data._note), /networkports/);
    await client.close();
  });
});

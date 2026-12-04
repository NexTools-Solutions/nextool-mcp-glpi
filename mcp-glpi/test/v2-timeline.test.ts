/**
 * glpi_v2_* timeline writes and document download with what models actually send.
 *
 * Seen on GLPI 11.0.13 / 12.0.2 (2026-12): the v2 API answered 201 to a task written with actiontime,
 * users_id_tech and taskcategories_id and dropped them; the validation example of the tool's own description
 * (users_id_validate) got HTTP 500; and glpi_v2_download_document parsed the file as JSON, failed and repeated
 * the GET three times.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";

import { createGlpiServer, instanceFromConfig } from "../src/lib.js";
import { timelineInput } from "../src/itil-input.js";

let seq = 0;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0xff, 0x00, 0xe2]);

function glpi() {
  const calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, path: u.pathname, body });
    if (/\/Timeline\/(Task|Solution|Followup|Validation)$/.test(u.pathname) && method === "POST") return json({ id: 9 }, 201);
    if (/\/Timeline\/Validation\/5$/.test(u.pathname) && method === "PATCH") return json({ id: 5 });
    if (u.pathname.endsWith("/Management/Document/1/Download")) {
      return new Response(PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="termo.pdf"' },
      });
    }
    if (u.pathname.endsWith("/Management/Document/2/Download")) {
      return new Response("nome;valor\nação;1\n", { status: 200, headers: { "Content-Type": "text/csv; charset=utf-8" } });
    }
    if (u.pathname.endsWith("/Management/Document/2")) return json({ id: 2, name: "Planilha", filename: "planilha.csv" });
    if (u.pathname.endsWith("/Management/Document/3")) return new Response("<html>login</html>", { status: 200 });
    return json({ title: "not found" }, 404);
  };
  return { calls, fetchImpl };
}

async function connect(fetchImpl: FetchImpl) {
  const n = ++seq;
  const instance = instanceFromConfig({
    id: `v2-timeline-${process.pid}-${n}`,
    v2: { url: "https://glpi.example.com", accessTokenProvider: async () => ({ token: "tok" }), cacheKey: `v2-tl-${n}` },
  });
  const { server } = createGlpiServer(instance, { fetchImpl });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "v2-timeline", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
const T = { itemtype: "Ticket", itemId: 77 };

describe("glpi_v2 timeline writes", () => {
  it("add_task converts the v1 names, leaves the parent to the path and makes is_private a boolean", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({
      name: "glpi_v2_add_task",
      arguments: { ...T, input: { content: "x", tickets_id: 77, actiontime: 3600, users_id_tech: 5, groups_id_tech: 2, taskcategories_id: 15, is_private: 1, state: 1 } },
    })) as Res;
    assert.equal(res.isError, undefined, res.content[0]?.text);
    assert.deepEqual(g.calls.find((c) => c.method === "POST")?.body, {
      content: "x", duration: 3600, user_tech: 5, group_tech: 2, category: 15, is_private: true, state: 1,
    });
    await client.close();
  });

  it("add_solution converts solutiontypes_id, add_followup converts requesttypes_id", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({ name: "glpi_v2_add_solution", arguments: { ...T, input: { content: "s", solutiontypes_id: 8 } } });
    await client.callTool({ name: "glpi_v2_add_followup", arguments: { ...T, input: { content: "f", requesttypes_id: 1, is_private: 0 } } });
    const posts = g.calls.filter((c) => c.method === "POST").map((c) => c.body);
    assert.deepEqual(posts, [{ content: "s", type: 8 }, { content: "f", request_type: 1, is_private: false }]);
    await client.close();
  });

  it("add_validation turns the GLPI 10 and 11 v1 shapes into requested_approver_*", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({ name: "glpi_v2_add_validation", arguments: { ...T, input: { users_id_validate: 5, comment_submission: "ok?" } } });
    await client.callTool({ name: "glpi_v2_add_validation", arguments: { ...T, input: { itemtype_target: "Group", items_id_target: 3 } } });
    await client.callTool({ name: "glpi_v2_add_validation", arguments: { ...T, input: { requested_approver_type: "user", requested_approver_id: 7 } } });
    const posts = g.calls.filter((c) => c.method === "POST").map((c) => c.body);
    assert.deepEqual(posts, [
      { requested_approver_type: "User", requested_approver_id: 5, submission_comment: "ok?" },
      { requested_approver_type: "Group", requested_approver_id: 3 },
      { requested_approver_type: "User", requested_approver_id: 7 },
    ]);
    await client.close();
  });

  it("update_validation converts comment_validation", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    await client.callTool({
      name: "glpi_v2_update_validation",
      arguments: { ...T, validationId: 5, input: { status: 3, comment_validation: "Aprovado" } },
    });
    assert.deepEqual(g.calls.find((c) => c.method === "PATCH")?.body, { status: 3, approval_comment: "Aprovado" });
    await client.close();
  });

  it("timelineInput keeps the v2 name when both are given", () => {
    assert.deepEqual(timelineInput("task", { duration: 60, actiontime: 3600 }), { duration: 60 });
  });
});

describe("glpi_v2_download_document", () => {
  it("returns a binary file as base64 with its name, mime and size, in one GET", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_download_document", arguments: { documentId: 1 } })) as Res;
    assert.equal(res.isError, undefined, res.content[0]?.text);
    const out = JSON.parse(res.content[0].text) as Record<string, unknown>;
    assert.equal(out.filename, "termo.pdf");
    assert.equal(out.mime, "application/pdf");
    assert.equal(out.size, PDF.length);
    assert.equal(out.encoding, "base64");
    assert.deepEqual(new Uint8Array(Buffer.from(String(out.content), "base64")), PDF);
    assert.equal(g.calls.filter((c) => c.path.endsWith("/Download")).length, 1);
    await client.close();
  });

  it("returns a text file as utf8; with no file name in the answer it takes the document's", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_download_document", arguments: { documentId: 2 } })) as Res;
    const out = JSON.parse(res.content[0].text) as Record<string, unknown>;
    assert.equal(out.encoding, "utf8");
    assert.equal(out.content, "nome;valor\nação;1"); // the answer formatter trims trailing whitespace of text fields
    assert.equal(out.filename, "planilha.csv");
    await client.close();
  });

  it("a 2xx answer that is not JSON on a normal read fails once, without the three repeats", async () => {
    const g = glpi();
    const client = await connect(g.fetchImpl);
    const res = (await client.callTool({ name: "glpi_v2_get_document", arguments: { documentId: 3 } })) as Res;
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /not JSON/);
    assert.equal(g.calls.filter((c) => c.path.endsWith("/Management/Document/3")).length, 1);
    await client.close();
  });
});

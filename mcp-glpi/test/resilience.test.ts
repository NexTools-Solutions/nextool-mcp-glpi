/**
 * Failures that reached the assistant as wrong answers or as noise (hosted usage logs, 2026-11-22 to 2026-12-10).
 *
 * - glpi_list_timeline (v1) turned ANY failure of a part (expired session, timeout, GLPI error) into an empty part:
 *   "no followups" instead of an error.
 * - An expired v1 session went back to the assistant as "Retry the operation" (about 10 a day per active user).
 * - A revoked token was tried again on every call: 36 refused logins a day for 12 days.
 * - glpi_v2_get_me cost three requests on every call for a profile without the right to read users.
 * - A slow GLPI made one call last up to about two minutes (30 s timeout per attempt, three retries).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { glpiRequest, listTimelineParts } from "../src/glpi-client.js";
import { getMe } from "../src/glpi-v2-client.js";
import { retryBudget, TOTAL_TIMEOUT_MS } from "../src/retry-budget.js";

let seq = 0;

function v1(handler: (path: string, session: string | null) => Response | undefined) {
  const hits: string[] = [];
  let sessions = 0;
  const config = {
    baseUrl: "https://resilience.example.test",
    userToken: `tok-${process.pid}-${++seq}`,
    fetchImpl: async (url: string, init?: { headers?: Record<string, string> }) => {
      const u = new URL(url);
      hits.push(u.pathname);
      if (u.pathname.endsWith("/initSession")) {
        const r = handler("/initSession", null);
        if (r) return r;
        sessions++;
        return Response.json({ session_token: `s${sessions}` });
      }
      const r = handler(u.pathname.replace(/^\/apirest\.php/, ""), init?.headers?.["Session-Token"] ?? null);
      return r ?? Response.json(["ERROR_ITEM_NOT_FOUND", "not found"], { status: 404 });
    },
  };
  return { config, hits, sessions: () => sessions };
}

describe("v1 session and credentials", () => {
  it("an expired session is renewed once and the request repeated, without telling the assistant to retry", async () => {
    const g = v1((path, session) => {
      if (path === "/Ticket/5") {
        return session === "s1" ? Response.json(["ERROR_SESSION_TOKEN_INVALID", "session expired"], { status: 401 }) : Response.json({ id: 5 });
      }
      return undefined;
    });
    const r = await glpiRequest<{ id: number }>(g.config, "GET", "/Ticket/5");
    assert.equal(r.id, 5);
    assert.equal(g.sessions(), 2);
    assert.equal(g.hits.filter((p) => p.endsWith("/Ticket/5")).length, 2);
  });

  it("a session GLPI no longer knows (400 ERROR_SESSION_TOKEN_MISSING, an expired session) is renewed too", async () => {
    const g = v1((path, session) =>
      path === "/Ticket/8"
        ? session === "s1"
          ? Response.json(["ERROR_SESSION_TOKEN_MISSING", "parameter session_token is missing or empty"], { status: 400 })
          : Response.json({ id: 8 })
        : undefined,
    );
    const r = await glpiRequest<{ id: number }>(g.config, "GET", "/Ticket/8");
    assert.equal(r.id, 8);
    assert.equal(g.sessions(), 2);
  });

  it("a session refused again right after a new login is an error that says why, after one renewal only", async () => {
    const g = v1((path) => (path === "/Ticket/6" ? Response.json(["ERROR", "no"], { status: 401 }) : undefined));
    await assert.rejects(glpiRequest(g.config, "GET", "/Ticket/6"), /again right after a new login/);
    assert.equal(g.sessions(), 2);
  });

  it("a refused login explains the cause and is not sent to GLPI again for a while", async () => {
    const g = v1((path) =>
      path === "/initSession" ? Response.json(["ERROR_GLPI_LOGIN_USER_TOKEN", "parameter user_token seems invalid"], { status: 401 }) : undefined,
    );
    await assert.rejects(glpiRequest(g.config, "GET", "/Ticket/7"), (e: Error) => {
      assert.match(e.message, /^GLPI initSession failed: 401 – GLPI refused the API credentials/);
      assert.match(e.message, /user_token seems invalid/);
      assert.match(e.message, /nothing is sent to GLPI again for the next 5 minutes/);
      return true;
    });
    await assert.rejects(glpiRequest(g.config, "GET", "/Ticket/7"), /refused the API credentials/);
    assert.equal(g.hits.length, 1, "the second call must not reach GLPI");
  });
});

describe("v1 timeline", () => {
  const parts = (over: Record<string, Response>) => (path: string) => {
    for (const [k, r] of Object.entries(over)) if (path.endsWith(k)) return r.clone();
    if (/\/Ticket\/9\/(ITILFollowup|TicketTask|ITILSolution|TicketValidation)$/.test(path)) {
      return Response.json(path.endsWith("ITILFollowup") ? [{ id: 1, date: "2026-12-01 10:00:00", content: "a" }] : []);
    }
    return undefined;
  };

  it("a part the user may not read is left out and named in omitted", async () => {
    const g = v1(parts({ TicketTask: Response.json(["ERROR_RIGHT_MISSING", "no right"], { status: 403 }) }));
    const r = await listTimelineParts(g.config, "Ticket", 9);
    assert.equal(r.entries.length, 1);
    assert.deepEqual(r.omitted, ["task"]);
  });

  it("an item that does not exist is an error, not four parts without right", async () => {
    const g = v1(() => undefined); // every path: 404
    await assert.rejects(listTimelineParts(g.config, "Ticket", 404404), /404/);
  });

  it("any other failure of a part is an error, not an empty timeline", async () => {
    const g = v1(parts({ ITILFollowup: Response.json(["ERROR", "bad request"], { status: 400 }) }));
    await assert.rejects(listTimelineParts(g.config, "Ticket", 9), /400/);
  });
});

describe("v2 get_me and the time budget", () => {
  it("get_me remembers that /User/Me is forbidden for the credential and goes to the session at once", async () => {
    const hits: string[] = [];
    const cfg = {
      baseUrl: "https://me.example.test",
      accessTokenProvider: async () => ({ token: "t" }),
      cacheKey: `me-${process.pid}-${++seq}`,
      fetchImpl: async (url: string) => {
        const p = new URL(url).pathname;
        hits.push(p);
        if (p.endsWith("/Administration/User/Me")) return Response.json({ status: "ERROR_RIGHT_MISSING" }, { status: 403 });
        if (/\/session$/i.test(p)) return Response.json({ user_id: 7, name: "maria" });
        if (p.endsWith("/Administration/User/7")) return Response.json({ status: "ERROR_RIGHT_MISSING" }, { status: 403 });
        return Response.json({}, { status: 404 });
      },
    };
    const first = await getMe(cfg as never);
    const second = await getMe(cfg as never);
    assert.equal(first.id, 7);
    assert.deepEqual(second, first);
    assert.equal(hits.filter((p) => p.endsWith("/User/Me")).length, 1);
  });

  it("a retry starts only when a whole attempt still fits in the total time", () => {
    let t = 0;
    const b = retryBudget(() => t);
    assert.equal(b.canRetry(1000), true, "a fast failure is retried");
    t = 30_000; // the first attempt ran into its own 30 s timeout
    assert.equal(b.canRetry(1000), TOTAL_TIMEOUT_MS >= 61_000);
  });
});

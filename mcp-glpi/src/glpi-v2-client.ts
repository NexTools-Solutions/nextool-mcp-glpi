/**
 * HTTP client for the GLPI 11 REST API v2 (High-level API).
 *
 * Features:
 *   - OAuth2 Password grant with token TTL cache
 *   - Automatic retry with exponential backoff (401/429/5xx)
 *   - Configurable timeout (default 30 s)
 *   - Typed error class (GlpiV2ApiError)
 *   - ID sanitisation via encodeURIComponent
 *   - Support for all v2 controllers (/Assistance, /Administration, etc.)
 *   - Injectable fetch (`config.fetchImpl`); redirects are never followed
 *   - Requests only reach the host of GLPI_V2_URL (no absolute URLs elsewhere)
 *
 * Environment tunables:
 *   GLPI_MAX_RETRIES — max retry attempts (default 3)
 *   GLPI_TIMEOUT     — request timeout in ms  (default 30000)
 */

import {
  BACKOFF_BASE,
  GlpiHttpError,
  TIMEOUT_MS,
  assertNotRedirect,
  MAX_RETRIES,
  backoffDelay,
  fetchFn,
  fetchWithTimeout,
  isRetryable,
  sanitizeId as id,
  sleep,
  trimSlash,
  withQs,
  type FetchImpl,
  type RequestInitLike,
} from "@nextoolsolutions/mcp-glpi-core";
import { credentialKey } from "./instance.js";
import { retryBudget } from "./retry-budget.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type GlpiV2Config = {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  username: string;
  password: string;
  scope?: string;
  /** API version in path (e.g. "v2" or "v2.2"). Default "v2" uses latest minor. */
  apiVersion?: string;
  /**
   * fetch used for the token and every request (default: global fetch).
   * Always called with `redirect: "manual"`; a 3xx becomes GlpiRedirectError.
   */
  fetchImpl?: FetchImpl;
  /**
   * Supplies the access token instead of the password grant: a host that already
   * holds (or can mint) a token for the user sets this, with `cacheKey`. Then
   * clientId, clientSecret, username and password are not used.
   */
  accessTokenProvider?: AccessTokenProvider;
  /**
   * Stable, non-secret identity of whoever the provider issues tokens for (e.g.
   * "u12-main"). Required with `accessTokenProvider`: per-credential caches are
   * keyed by it, so two users never share a token.
   */
  cacheKey?: string;
};

/**
 * Returns an access token for the GLPI API v2. `force` is true right after GLPI
 * answered 401 with the previous token: the provider must not return it again.
 * `expiresAt` is a Unix time in milliseconds; without it the token is kept for
 * a short while only.
 */
export type AccessTokenProvider = (opts: { force: boolean }) => Promise<{ token: string; expiresAt?: number }>;

export class GlpiV2ApiError extends GlpiHttpError {
  constructor(message: string, status: number, method: string, path: string) {
    super(message, status, method, path, "GlpiV2ApiError");
  }
}

const CRUD_REFUSAL = /^Failed to (create|update|delete) item\(s\)$/;

function plainMessage(s: string): string {
  return s
    .replace(/<[^>]*>/g, " ")
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * GLPI's HL API answers EVERY refused create/update/delete with `500 "Failed to <action> item(s)"` and the
 * reason in `additional_messages` (the messages GLPI would show in its own UI: item already solved, mandatory
 * fields of the template, a plugin rule...). It is a business refusal, not a server failure: the text below puts
 * the reason first so the assistant tells the user why, and says that nothing was saved. Null for any other answer.
 */
export function describeCrudRefusal(text: string): string | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const b = body as { title?: unknown; additional_messages?: unknown };
  const m = typeof b.title === "string" ? CRUD_REFUSAL.exec(b.title) : null;
  if (!m) return null;
  const action = m[1];
  const reasons = (Array.isArray(b.additional_messages) ? b.additional_messages : [])
    .map((x) => (x && typeof x === "object" && typeof (x as { message?: unknown }).message === "string"
      ? plainMessage((x as { message: string }).message) : ""))
    .filter((s) => s.length > 0);
  const unchanged = action === "create" ? "nothing was saved" : "the item was not changed";
  if (reasons.length === 0) {
    return `GLPI refused to ${action} the item and gave no reason (a GLPI rule, not a server failure; ${unchanged}). ` +
      "Common causes: the item's status (already solved or closed), mandatory fields of the ticket template, a plugin rule " +
      "or a right the user lacks. Tell the user and do not retry the same request.";
  }
  const hints: string[] = [];
  const all = reasons.join(" ");
  if (/mandatory|obrigat/i.test(all)) {
    hints.push("Fill the mandatory fields of the parent ticket/change/problem first (its template defines them), then try again.");
  }
  if (/already solved|j[aá] est[aá] solucionad/i.test(all)) {
    hints.push("The item already has a solution: read its timeline instead of adding another one.");
  }
  return `GLPI refused to ${action} the item: "${reasons.join(" | ")}" (a GLPI rule, not a server failure; ${unchanged}). ` +
    (hints.length > 0 ? `${hints.join(" ")} ` : "") + "Tell the user this reason and do not retry the same request.";
}

function queryParam(path: string, name: string): string | undefined {
  const q = path.indexOf("?");
  if (q < 0) return undefined;
  return new URLSearchParams(path.slice(q + 1)).get(name) ?? undefined;
}

/** Property names compared in an RSQL filter (quoted values removed first). */
export function rsqlProperties(filter: string): string[] {
  const bare = filter.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, "''");
  const out = new Set<string>();
  for (const m of bare.matchAll(/(?:^|[;,(])\s*([A-Za-z_][\w.]*)\s*(?:==|!=|=[a-z]+=)/g)) out.add(m[1]);
  return [...out];
}

/**
 * The API v2 IGNORES a filter on a property its schema does not have (no error: the answer is the unfiltered
 * list), and comparing a whole object (`status==2`) is ignored too. Checked against the items returned: they carry
 * every property of the schema (null included). Returns the explanation, or null when the filter is fine or there
 * is nothing to compare with (no items: a filter that was ignored would have returned some).
 */
export function ignoredFilterProblem(filter: string, rows: unknown): string | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const items = rows.filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r));
  if (items.length === 0) return null;
  const roots = new Set<string>();
  const objects = new Set<string>();
  const leaves = new Set<string>();
  const walk = (v: unknown, prefix: string, depth: number) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x, prefix, depth);
      return;
    }
    if (!v || typeof v !== "object") {
      if (prefix) leaves.add(prefix);
      return;
    }
    if (prefix) objects.add(prefix);
    if (depth > 2) return;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, prefix ? `${prefix}.${k}` : k, depth + 1);
  };
  for (const it of items) {
    for (const k of Object.keys(it)) roots.add(k);
    walk(it, "", 0);
  }
  const bad: string[] = [];
  for (const p of rsqlProperties(filter)) {
    // Added by this package to every ITIL listing (nextool-mcp-glpi#5); a field of GLPI's ITIL schema in 11 and 12.
    if (p === "is_deleted") continue;
    const root = p.split(".")[0];
    if (!roots.has(root)) bad.push(`"${p}" is not a field of these items`);
    else if (objects.has(p) && !leaves.has(p)) {
      bad.push(`"${p}" is an object: compare one of its fields instead (e.g. "${p}.id")`);
    }
  }
  if (bad.length === 0) return null;
  const known = [...new Set([...leaves].filter((k) => k.split(".").length <= 2))].sort().slice(0, 60);
  return `filter not applied: the API v2 ignores, without an error, a filter on a field it does not know, so the ` +
    `answer would be the UNFILTERED list. ${bad.join("; ")}. Fields you can filter on: ${known.join(", ")}. ` +
    "Fix the filter and call again.";
}

/** ITIL item types supported by the v2 API. */
export type ITILItemtype = "Ticket" | "Change" | "Problem";

// ---------------------------------------------------------------------------
// Token cache with TTL
// ---------------------------------------------------------------------------

// One OAuth token per credential (URL + client + user): the HTTP entry serves
// many instances from one process.
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

function tokenKey(config: GlpiV2Config): string {
  if (config.accessTokenProvider) {
    if (!config.cacheKey) throw new Error("GLPI v2: accessTokenProvider requires cacheKey");
    return credentialKey("v2-provider", trimSlash(config.baseUrl), config.cacheKey);
  }
  return credentialKey("v2", trimSlash(config.baseUrl), config.clientId, config.clientSecret, config.username, config.password, config.scope);
}

/** Lifetime of a provider token that came without `expiresAt`. */
const PROVIDER_DEFAULT_TTL_MS = 5 * 60 * 1000;
/** Keys whose token GLPI refused (401): the next provider call is forced. */
const refusedTokens = new Set<string>();
/** One provider call per credential at a time: parallel tool calls share it. */
const providerCalls = new Map<string, Promise<string>>();

async function tokenFromProvider(config: GlpiV2Config, key: string): Promise<string> {
  const pending = providerCalls.get(key);
  if (pending) return pending;
  const call = (async () => {
    const force = refusedTokens.has(key);
    const issued = await config.accessTokenProvider!({ force });
    if (!issued || typeof issued.token !== "string" || issued.token === "") {
      throw new GlpiV2ApiError("OAuth2 token: the access token provider returned no token", 0, "POST", "/api.php/token");
    }
    refusedTokens.delete(key);
    const expiresAt = typeof issued.expiresAt === "number" && Number.isFinite(issued.expiresAt)
      ? issued.expiresAt - 60_000
      : Date.now() + PROVIDER_DEFAULT_TTL_MS;
    accessTokens.set(key, { token: issued.token, expiresAt: Math.max(expiresAt, Date.now() + 10_000) });
    return issued.token;
  })();
  providerCalls.set(key, call);
  try {
    return await call;
  } finally {
    providerCalls.delete(key);
  }
}

/** Cache key of a v2 credential (URL + client + user): per-credential caches outside this module use it. */
export function v2CredentialKey(config: GlpiV2Config): string {
  return tokenKey(config);
}

function validToken(config: GlpiV2Config): string | null {
  const entry = accessTokens.get(tokenKey(config));
  return entry && Date.now() < entry.expiresAt ? entry.token : null;
}

function clearToken(config: GlpiV2Config): void {
  const key = tokenKey(config);
  accessTokens.delete(key);
  if (config.accessTokenProvider) refusedTokens.add(key);
}

// ---------------------------------------------------------------------------
// API base resolution
// ---------------------------------------------------------------------------

function getApiVersion(config: GlpiV2Config): string {
  return config.apiVersion?.replace(/^\/?|\/?$/g, "") || "v2";
}

function getApiBase(config: GlpiV2Config): { base: string; prefix: string } {
  const base = trimSlash(config.baseUrl);
  const match = base.match(/^(.*?)(\/api\.php\/v[\d.]+)\/?$/);
  if (match) {
    return { base: match[1], prefix: match[2].replace(/\/$/, "") };
  }
  const version = getApiVersion(config);
  return { base, prefix: `/api.php/${version}` };
}

// ---------------------------------------------------------------------------
// OAuth2 token
// ---------------------------------------------------------------------------

export async function getAccessToken(config: GlpiV2Config): Promise<string> {
  const valid = validToken(config);
  if (valid) return valid;

  if (config.accessTokenProvider) return tokenFromProvider(config, tokenKey(config));

  const { base } = getApiBase(config);
  const url = `${base}/api.php/token`;
  const body = new URLSearchParams({
    grant_type: "password",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    username: config.username,
    password: config.password,
    scope: config.scope ?? "api",
  }).toString();

  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    "User-Agent": "GLPI-MCP-V2/2.0 (mcp-server)",
    Accept: "application/json",
  };

  const res = await fetchFn(url, { method: "POST", headers, body }, config.fetchImpl);
  const text = await res.text();
  if (!res.ok) {
    throw new GlpiV2ApiError(
      `OAuth2 token: ${res.status} ${res.statusText} – ${text}`,
      res.status, "POST", "/api.php/token",
    );
  }

  const data = JSON.parse(text) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new GlpiV2ApiError("OAuth2 token: access_token not returned", 0, "POST", "/api.php/token");
  }

  // Use expires_in (seconds) with a 60 s safety margin
  const ttlMs = data.expires_in ? (data.expires_in - 60) * 1000 : 3600 * 1000;
  accessTokens.set(tokenKey(config), { token: data.access_token, expiresAt: Date.now() + Math.max(ttlMs, 10_000) });
  return data.access_token;
}

// ---------------------------------------------------------------------------
// URL resolution — only the configured GLPI host
// ---------------------------------------------------------------------------

/** "https:", "mailto:", "//host": anything that is not a path on the GLPI host. */
const ABSOLUTE_URL = /^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i;

/**
 * Builds the request URL from a path relative to the API (or to the GLPI root
 * when `raw`). An absolute URL is accepted only when it points at the same
 * origin as GLPI_V2_URL; anything else would let a caller send the OAuth
 * bearer token to another host (SSRF), so it is refused before any request.
 */
/**
 * Routes added in API 2.3 (asset details, the NexTool MCP Connect routes) are 404 on a connection pinned to
 * v2.0, v2.1 or v2.2 (deprecated, still served by GLPI 11). For those the major alone is asked: GLPI answers with
 * its latest 2.x, which is 2.3 on GLPI 11 and 12. Other pins (v2.3, v3...) are left as they are.
 */
export function atLeastV23(prefix: string): string {
  const m = prefix.match(/^\/api\.php\/v2\.([0-2])(?:\.\d+)?$/);
  return m ? "/api.php/v2" : prefix;
}

export function resolveV2Url(config: GlpiV2Config, method: string, path: string, raw = false, v23 = false): string {
  const got = getApiBase(config);
  const base = got.base;
  const prefix = v23 ? atLeastV23(got.prefix) : got.prefix;
  let allowed: URL;
  try {
    allowed = new URL(base);
  } catch {
    throw new GlpiV2ApiError("GLPI v2: GLPI_V2_URL is missing or not a valid URL", 0, method, "");
  }

  if (ABSOLUTE_URL.test(path)) {
    let target: URL;
    try {
      target = new URL(path, allowed);
    } catch {
      throw new GlpiV2ApiError("GLPI v2: invalid absolute URL refused", 0, method, "(absolute URL)");
    }
    if (target.origin !== allowed.origin) {
      throw new GlpiV2ApiError(
        `GLPI v2: absolute URL refused, host ${target.host || "(none)"} is not the GLPI_V2_URL host ${allowed.host}`,
        0, method, "(absolute URL)",
      );
    }
    return target.toString();
  }

  const relative = path.startsWith("/") ? path : `/${path}`;
  const url = `${base}${raw ? "" : prefix}${relative}`;
  // Defence in depth: whatever the path holds, the result must stay on the GLPI host.
  if (new URL(url).origin !== allowed.origin) {
    throw new GlpiV2ApiError("GLPI v2: path resolves outside the GLPI_V2_URL host, refused", 0, method, "(invalid path)");
  }
  return url;
}

// ---------------------------------------------------------------------------
// Core request with retry + timeout
// ---------------------------------------------------------------------------

export async function glpiV2Request<T = unknown>(
  config: GlpiV2Config,
  method: string,
  path: string,
  body?: unknown,
  opts?: { raw?: boolean; v23?: boolean; trustedFilter?: boolean },
): Promise<T> {
  const url = resolveV2Url(config, method, path, opts?.raw === true, opts?.v23 === true);

  const hasBody = body !== undefined && body !== null;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "GLPI-MCP-V2/2.0 (mcp-server)",
  };

  let lastError: Error | undefined;
  const budget = retryBudget();

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // (Re)acquire token — handles expiry / 401 retry
    const token = await getAccessToken(config);
    headers["Authorization"] = `Bearer ${token}`;

    const bodyStr =
      method === "GET" || method === "HEAD"
        ? undefined
        : hasBody ? JSON.stringify(body) : undefined;
    if (bodyStr !== undefined) headers["Content-Type"] = "application/json";

    const init: RequestInitLike = { method, headers, body: bodyStr };

    try {
      const res = await fetchWithTimeout(url, init, config.fetchImpl);

      const text = await res.text();

      // 401 → clear token and retry once
      if (res.status === 401) {
        clearToken(config);
        if (attempt < MAX_RETRIES) {
          lastError = new GlpiV2ApiError(
            `GLPI v2 ${method} ${path}: 401 Unauthorized – ${text}`,
            401, method, path,
          );
          await sleep(BACKOFF_BASE);
          continue;
        }
      }

      if (!res.ok) {
        const refusal = describeCrudRefusal(text);
        // A GET whose filter compares a field GLPI cannot filter on (a list such as `team`) ends in a generic 500.
        const filterHint = !refusal && method === "GET" && res.status >= 500 && queryParam(path, "filter")
          ? " The filter may compare a field GLPI cannot filter on (a list such as team): simplify the filter and try again."
          : "";
        const err = new GlpiV2ApiError(
          refusal
            ? `GLPI v2 ${method} ${path}: ${res.status} – ${refusal}`
            : `GLPI v2 ${method} ${path}: ${res.status} ${res.statusText}${text ? ` – ${text}` : ""}${filterHint}`,
          res.status, method, path,
        );
        // A POST that failed with 5xx may already have been written (the item exists, the
        // answer broke): repeating it can duplicate the item, and a refused body fails again.
        // A GLPI refusal (any method) is final: the same request is refused again.
        if (
          attempt < MAX_RETRIES && !refusal && isRetryable(res.status) && !(method === "POST" && res.status >= 500) &&
          budget.canRetry(backoffDelay(attempt))
        ) {
          lastError = err;
          await sleep(backoffDelay(attempt));
          continue;
        }
        throw err;
      }

      if (!text) return undefined as T;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // A 2xx that is not JSON (a file, an HTML page) is final: repeating the request gives the same bytes.
        throw new GlpiV2ApiError(
          `GLPI v2 ${method} ${path}: ${res.status} answer is not JSON (${text.slice(0, 40).replace(/\s+/g, " ")}…)`,
          res.status, method, path,
        );
      }
      const filter = method === "GET" && !opts?.trustedFilter ? queryParam(path, "filter") : undefined;
      if (filter) {
        const problem = ignoredFilterProblem(filter, parsed);
        if (problem) throw new GlpiV2ApiError(`GLPI v2 ${method} ${path}: ${problem}`, 400, method, path);
      }
      return parsed as T;
    } catch (e) {
      // Typed GLPI answers (incl. a refused redirect) are final; only network errors retry.
      if (e instanceof GlpiHttpError) throw e;
      lastError = e instanceof Error ? e : new Error(String(e));
      if (attempt < MAX_RETRIES && budget.canRetry(backoffDelay(attempt))) {
        await sleep(backoffDelay(attempt));
        continue;
      }
    }
  }

  throw lastError ?? new Error("GLPI v2 request failed");
}

// ===========================================================================
// Entity — /Administration/Entity
// ===========================================================================

export function listEntities(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Administration/Entity", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getEntity(cfg: GlpiV2Config, entityId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Administration/Entity/${id(entityId)}`);
}

/**
 * Writable properties of the v2 Entity schema besides name, comment and parent (GLPI 11): address, contact and
 * notification e-mails. They used to be left out of the body, so an entity was created without them.
 */
const ENTITY_FIELDS = [
  "registration_number", "address", "postcode", "town", "city", "state", "country", "latitude", "longitude", "altitude",
  "website", "phone", "fax", "email", "admin_email", "admin_email_name", "from_email", "from_email_name",
  "noreply_email", "noreply_email_name", "replyto_email", "replyto_email_name", "notification_subject_tag",
];

function entityExtra(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // v1 calls the city "town".
  if (data.town !== undefined && data.city === undefined) out.city = data.town;
  for (const k of ENTITY_FIELDS) if (k !== "town" && data[k] !== undefined) out[k] = data[k];
  return out;
}

export function createEntity(cfg: GlpiV2Config, data: Record<string, unknown>) {
  const body: Record<string, unknown> = { name: data.name, comment: data.comment ?? "", ...entityExtra(data) };
  const parentId = data.entities_id ?? (data.parent as { id?: number } | undefined)?.id;
  if (parentId !== undefined && parentId !== null) body.parent = { id: Number(parentId) };
  return glpiV2Request<unknown>(cfg, "POST", "/Administration/Entity", body);
}

export function updateEntity(cfg: GlpiV2Config, entityId: number | string, data: Record<string, unknown>) {
  const body: Record<string, unknown> = { ...entityExtra(data) };
  if (data.name !== undefined) body.name = data.name;
  if (data.comment !== undefined) body.comment = data.comment;
  const parentId = data.entities_id ?? (data.parent as { id?: number } | undefined)?.id;
  if (parentId !== undefined && parentId !== null) body.parent = { id: Number(parentId) };
  return glpiV2Request<unknown>(cfg, "PATCH", `/Administration/Entity/${id(entityId)}`, body);
}

export function deleteEntity(cfg: GlpiV2Config, entityId: number | string, force?: boolean) {
  const q = force ? "?force=true" : "";
  return glpiV2Request<unknown>(cfg, "DELETE", `/Administration/Entity/${id(entityId)}${q}`);
}

// ===========================================================================
// Ticket — /Assistance/Ticket
// ===========================================================================

export function listTickets(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Assistance/Ticket", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getTicket(cfg: GlpiV2Config, ticketId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Assistance/Ticket/${id(ticketId)}`);
}

export function createTicket(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Assistance/Ticket", data);
}

export function updateTicket(cfg: GlpiV2Config, ticketId: number | string, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "PATCH", `/Assistance/Ticket/${id(ticketId)}`, data);
}

export function deleteTicket(cfg: GlpiV2Config, ticketId: number | string, force?: boolean) {
  const q = force ? "?force=true" : "";
  return glpiV2Request<unknown>(cfg, "DELETE", `/Assistance/Ticket/${id(ticketId)}${q}`);
}

// ===========================================================================
// Change — /Assistance/Change
// ===========================================================================

export function listChanges(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Assistance/Change", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getChange(cfg: GlpiV2Config, changeId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Assistance/Change/${id(changeId)}`);
}

export function createChange(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Assistance/Change", data);
}

export function updateChange(cfg: GlpiV2Config, changeId: number | string, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "PATCH", `/Assistance/Change/${id(changeId)}`, data);
}

// ===========================================================================
// Problem — /Assistance/Problem
// ===========================================================================

export function listProblems(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Assistance/Problem", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getProblem(cfg: GlpiV2Config, problemId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Assistance/Problem/${id(problemId)}`);
}

export function createProblem(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Assistance/Problem", data);
}

export function updateProblem(cfg: GlpiV2Config, problemId: number | string, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "PATCH", `/Assistance/Problem/${id(problemId)}`, data);
}

// ===========================================================================
// Timeline — /Assistance/{itemtype}/{id}/Timeline
// ===========================================================================

export function listTimeline(cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string) {
  return glpiV2Request<unknown>(cfg, "GET", `/Assistance/${itemtype}/${id(itemId)}/Timeline`);
}

export function addFollowup(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  data: Record<string, unknown>,
) {
  return glpiV2Request<unknown>(
    cfg, "POST", `/Assistance/${itemtype}/${id(itemId)}/Timeline/Followup`, data,
  );
}

export function addSolution(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  data: Record<string, unknown>,
) {
  return glpiV2Request<unknown>(
    cfg, "POST", `/Assistance/${itemtype}/${id(itemId)}/Timeline/Solution`, data,
  );
}

export function addTask(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  data: Record<string, unknown>,
) {
  return glpiV2Request<unknown>(
    cfg, "POST", `/Assistance/${itemtype}/${id(itemId)}/Timeline/Task`, data,
  );
}

export function addValidation(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  data: Record<string, unknown>,
) {
  return glpiV2Request<unknown>(
    cfg, "POST", `/Assistance/${itemtype}/${id(itemId)}/Timeline/Validation`, data,
  );
}

export function updateValidation(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  validationId: number | string, data: Record<string, unknown>,
) {
  return glpiV2Request<unknown>(
    cfg, "PATCH",
    `/Assistance/${itemtype}/${id(itemId)}/Timeline/Validation/${id(validationId)}`,
    data,
  );
}

// ===========================================================================
// Team Members — /Assistance/{itemtype}/{id}/TeamMember
// ===========================================================================

export function listTeamMembers(cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string) {
  return glpiV2Request<unknown>(cfg, "GET", `/Assistance/${itemtype}/${id(itemId)}/TeamMember`);
}

export function addTeamMember(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  data: Record<string, unknown>,
) {
  return glpiV2Request<unknown>(
    cfg, "POST", `/Assistance/${itemtype}/${id(itemId)}/TeamMember`, data,
  );
}

/** GLPI removes a member by type, id and role in the body: there is no /TeamMember/{id} route (it answered 404). */
export function removeTeamMember(
  cfg: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string,
  member: { type: string; id: number; role: string },
) {
  return glpiV2Request<unknown>(
    cfg, "DELETE", `/Assistance/${itemtype}/${id(itemId)}/TeamMember`, member,
  );
}

// ===========================================================================
// Users — /Administration/User
// ===========================================================================

export function listUsers(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Administration/User", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getUser(cfg: GlpiV2Config, userId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Administration/User/${id(userId)}`);
}

/**
 * The connected user. GET /Administration/User/Me needs the OAuth "user" scope;
 * with the default "api" scope GLPI 11.0.7 answers 403 ERROR_RIGHT_MISSING, so
 * the user is then read through the session (user_id) instead. A profile without
 * the right to read users gets 403 on its own record too: the identity is then the
 * one the session gives (id, login, names), always that of the token's owner.
 */
/**
 * Credentials whose profile gets 403 on /Administration/User/Me (no right to read users): getMe then needs the
 * session and a second read, three requests on every call (95 calls of about 1.4 s on the hosted service). Kept an
 * hour per credential; the session path is taken at once.
 */
const meForbidden = new Map<string, number>();
const ME_FORBIDDEN_TTL_MS = 3_600_000;

export async function getMe(cfg: GlpiV2Config): Promise<Record<string, unknown>> {
  const key = v2CredentialKey(cfg);
  const known = (meForbidden.get(key) ?? 0) > Date.now();
  try {
    if (known) throw new GlpiV2ApiError("GLPI v2 GET /Administration/User/Me: 403 (remembered)", 403, "GET", "/Administration/User/Me");
    return await glpiV2Request<Record<string, unknown>>(cfg, "GET", "/Administration/User/Me");
  } catch (e) {
    if (!(e instanceof GlpiV2ApiError) || e.status !== 403) throw e;
    if (!known) {
      if (meForbidden.size > 1000) meForbidden.clear();
      meForbidden.set(key, Date.now() + ME_FORBIDDEN_TTL_MS);
    }
    const session = await getSession(cfg);
    const userId = Number(session?.user_id);
    if (!Number.isInteger(userId) || userId <= 0) throw e;
    let user: unknown;
    try {
      user = await glpiV2Request<unknown>(cfg, "GET", `/Administration/User/${userId}`);
    } catch (e2) {
      if (!(e2 instanceof GlpiV2ApiError) || e2.status !== 403) throw e2;
      const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      return {
        id: userId,
        username: text(session.name),
        firstname: text(session.first_name),
        realname: text(session.real_name),
        friendly_name: text(session.friendly_name),
        source: "session",
      };
    }
    const item = Array.isArray(user) ? user[0] : user;
    return { ...(typeof item === "object" && item !== null ? (item as Record<string, unknown>) : { id: userId }), source: "session" };
  }
}

/** v1 / form names the v2 schema calls otherwise; API v2 drops unknown properties without an error. */
function renamed(data: Record<string, unknown>, map: Record<string, string>): Record<string, unknown> {
  const out = { ...data };
  for (const [from, to] of Object.entries(map)) {
    if (from in out && !(to in out)) out[to] = out[from];
    if (from in out) delete out[from];
  }
  return out;
}

/** The login is `username` on API v2 (`name` on v1): sent as `name` it was dropped and the user had no login. */
const USER_V1 = { name: "username" };
/** The article text is `content` on API v2 (`answer` on v1): sent as `answer` the article was created empty. */
const KB_V1 = { answer: "content" };

export function createUser(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Administration/User", renamed(data, USER_V1));
}

export function updateUser(cfg: GlpiV2Config, userId: number | string, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "PATCH", `/Administration/User/${id(userId)}`, renamed(data, USER_V1));
}

// ===========================================================================
// Groups — /Administration/Group
// ===========================================================================

export function listGroups(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Administration/Group", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getGroup(cfg: GlpiV2Config, groupId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Administration/Group/${id(groupId)}`);
}

export function createGroup(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Administration/Group", data);
}

// ===========================================================================
// Knowledgebase — /Knowledgebase/Article & /Knowledgebase/Category
// ===========================================================================

export function listKBArticles(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Knowledgebase/Article", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getKBArticle(cfg: GlpiV2Config, articleId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Knowledgebase/Article/${id(articleId)}`);
}

export function createKBArticle(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Knowledgebase/Article", renamed(data, KB_V1));
}

export function updateKBArticle(cfg: GlpiV2Config, articleId: number | string, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "PATCH", `/Knowledgebase/Article/${id(articleId)}`, renamed(data, KB_V1));
}

export function listKBCategories(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Knowledgebase/Category", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getKBCategory(cfg: GlpiV2Config, categoryId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Knowledgebase/Category/${id(categoryId)}`);
}

// ===========================================================================
// Dropdowns — /Dropdowns/*
// ===========================================================================

export function listITILCategories(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Dropdowns/ITILCategory", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getITILCategory(cfg: GlpiV2Config, categoryId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Dropdowns/ITILCategory/${id(categoryId)}`);
}

export function listLocations(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Dropdowns/Location", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getLocation(cfg: GlpiV2Config, locationId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Dropdowns/Location/${id(locationId)}`);
}

export function listRequestTypes(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Dropdowns/RequestType", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

/** Solution types: /Dropdowns/SolutionType (API 2.2 and later). */
export function listSolutionTypes(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Dropdowns/SolutionType", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

/** Solution templates: /Dropdowns/SolutionTemplate (API 2.2). */
export function listSolutionTemplates(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Dropdowns/SolutionTemplate", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getSolutionTemplate(cfg: GlpiV2Config, templateId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Dropdowns/SolutionTemplate/${id(templateId)}`);
}

/** A followup or task template (API 2.2+), read so the MCP can apply it: API v2 does not. */
export function getTimelineTemplate(
  cfg: GlpiV2Config, kind: "FollowupTemplate" | "TaskTemplate", templateId: number | string,
) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Dropdowns/${kind}/${id(templateId)}`);
}

// ===========================================================================
// Documents — /Management/Document
// ===========================================================================

export function listDocuments(
  cfg: GlpiV2Config,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs("/Management/Document", {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

export function getDocument(cfg: GlpiV2Config, docId: number | string) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", `/Management/Document/${id(docId)}`);
}

export function createDocument(cfg: GlpiV2Config, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(cfg, "POST", "/Management/Document", data);
}

export interface DownloadedFile {
  bytes: Uint8Array;
  contentType: string;
  filename?: string;
}

/**
 * GET /Management/Document/{id}/Download returns the file itself, not JSON. Read as bytes through the global (or
 * injected) fetch: the core transport only exposes text(), which would mangle a binary file. Same guards as the
 * core: GLPI_V2_URL host only, redirects refused, GLPI_TIMEOUT, token renewed once on 401.
 */
export async function downloadDocument(cfg: GlpiV2Config, docId: number | string): Promise<DownloadedFile> {
  const path = `/Management/Document/${id(docId)}/Download`;
  const url = resolveV2Url(cfg, "GET", path);
  const impl: FetchImpl | undefined =
    cfg.fetchImpl ?? (typeof globalThis.fetch === "function" ? (u, i) => globalThis.fetch(u, i) : undefined);
  if (!impl) throw new Error("Downloading a document needs Node 18 or newer (global fetch).");
  for (let attempt = 0; ; attempt++) {
    const token = await getAccessToken(cfg);
    const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : undefined;
    try {
      const r = await impl(url, {
        method: "GET",
        headers: { Accept: "*/*", "User-Agent": "GLPI-MCP-V2/2.0 (mcp-server)", Authorization: `Bearer ${token}` },
        redirect: "manual",
        signal: controller?.signal,
      } as RequestInit);
      assertNotRedirect(
        { ok: r.ok, status: r.status, statusText: r.statusText, location: r.headers?.get?.("location") ?? null,
          type: r.type, text: () => r.text() } as Parameters<typeof assertNotRedirect>[0],
        "GET", url,
      );
      if (r.status === 401 && attempt === 0) {
        clearToken(cfg);
        continue;
      }
      if (!r.ok) {
        const text = await r.text().catch(() => "");
        throw new GlpiV2ApiError(
          `GLPI v2 GET ${path}: ${r.status} ${r.statusText}${text ? ` – ${text.slice(0, 500)}` : ""}`,
          r.status, "GET", path,
        );
      }
      const bytes = new Uint8Array(await r.arrayBuffer());
      const contentType = r.headers?.get?.("content-type") ?? "application/octet-stream";
      const disposition = r.headers?.get?.("content-disposition") ?? "";
      const star = disposition.match(/filename\*=(?:UTF-8'')?([^;]+)/i);
      const plain = disposition.match(/filename="?([^";]+)"?/i);
      let filename: string | undefined;
      try {
        filename = star ? decodeURIComponent(star[1].trim().replace(/^"|"$/g, "")) : plain?.[1]?.trim();
      } catch {
        filename = plain?.[1]?.trim();
      }
      return { bytes, contentType, filename };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

// ===========================================================================
// Rules — /Rule/Collection
// ===========================================================================

export function listRuleCollections(cfg: GlpiV2Config) {
  return glpiV2Request<unknown>(cfg, "GET", "/Rule/Collection");
}

export function listRules(
  cfg: GlpiV2Config,
  collection: string,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs(`/Rule/Collection/${id(ruleCollection(collection))}/Rule`, {
      filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort,
    }),
  );
}

/** The API names collections without the Rule prefix ("Ticket"); "RuleTicket", the class name, answered 404. */
function ruleCollection(name: string): string {
  return name.trim().replace(/^Rule(?=[A-Z])/, "");
}

export function getRule(cfg: GlpiV2Config, collection: string, ruleId: number | string) {
  return glpiV2Request<Record<string, unknown>>(
    cfg, "GET", `/Rule/Collection/${id(ruleCollection(collection))}/Rule/${id(ruleId)}`,
  );
}

export function createRule(cfg: GlpiV2Config, collection: string, data: Record<string, unknown>) {
  return glpiV2Request<unknown>(
    cfg, "POST", `/Rule/Collection/${id(ruleCollection(collection))}/Rule`, data,
  );
}

// ===========================================================================
// Session & Status
// ===========================================================================

/**
 * Session of the OAuth user. It lives under the API prefix (/api.php/v2.x/session);
 * before 3.4.0 it was requested at the GLPI root and always answered 404.
 */
export function getSession(cfg: GlpiV2Config) {
  return glpiV2Request<Record<string, unknown>>(cfg, "GET", "/session");
}

/**
 * GET /api.php/v2.x/status (was requested at the GLPI root: 404). That endpoint
 * needs the OAuth "status" scope; with the usual "api" scope GLPI answers 403,
 * and the check falls back to the session endpoint, which proves the API is up
 * and the credentials work.
 */
export async function healthCheck(cfg: GlpiV2Config): Promise<Record<string, unknown>> {
  try {
    const status = await glpiV2Request<unknown>(cfg, "GET", "/status");
    return typeof status === "object" && status !== null && !Array.isArray(status)
      ? (status as Record<string, unknown>)
      : { services: status };
  } catch (e) {
    if (!(e instanceof GlpiV2ApiError) || e.status !== 403) throw e;
    const session = await getSession(cfg);
    return {
      checked: "session",
      current_time: session?.current_time,
      note: "GET /status needs the OAuth 'status' scope; the API answered on /session instead.",
    };
  }
}

// ===========================================================================
// Assets (/Assets/{itemtype}) and, through the NexTool MCP Connect module,
// their history and linked ITIL items (nextool-mcp-glpi#4)
// ===========================================================================

export function listAssetsV2(
  cfg: GlpiV2Config,
  itemtype: string,
  p?: { filter?: string; start?: number; limit?: number; sort?: string },
) {
  return glpiV2Request<unknown>(
    cfg, "GET",
    withQs(`/Assets/${id(itemtype)}`, { filter: p?.filter, start: p?.start, limit: p?.limit, sort: p?.sort }),
  );
}

export function getAssetV2(cfg: GlpiV2Config, itemtype: string, assetId: number | string) {
  return glpiV2Request<unknown>(cfg, "GET", `/Assets/${id(itemtype)}/${id(assetId)}`);
}

/**
 * GLPI's API v2 has neither the history of an item nor the ITIL items linked to an asset. The NexTool MCP Connect
 * module adds both under /Nextool/mcpconnect (same rights as GLPI: read the asset, the History right, see each
 * ITIL item). A 404 there means either an asset the user cannot see or a GLPI without the module: the native
 * asset route tells which.
 */
async function mcpConnectRoute(
  cfg: GlpiV2Config,
  itemtype: string,
  assetId: number | string,
  sub: "History" | "Itil",
  qs: Record<string, string | number | undefined>,
): Promise<unknown> {
  try {
    return await glpiV2Request<unknown>(
      cfg, "GET", withQs(`/Nextool/mcpconnect/Asset/${id(itemtype)}/${id(assetId)}/${sub}`, qs), undefined, { v23: true },
    );
  } catch (e) {
    if (!(e instanceof GlpiV2ApiError)) throw e;
    if (e.status === 404) {
      try {
        await getAssetV2(cfg, itemtype, assetId);
      } catch {
        throw new GlpiV2ApiError(`${itemtype} ${assetId} not found or not visible to the connected user.`, 404, "GET", sub);
      }
      throw new GlpiV2ApiError(
        "This GLPI does not offer the asset history and linked ITIL items to API v2: they need the NexTool MCP Connect " +
          "module (free) active, in the version that adds them. The asset itself is readable with glpi_v2_get_asset.",
        404, "GET", sub,
      );
    }
    if (e.status === 403 && /ERROR_RIGHT_MISSING/.test(e.message) && !/Historical|cannot read/.test(e.message)) {
      throw new GlpiV2ApiError(
        "The connected user's profile lacks the NexTool MCP Connect right 'Connect your own AI assistant', which " +
          "these asset reads require.",
        403, "GET", sub,
      );
    }
    throw e;
  }
}

export function assetHistoryV2(cfg: GlpiV2Config, itemtype: string, assetId: number | string, p?: { start?: number; limit?: number }) {
  return mcpConnectRoute(cfg, itemtype, assetId, "History", { start: p?.start, limit: p?.limit });
}

export function assetItilV2(
  cfg: GlpiV2Config,
  itemtype: string,
  assetId: number | string,
  p?: { kind?: string; start?: number; limit?: number },
) {
  return mcpConnectRoute(cfg, itemtype, assetId, "Itil", { kind: p?.kind, start: p?.start, limit: p?.limit });
}

// ===========================================================================
// Totals — Content-Range of a one-row page
// ===========================================================================

/**
 * Number of items of a collection (optionally narrowed by an RSQL filter),
 * without transferring them: GLPI answers a paged GET with
 * `Content-Range: <from>-<to>/<total>`. One row is requested and the total is
 * read from that header. Undefined when GLPI sent no usable header.
 */
export async function countCollection(
  cfg: GlpiV2Config, path: string, filter?: string, opts?: { trustedFilter?: boolean },
): Promise<number | undefined> {
  let range: string | null = null;
  const inner: FetchImpl = cfg.fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  const capturing: FetchImpl = async (url, init) => {
    const res = await inner(url, init);
    range = res.headers?.get?.("content-range") ?? null;
    return res;
  };
  const rows = await glpiV2Request<unknown>({ ...cfg, fetchImpl: capturing }, "GET", withQs(path, { filter, limit: 1 }), undefined, opts);
  const m = /\/(\d+)\s*$/.exec(range ?? "");
  if (m) return Number(m[1]);
  // No header: an empty page is a certain zero, anything else is unknown.
  return Array.isArray(rows) && rows.length === 0 ? 0 : undefined;
}

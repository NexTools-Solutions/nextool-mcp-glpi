/**
 * HTTP client for the GLPI REST API.
 * Supports: (1) Classic API apirest.php and (2) API v1 (api.php/v1).
 * Authentication: user_token (Remote access key) + optional App-Token.
 *
 * Features:
 *   - Automatic retry with exponential backoff (429 / 5xx)
 *   - Configurable timeout (default 30 s)
 *   - Typed GlpiApiError for structured error handling
 *   - ID sanitization with encodeURIComponent
 *   - Node 16 fallback when globalThis.fetch is unavailable
 *   - Injectable fetch (`config.fetchImpl`); redirects are never followed
 *
 * Environment tunables:
 *   GLPI_MAX_RETRIES — max retry attempts (default 3)
 *   GLPI_TIMEOUT     — request timeout in ms  (default 30000)
 */

import {
  GlpiHttpError,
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

export type GlpiConfig = {
  baseUrl: string;
  userToken: string;
  appToken?: string;
  /**
   * fetch used for every request of this credential (default: global fetch).
   * Always called with `redirect: "manual"`; a 3xx becomes GlpiRedirectError.
   */
  fetchImpl?: FetchImpl;
};

export class GlpiApiError extends GlpiHttpError {
  constructor(message: string, status: number, method: string, path: string) {
    super(message, status, method, path, "GlpiApiError");
  }
}

// ---------------------------------------------------------------------------
// Core request helpers
// ---------------------------------------------------------------------------

const API_PREFIX_CLASSIC = "/apirest.php";

/** true if baseUrl is the v1 API (api.php/v1) */
function isV1Api(config: GlpiConfig): boolean {
  return config.baseUrl.includes("api.php/v1");
}

function getApiBase(config: GlpiConfig): string {
  const base = trimSlash(config.baseUrl);
  return isV1Api(config) ? base : base + API_PREFIX_CLASSIC;
}

// ---------------------------------------------------------------------------
// Session management
// ---------------------------------------------------------------------------

// One GLPI session per credential (URL + tokens): the HTTP entry serves many
// instances from one process, and two users of the same GLPI must not share a session.
const sessionTokens = new Map<string, string>();

function sessionKey(config: GlpiConfig): string {
  return credentialKey("v1", trimSlash(config.baseUrl), config.userToken, config.appToken);
}

/** Cache key of one v1 credential: per-user caches (names, session user) must never be shared. */
export function v1CredentialKey(config: GlpiConfig): string {
  return sessionKey(config);
}

async function initSession(config: GlpiConfig): Promise<string> {
  const baseUrl = trimSlash(config.baseUrl);
  const isV1 = isV1Api(config);
  const initPath = isV1 ? "/initSession" : API_PREFIX_CLASSIC + "/initSession";
  const url = baseUrl + initPath;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `user_token ${config.userToken}`,
  };
  if (config.appToken) headers["App-Token"] = config.appToken;
  const res = await fetchFn(
    url,
    { method: isV1 ? "POST" : "GET", headers, body: isV1 ? "{}" : undefined },
    config.fetchImpl,
  );
  const text = await res.text();
  if (!res.ok) {
    const method = isV1 ? "POST" : "GET";
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      const err = new GlpiApiError(
        `GLPI initSession failed: ${res.status} – GLPI refused the API credentials of this connection` +
          `${glpiReason(text) ? ` ("${glpiReason(text)}")` : ""}: the user token or the app token was revoked or ` +
          "changed, or the user was disabled or lost API access. Update the credentials of this connection; with " +
          `these, nothing is sent to GLPI again for the next ${Math.round(AUTH_FAILURE_TTL_MS / 60_000)} minutes.`,
        res.status, method, "/initSession",
      );
      authFailures.set(sessionKey(config), { until: Date.now() + AUTH_FAILURE_TTL_MS, err });
      throw err;
    }
    throw new GlpiApiError(`GLPI initSession failed: ${res.status}`, res.status, method, "/initSession");
  }
  const data = JSON.parse(text) as { session_token?: string };
  if (!data.session_token) throw new GlpiApiError("GLPI initSession: session_token not returned", 0, "GET", "/initSession");
  return data.session_token;
}

/** Text of a GLPI v1 error body (`["ERROR_CODE", "message"]`), cut short. */
function glpiReason(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return String(parsed[1] ?? parsed[0] ?? "").slice(0, 200);
  } catch {
    // not JSON
  }
  return "";
}

/**
 * Credentials GLPI refused at login, kept a few minutes (GLPI_AUTH_FAILURE_CACHE_MS, 5 min by default): an automation
 * kept calling the hosted service with a revoked token 36 times a day for 12 days, each call one more refused login
 * on the client's GLPI. The key holds the tokens, so new credentials are tried at once.
 */
const AUTH_FAILURE_TTL_MS = Math.max(0, parseInt(process.env.GLPI_AUTH_FAILURE_CACHE_MS ?? "300000", 10) || 0);
const authFailures = new Map<string, { until: number; err: GlpiApiError }>();

async function getSessionToken(config: GlpiConfig): Promise<string> {
  const key = sessionKey(config);
  const cached = sessionTokens.get(key);
  if (cached) return cached;
  const failed = authFailures.get(key);
  if (failed) {
    if (failed.until > Date.now()) throw failed.err;
    authFailures.delete(key);
  }
  if (authFailures.size > 1000) {
    for (const [k, v] of authFailures) if (v.until <= Date.now()) authFailures.delete(k);
  }
  const token = await initSession(config);
  sessionTokens.set(key, token);
  return token;
}

// ---------------------------------------------------------------------------
// Core API request with retry + timeout
// ---------------------------------------------------------------------------

export async function glpiRequest<T = unknown>(
  config: GlpiConfig,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  let sessionToken = await getSessionToken(config);
  const url = getApiBase(config) + (path.startsWith("/") ? path : `/${path}`);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Session-Token": sessionToken,
  };
  if (config.appToken) headers["App-Token"] = config.appToken;

  const init: RequestInitLike = {
    method,
    headers,
    body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
  };

  let lastError: Error | undefined;
  const budget = retryBudget();
  let renewed = false;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, init, config.fetchImpl);

      const text = await res.text();

      // Session expired (GLPI drops idle sessions): log in again once and repeat the request. GLPI refused it
      // before doing anything, so even a POST is safe to repeat. Before, the error went to the assistant with
      // "Retry the operation", and the timeline read it as "no entries".
      // GLPI answers 401 ERROR_SESSION_TOKEN_INVALID for a closed session, and 400 ERROR_SESSION_TOKEN_MISSING for
      // one it no longer knows (expired, its file collected): we always send the token, so both mean "log in again".
      if (res.status === 401 || (res.status === 400 && /ERROR_SESSION_TOKEN_(?:MISSING|INVALID)/.test(text))) {
        sessionTokens.delete(sessionKey(config));
        if (!renewed) {
          renewed = true;
          sessionToken = await getSessionToken(config);
          headers["Session-Token"] = sessionToken;
          attempt--;
          continue;
        }
        throw new GlpiApiError(
          "GLPI session expired or invalid (401), again right after a new login: the API client of this connection " +
            "may be restricted (IP range of the GLPI API client) or the user lost access.",
          401, method, path,
        );
      }

      // A page that starts past the last item: GLPI answers 400 ERROR_RANGE_EXCEED_TOTAL. For a listing that is an
      // empty page, not an error (the assistant paging on would otherwise stop with "bad request").
      if (res.status === 400 && method === "GET" && /ERROR_RANGE_EXCEED_TOTAL/.test(text)) {
        const total = Number((/:\s*(\d+)/.exec(text) ?? [])[1] ?? 0);
        return (/^\/search\//i.test(path) ? { totalcount: total, count: 0, data: [] } : []) as T;
      }

      if (!res.ok) {
        // Try to extract a clean error message from GLPI JSON response
        let errorMsg: string;
        try {
          const parsed = JSON.parse(text) as [string, string] | { message?: string };
          if (Array.isArray(parsed)) {
            errorMsg = parsed[1] ?? parsed[0] ?? text;
            // Keep GLPI's code (ERROR_*): it names the cause (ERROR_FIELD_NOT_FOUND, ERROR_RIGHT_MISSING...) and
            // is what callers and the hosted service's log match on.
            if (parsed[0] && parsed[1] && !String(parsed[1]).includes(String(parsed[0]))) {
              errorMsg = `${parsed[1]} [${parsed[0]}]`;
            }
          } else {
            errorMsg = parsed.message ?? text;
          }
        } catch {
          errorMsg = text;
        }

        const err = new GlpiApiError(
          `GLPI ${method} ${path}: ${res.status} – ${errorMsg}`,
          res.status, method, path,
        );
        // A POST that failed with 5xx may already have been written (the item exists, the
        // answer broke): repeating it can duplicate the item, and a refused body fails again.
        if (
          attempt < MAX_RETRIES && isRetryable(res.status) && !(method === "POST" && res.status >= 500) &&
          budget.canRetry(backoffDelay(attempt))
        ) {
          lastError = err;
          await sleep(backoffDelay(attempt));
          continue;
        }
        throw err;
      }

      if (!text) return undefined as T;
      return JSON.parse(text) as T;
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

  throw lastError ?? new Error("GLPI request failed");
}

// ---------------------------------------------------------------------------
// Ticket
// ---------------------------------------------------------------------------

/** Sort parameters of getAllItems: a column of the itemtype's table and a direction. */
export interface SortParams {
  sort?: string;
  order?: "ASC" | "DESC";
}

/** List tickets. range e.g. "0-49"; sort is a column name (date_mod, date, id, priority...). */
export async function listTickets(
  config: GlpiConfig,
  params?: { range?: string; expand_dropdowns?: boolean } & SortParams,
) {
  return glpiRequest<unknown[]>(
    config,
    "GET",
    withQs("/Ticket/", {
      range: params?.range,
      expand_dropdowns: params?.expand_dropdowns,
      sort: params?.sort,
      order: params?.order,
    }),
  );
}

/** Get a ticket by ID */
export async function getTicket(config: GlpiConfig, ticketId: number | string, params?: { expand_dropdowns?: boolean }) {
  return glpiRequest<Record<string, unknown>>(
    config,
    "GET",
    withQs(`/Ticket/${id(ticketId)}`, { expand_dropdowns: params?.expand_dropdowns }),
  );
}

/**
 * Several items of one itemtype in one request (GET /getMultipleItems), in the
 * order of `ids`. Used after a search to return full items instead of search
 * columns.
 */
export async function getMultipleItems(
  config: GlpiConfig,
  itemtype: string,
  ids: (number | string)[],
  params?: { expand_dropdowns?: boolean },
): Promise<Record<string, unknown>[]> {
  if (ids.length === 0) return [];
  const q = new URLSearchParams();
  ids.forEach((itemId, i) => {
    q.set(`items[${i}][itemtype]`, itemtype);
    q.set(`items[${i}][items_id]`, String(itemId));
  });
  if (params?.expand_dropdowns) q.set("expand_dropdowns", "true");
  const res = await glpiRequest<unknown>(config, "GET", `/getMultipleItems?${q.toString()}`);
  const rows = (Array.isArray(res) ? res : []).filter(
    (r): r is Record<string, unknown> => typeof r === "object" && r !== null && !Array.isArray(r),
  );
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  return ids.map((i) => byId.get(String(i))).filter((r): r is Record<string, unknown> => r !== undefined);
}

/** Create a ticket. input: { name, content, entities_id, _users_id_requester, ... } */
export async function createTicket(config: GlpiConfig, input: Record<string, unknown>) {
  const payload = { ...input };
  if (payload.users_id_requester !== undefined && payload._users_id_requester === undefined) {
    payload._users_id_requester = payload.users_id_requester;
  }
  return glpiRequest<{ id: number }>(config, "POST", "/Ticket/", { input: payload });
}

/** Update a ticket */
export async function updateTicket(config: GlpiConfig, ticketId: number | string, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "PUT", `/Ticket/${id(ticketId)}`, { input });
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 * Encodes search criteria as GLPI expects them in the query string, nested
 * groups included: {link: "AND", criteria: [{field: 4, ...}, {link: "OR", ...}]}
 * becomes criteria[i][criteria][j][field]=4 ... (before 3.4.0 a nested group
 * was sent as "[object Object]" and silently matched nothing).
 */
const SEARCH_HELP = "glpi_list_search_options lists the option IDs of an itemtype.";

/**
 * Checks criteria before GLPI sees them: GLPI answers a bare 400 ("Bad formatted criteria", "Invalid field ID")
 * for a field given by name, a missing searchtype or value, and does not check criteria after a nested group.
 */
export function checkCriteria(criteria: unknown, path = "criteria"): void {
  if (!Array.isArray(criteria)) throw new Error(`${path} must be an array of {field, searchtype, value, link}.`);
  criteria.forEach((c, i) => {
    const at = `${path}[${i}]`;
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error(`${at} must be an object {field, searchtype, value, link}.`);
    const o = c as Record<string, unknown>;
    if (o.link !== undefined && !/^(AND|OR)( NOT)?$/i.test(String(o.link))) {
      throw new Error(`${at}.link must be AND, OR, AND NOT or OR NOT.`);
    }
    if (Array.isArray(o.criteria)) {
      checkCriteria(o.criteria, `${at}.criteria`);
      return;
    }
    const field = typeof o.field === "string" ? o.field.trim() : o.field;
    if (!(typeof field === "number" && Number.isInteger(field)) && !(typeof field === "string" && /^(\d+|view|all)$/.test(field))) {
      throw new Error(
        `${at}.field must be the numeric search option ID (e.g. 12 for a ticket's status), not ${JSON.stringify(o.field)}. ${SEARCH_HELP}`,
      );
    }
    if (typeof o.searchtype !== "string" || !o.searchtype.trim()) {
      throw new Error(`${at}.searchtype is required: contains, equals, notequals, lessthan, morethan, under or notunder.`);
    }
    if (o.value === undefined || o.value === null) {
      throw new Error(`${at}.value is required (use "" with contains to match anything, or "NULL" with contains for empty).`);
    }
  });
}

export function appendCriteria(q: URLSearchParams, prefix: string, criteria: Record<string, unknown>[]): void {
  if (prefix === "criteria") checkCriteria(criteria);
  criteria.forEach((c, i) => {
    for (const [k, v] of Object.entries(c)) {
      // An undefined entry (a `link` omitted on the first criterion) must be
      // dropped, not stringified — GLPI rejects "link=undefined".
      if (v === undefined || v === null) continue;
      if (k === "criteria" && Array.isArray(v)) {
        appendCriteria(q, `${prefix}[${i}][criteria]`, v as Record<string, unknown>[]);
      } else {
        q.set(`${prefix}[${i}][${k}]`, typeof v === "object" ? JSON.stringify(v) : String(v));
      }
    }
  });
}

/** Raw answer of GET /search/:itemtype. */
export interface SearchResponse {
  totalcount?: number;
  count?: number;
  data?: Record<string, unknown>[];
  [k: string]: unknown;
}

/** Search with criteria. itemtype: Ticket, User, etc. sort = search option ID. */
export async function search(
  config: GlpiConfig,
  itemtype: string,
  params?: {
    range?: string;
    criteria?: Record<string, unknown>[];
    forcedisplay?: number[];
    sort?: number;
    order?: "ASC" | "DESC";
  },
): Promise<SearchResponse | undefined> {
  const q = new URLSearchParams();
  if (params?.range) q.set("range", params.range);
  if (params?.criteria?.length) appendCriteria(q, "criteria", params.criteria);
  if (params?.forcedisplay?.length) params.forcedisplay.forEach((f, i) => q.set(`forcedisplay[${i}]`, String(f)));
  if (params?.sort !== undefined) q.set("sort", String(params.sort));
  if (params?.order) q.set("order", params.order);
  const query = q.toString();
  return glpiRequest<SearchResponse>(config, "GET", `/search/${encodeURIComponent(itemtype)}` + (query ? `?${query}` : ""));
}

/**
 * Runs a search for the IDs (search option 2) in the requested order, then
 * fetches the full items with getMultipleItems — the result has the same shape
 * as a getAllItems listing, plus the search total.
 */
export async function searchItems(
  config: GlpiConfig,
  itemtype: string,
  params: {
    criteria?: Record<string, unknown>[];
    range?: string;
    sort?: number;
    order?: "ASC" | "DESC";
    expand_dropdowns?: boolean;
  },
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const res = await search(config, itemtype, {
    range: params.range,
    criteria: params.criteria,
    forcedisplay: [2],
    sort: params.sort,
    order: params.order,
  });
  const ids = (res?.data ?? []).map((r) => r["2"]).filter((v) => v !== undefined && v !== null) as (number | string)[];
  const rows = await getMultipleItems(config, itemtype, ids, { expand_dropdowns: params.expand_dropdowns });
  return { rows, total: typeof res?.totalcount === "number" ? res.totalcount : rows.length };
}

// ---------------------------------------------------------------------------
// ITILFollowup (comments)
// ---------------------------------------------------------------------------

/** Add a followup (comment) to an ITIL item */
export async function addFollowup(
  config: GlpiConfig,
  input: { itemtype: string; items_id: number | string; users_id?: number } & Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "POST", "/ITILFollowup", { input });
}

/** List followups for a ticket */
export async function listFollowups(config: GlpiConfig, ticketId: number | string, params?: { range?: string }) {
  return glpiRequest<unknown>(config, "GET", withQs(`/Ticket/${id(ticketId)}/ITILFollowup`, { range: params?.range }));
}

// ---------------------------------------------------------------------------
// Unified timeline
// ---------------------------------------------------------------------------

/** ITIL itemtypes that have a timeline. */
export type ITILItemtype = "Ticket" | "Change" | "Problem";

const TASK_ITEMTYPE: Record<ITILItemtype, string> = {
  Ticket: "TicketTask",
  Change: "ChangeTask",
  Problem: "ProblemTask",
};

export interface TimelineEntry {
  type: "followup" | "task" | "solution" | "validation";
  date: string | null;
  users_id?: unknown;
  content?: unknown;
  [k: string]: unknown;
}

/** Rows fetched per timeline part: a busy ticket has dozens of entries, not thousands. */
const TIMELINE_PART_RANGE = "0-999";

/**
 * Followups, tasks, solutions and validations of an ITIL item merged into one
 * chronological list — the v2 server has this, v1 forced four separate calls
 * and manual interleaving.
 *
 * Each part is fetched whole and `range` applies to the MERGED list: paging
 * each part separately (before 3.4.0) mixed time windows, so page 2 could hold
 * entries older than page 1. `order` "desc" puts the latest entry first.
 *
 * A sub-resource that the instance does not expose (validations exist only on
 * Ticket) is skipped rather than failing the whole timeline.
 */
export async function listTimeline(
  config: GlpiConfig,
  itemtype: ITILItemtype,
  itemId: number | string,
  params?: { range?: string; order?: "asc" | "desc" },
): Promise<TimelineEntry[]> {
  return (await listTimelineParts(config, itemtype, itemId, params)).entries;
}

/** Parts of the timeline: the API path segment and the name the tool reports when it is left out. */
const TIMELINE_PARTS = ["followup", "task", "solution", "validation"] as const;
export type TimelinePart = (typeof TIMELINE_PARTS)[number];

/**
 * The merged timeline and the parts GLPI would not show (`omitted`: no right on that part, 403, or 404).
 * Any other failure (expired session, timeout, GLPI error) is thrown: it used to become an empty part, and the
 * assistant then said the ticket had no followups.
 */
export async function listTimelineParts(
  config: GlpiConfig,
  itemtype: ITILItemtype,
  itemId: number | string,
  params?: { range?: string; order?: "asc" | "desc" },
): Promise<{ entries: TimelineEntry[]; omitted: TimelinePart[] }> {
  const omitted: TimelinePart[] = [];
  async function fetchPart(part: TimelinePart, sub: string): Promise<Record<string, unknown>[]> {
    try {
      const r = await glpiRequest<unknown>(
        config,
        "GET",
        withQs(`/${id(itemtype)}/${id(itemId)}/${sub}`, { range: TIMELINE_PART_RANGE }),
      );
      return Array.isArray(r) ? (r as Record<string, unknown>[]) : [];
    } catch (e) {
      if (e instanceof GlpiHttpError && (e.status === 403 || e.status === 404)) {
        omitted.push(part);
        return [];
      }
      throw e;
    }
  }

  const [followups, tasks, solutions, validations] = await Promise.all([
    fetchPart("followup", "ITILFollowup"),
    fetchPart("task", TASK_ITEMTYPE[itemtype]),
    fetchPart("solution", "ITILSolution"),
    // Tickets and changes have approvals (TicketValidation, ChangeValidation); problems have none.
    itemtype === "Ticket" || itemtype === "Change"
      ? fetchPart("validation", `${itemtype}Validation`)
      : Promise.resolve([]),
  ]);

  // Every part refused: GLPI answers the same for an item that does not exist. Reading the item itself tells the two
  // apart (its 404 / 403 is the error the assistant must see).
  if (omitted.length === (itemtype === "Ticket" || itemtype === "Change" ? 4 : 3)) {
    await glpiRequest<unknown>(config, "GET", `/${id(itemtype)}/${id(itemId)}`);
  }

  const entries: TimelineEntry[] = [
    ...followups.map((e) => ({ ...e, type: "followup" as const, date: dateOf(e) })),
    ...tasks.map((e) => ({ ...e, type: "task" as const, date: dateOf(e) })),
    ...solutions.map((e) => ({ ...e, type: "solution" as const, date: dateOf(e) })),
    ...validations.map((e) => ({ ...e, type: "validation" as const, date: dateOf(e) })),
  ];

  // Chronological, undated entries last (in both orders).
  const desc = params?.order === "desc";
  entries.sort((a, b) => {
    if (!a.date) return 1;
    if (!b.date) return -1;
    return desc ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
  });

  const m = /^(\d+)\s*-\s*(\d+)$/.exec(params?.range ?? "");
  const page = m ? entries.slice(Number(m[1]), Number(m[2]) + 1) : entries;
  omitted.sort((a, b) => TIMELINE_PARTS.indexOf(a) - TIMELINE_PARTS.indexOf(b));
  return { entries: page, omitted };
}

function dateOf(entry: Record<string, unknown>): string | null {
  for (const k of ["date", "date_creation", "date_mod", "submission_date"]) {
    const v = entry[k];
    if (typeof v === "string" && v) return v;
  }
  return null;
}

// ---------------------------------------------------------------------------
// ITILSolution
// ---------------------------------------------------------------------------

/** Add a solution to an ITIL item */
/**
 * Solution fields GLPI 10/11/12 take on POST /ITILSolution besides the parent. `_solutiontemplates_id` makes GLPI
 * fill content and type from the template (rendering its variables for the item); a field also sent wins.
 */
export interface SolutionFields {
  content?: string;
  solutiontypes_id?: number | string;
  _solutiontemplates_id?: number | string;
}

export async function addSolution(
  config: GlpiConfig,
  input: { itemtype: string; items_id: number | string } & SolutionFields,
) {
  return glpiRequest<unknown>(config, "POST", "/ITILSolution", { input });
}

/** List solution types (SolutionType dropdown) */
export async function listSolutionTypes(
  config: GlpiConfig,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/SolutionType", { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** List solution templates (SolutionTemplate dropdown) */
export async function listSolutionTemplates(
  config: GlpiConfig,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/SolutionTemplate", { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

// ---------------------------------------------------------------------------
// TicketValidation (approval)
// ---------------------------------------------------------------------------

/** List ticket validations */
export async function listTicketValidations(config: GlpiConfig, ticketId: number | string, params?: { range?: string }) {
  return glpiRequest<unknown>(config, "GET", withQs(`/Ticket/${id(ticketId)}/TicketValidation`, { range: params?.range }));
}

/** Create a validation request */
export async function createTicketValidation(
  config: GlpiConfig,
  input: { tickets_id: number | string } & Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "POST", "/TicketValidation", { input });
}

/** Update a validation (approve/refuse or change approver) */
export async function updateTicketValidation(
  config: GlpiConfig,
  validationId: number | string,
  input: Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "PUT", `/TicketValidation/${id(validationId)}`, { input });
}

/** Delete a validation */
export async function deleteTicketValidation(config: GlpiConfig, validationId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/TicketValidation/${id(validationId)}`);
}

// ---------------------------------------------------------------------------
// User
// ---------------------------------------------------------------------------

/** Get a user by ID */
export async function getUser(config: GlpiConfig, userId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/User/${id(userId)}`);
}

/**
 * Search users by email (User search option 5 = email, anchored). Returns full
 * User items (login, real name, first name...), not search columns.
 */
export async function searchUserByEmail(config: GlpiConfig, email: string, params?: { range?: string }) {
  const criteria = [{ field: 5, searchtype: "contains", value: `^${email}$` }];
  const { rows } = await searchItems(config, "User", { range: params?.range ?? "0-4", criteria });
  return rows;
}

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

/** List documents */
export async function listDocuments(config: GlpiConfig, params?: { range?: string } & ListFilter) {
  return glpiRequest<unknown>(config, "GET", withQs("/Document", { range: params?.range, ...filterQs("name", params) }));
}

/** Get a document by ID */
export async function getDocument(config: GlpiConfig, documentId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/Document/${id(documentId)}`);
}

/** Create a document (metadata) */
export async function createDocument(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "POST", "/Document", { input });
}

/** Largest file uploaded through glpi_add_document (decoded size): an assistant sends it inline as base64. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Upload a file as a GLPI document (multipart: uploadManifest + filename[0], GLPI 10, 11 and 12), optionally
 * attached to an item (itemtype + items_id: GLPI creates the Document_Item). glpi_create_document only wrote the
 * record, without any file.
 */
export async function uploadDocument(
  config: GlpiConfig,
  p: {
    filename: string;
    contentBase64: string;
    mimeType?: string;
    name?: string;
    comment?: string;
    itemtype?: string;
    items_id?: number | string;
    entities_id?: number;
  },
) {
  const filename = p.filename.trim().replace(/[\\/]/g, "_");
  if (!filename) throw new Error("filename is required (e.g. report.pdf).");
  const clean = p.contentBase64.replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) throw new Error("content_base64 is not valid base64. Nothing was saved.");
  const bytes = Buffer.from(clean, "base64");
  if (!bytes.length) throw new Error("content_base64 is empty. Nothing was saved.");
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw new Error(`The file has ${bytes.length} bytes; the limit here is ${MAX_UPLOAD_BYTES} (10 MB). Nothing was saved.`);
  }
  const input: Record<string, unknown> = { name: p.name?.trim() || filename, _filename: [filename] };
  if (p.comment) input.comment = p.comment;
  if (p.entities_id !== undefined) input.entities_id = p.entities_id;
  if (p.itemtype && p.items_id !== undefined) {
    input.itemtype = p.itemtype;
    input.items_id = Number(String(p.items_id).replace(/^#/, ""));
  }
  const send = async (token: string) => {
    const form = new FormData();
    form.append("uploadManifest", JSON.stringify({ input }));
    form.append("filename[0]", new Blob([bytes], { type: p.mimeType || "application/octet-stream" }), filename);
    const headers: Record<string, string> = { "Session-Token": token };
    if (config.appToken) headers["App-Token"] = config.appToken;
    // FormData sets its own multipart Content-Type with the boundary.
    return fetchWithTimeout(
      getApiBase(config) + "/Document",
      { method: "POST", headers, body: form as unknown as string },
      config.fetchImpl,
    );
  };
  let res = await send(await getSessionToken(config));
  let text = await res.text();
  if (res.status === 401 || (res.status === 400 && /ERROR_SESSION_TOKEN_(?:MISSING|INVALID)/.test(text))) {
    sessionTokens.delete(sessionKey(config));
    res = await send(await getSessionToken(config));
    text = await res.text();
  }
  if (!res.ok) {
    let msg = text;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) msg = `${parsed[1] ?? parsed[0]}${parsed[0] && parsed[1] ? ` [${parsed[0]}]` : ""}`;
    } catch {
      /* keep the raw text */
    }
    throw new GlpiApiError(`GLPI POST /Document (upload): ${res.status} – ${msg}`, res.status, "POST", "/Document");
  }
  return text ? (JSON.parse(text) as unknown) : undefined;
}

/** Delete a document */
export async function deleteDocument(config: GlpiConfig, documentId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/Document/${id(documentId)}`);
}

// ---------------------------------------------------------------------------
// Document_Item
// ---------------------------------------------------------------------------

/** List document-item links */
export async function listDocumentItems(
  config: GlpiConfig,
  params?: { range?: string; itemtype?: string; items_id?: number | string },
) {
  // The documents of one item (a ticket's attachments): GLPI's sub-item route, filtered on its side.
  if (params?.itemtype && params.items_id !== undefined) {
    return glpiRequest<unknown>(
      config, "GET", withQs(`/${id(params.itemtype)}/${id(params.items_id)}/Document_Item`, { range: params.range }),
    );
  }
  return glpiRequest<unknown>(config, "GET", withQs("/Document_Item", { range: params?.range }));
}

/** Get a Document_Item by ID */
export async function getDocumentItem(config: GlpiConfig, documentItemId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/Document_Item/${id(documentItemId)}`);
}

/** Link document to item */
export async function createDocumentItem(
  config: GlpiConfig,
  input: { documents_id: number | string; itemtype: string; items_id: number | string },
) {
  return glpiRequest<unknown>(config, "POST", "/Document_Item", { input });
}

/** Remove a Document_Item link */
export async function deleteDocumentItem(config: GlpiConfig, documentItemId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/Document_Item/${id(documentItemId)}`);
}

// ---------------------------------------------------------------------------
// KnowbaseItem
// ---------------------------------------------------------------------------

/** List knowledge base items */
/**
 * Text search and order on a plain listing (GLPI's getAllItems): searchText[<field>] matches "contains" (GLPI 10, 11
 * and 12), sort / order on a column of the item.
 */
export interface ListFilter {
  search?: string;
  sort?: string;
  order?: "ASC" | "DESC";
}

function filterQs(field: string, f?: ListFilter): Record<string, string | undefined> {
  return {
    ...(f?.search ? { [`searchText[${field}]`]: f.search } : {}),
    sort: f?.sort,
    order: f?.order,
  };
}

export async function listKnowbaseItems(config: GlpiConfig, params?: { range?: string } & ListFilter) {
  return glpiRequest<unknown>(config, "GET", withQs("/KnowbaseItem", { range: params?.range, ...filterQs("name", params) }));
}

/** Get a knowledge base item by ID */
export async function getKnowbaseItem(config: GlpiConfig, knowbaseId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/KnowbaseItem/${id(knowbaseId)}`);
}

/** Create a knowledge base item */
export async function createKnowbaseItem(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "POST", "/KnowbaseItem", { input });
}

/** Update a knowledge base item */
export async function updateKnowbaseItem(config: GlpiConfig, knowbaseId: number | string, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "PUT", `/KnowbaseItem/${id(knowbaseId)}`, { input });
}

/** Delete a knowledge base item */
export async function deleteKnowbaseItem(config: GlpiConfig, knowbaseId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/KnowbaseItem/${id(knowbaseId)}`);
}

// ---------------------------------------------------------------------------
// KnowbaseItemCategory
// ---------------------------------------------------------------------------

/**
 * GLPI 12 removed knowledge base categories (KnowbaseItemCategory, its table dropped by the 11 -> 12 migration):
 * an article is filed under parent articles instead. The REST API then answers 400
 * ERROR_RESOURCE_NOT_FOUND_NOR_COMMONDBTM, which is turned into a message saying so.
 */
export const KB_CATEGORIES_GONE =
  "This GLPI has no knowledge base categories: GLPI 12 replaced them with parent articles (an article is filed " +
  "under other articles). List articles with glpi_list_knowbase_items; on GLPI 12 an article's parents are set " +
  "with _parents (array of article IDs) on glpi_create_knowbase_item / glpi_update_knowbase_item.";

async function kbCategoryRequest<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Error && /ERROR_RESOURCE_NOT_FOUND_NOR_COMMONDBTM/.test(e.message)) throw new Error(KB_CATEGORIES_GONE);
    throw e;
  }
}

/** List knowledge base categories */
export async function listKnowbaseCategories(config: GlpiConfig, params?: { range?: string }) {
  return kbCategoryRequest(() => glpiRequest<unknown>(config, "GET", withQs("/KnowbaseItemCategory", { range: params?.range })));
}

/** Get a knowledge base category by ID */
export async function getKnowbaseCategory(config: GlpiConfig, categoryId: number | string) {
  return kbCategoryRequest(() => glpiRequest<Record<string, unknown>>(config, "GET", `/KnowbaseItemCategory/${id(categoryId)}`));
}

/** Create a knowledge base category */
export async function createKnowbaseCategory(config: GlpiConfig, input: Record<string, unknown>) {
  return kbCategoryRequest(() => glpiRequest<unknown>(config, "POST", "/KnowbaseItemCategory", { input }));
}

/** Update a knowledge base category */
export async function updateKnowbaseCategory(
  config: GlpiConfig,
  categoryId: number | string,
  input: Record<string, unknown>,
) {
  return kbCategoryRequest(() => glpiRequest<unknown>(config, "PUT", `/KnowbaseItemCategory/${id(categoryId)}`, { input }));
}

/** Delete a knowledge base category */
export async function deleteKnowbaseCategory(config: GlpiConfig, categoryId: number | string) {
  return kbCategoryRequest(() => glpiRequest<unknown>(config, "DELETE", `/KnowbaseItemCategory/${id(categoryId)}`));
}

// ---------------------------------------------------------------------------
// Entity
// ---------------------------------------------------------------------------

/** List entities */
export async function listEntities(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean }) {
  return glpiRequest<unknown[]>(config, "GET", withQs("/Entity", { range: params?.range, expand_dropdowns: params?.expand_dropdowns }));
}

/** Get an entity by ID */
export async function getEntity(config: GlpiConfig, entityId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/Entity/${id(entityId)}`);
}

/** Create an entity */
export async function createEntity(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<{ id: number; message?: string }>(config, "POST", "/Entity", { input });
}

/** Update an entity */
export async function updateEntity(config: GlpiConfig, entityId: number | string, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "PUT", `/Entity/${id(entityId)}`, { input });
}

/** Delete an entity */
export async function deleteEntity(config: GlpiConfig, entityId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/Entity/${id(entityId)}`);
}

// ---------------------------------------------------------------------------
// RuleTicket (ticket business rules)
// ---------------------------------------------------------------------------

/** Get a ticket rule by ID */
export async function getRuleTicket(
  config: GlpiConfig,
  ruleId: number | string,
  params?: { expand_dropdowns?: boolean },
) {
  return glpiRequest<Record<string, unknown>>(
    config, "GET",
    withQs(`/RuleTicket/${id(ruleId)}`, { expand_dropdowns: params?.expand_dropdowns }),
  );
}

/**
 * List criteria of a ticket rule (sub-items). The sub-itemtype is RuleCriteria:
 * "RuleTicketCriteria" (used before 3.4.0) is not a GLPI class and every call
 * answered 400 ERROR_RESOURCE_NOT_FOUND_NOR_COMMONDBTM.
 */
export async function listRuleTicketCriteria(
  config: GlpiConfig,
  ruleId: number | string,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown>(
    config, "GET",
    withQs(`/RuleTicket/${id(ruleId)}/RuleCriteria`, { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** List actions of a ticket rule (sub-items: RuleAction, see listRuleTicketCriteria). */
export async function listRuleTicketAction(
  config: GlpiConfig,
  ruleId: number | string,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown>(
    config, "GET",
    withQs(`/RuleTicket/${id(ruleId)}/RuleAction`, { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** List rule criteria (global). Optionally filter by rules_id client-side. */
export async function listRuleCriteria(
  config: GlpiConfig,
  params?: { range?: string; expand_dropdowns?: boolean; rules_id?: number | string },
) {
  // With rules_id GLPI filters (searchText on the foreign key): filtering a first page here missed every rule
  // whose rows fell outside it.
  const ruleId = params?.rules_id;
  const filtered = ruleId !== undefined && ruleId !== null;
  const raw = await glpiRequest<unknown[]>(
    config, "GET",
    withQs("/RuleCriteria", {
      range: params?.range ?? "0-999",
      expand_dropdowns: params?.expand_dropdowns,
      ...(filtered ? { "searchText[rules_id]": `^${Number(ruleId)}$` } : {}),
    }),
  );
  const list = Array.isArray(raw) ? raw : [];
  if (!filtered) return list;
  const numId = Number(ruleId);
  return list.filter((item) => Number((item as Record<string, unknown>)?.rules_id) === numId);
}

/** List rule actions (global). Optionally filter by rules_id client-side. */
export async function listRuleAction(
  config: GlpiConfig,
  params?: { range?: string; expand_dropdowns?: boolean; rules_id?: number | string },
) {
  // With rules_id GLPI filters (searchText on the foreign key): filtering a first page here missed every rule
  // whose rows fell outside it.
  const ruleId = params?.rules_id;
  const filtered = ruleId !== undefined && ruleId !== null;
  const raw = await glpiRequest<unknown[]>(
    config, "GET",
    withQs("/RuleAction", {
      range: params?.range ?? "0-999",
      expand_dropdowns: params?.expand_dropdowns,
      ...(filtered ? { "searchText[rules_id]": `^${Number(ruleId)}$` } : {}),
    }),
  );
  const list = Array.isArray(raw) ? raw : [];
  if (!filtered) return list;
  const numId = Number(ruleId);
  return list.filter((item) => Number((item as Record<string, unknown>)?.rules_id) === numId);
}

/** Update a rule action */
export async function updateRuleAction(
  config: GlpiConfig,
  actionId: number | string,
  input: Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "PUT", `/RuleAction/${id(actionId)}`, { input });
}

// ---------------------------------------------------------------------------
// ITILFollowupTemplate
// ---------------------------------------------------------------------------

/** List followup templates */
export async function listITILFollowupTemplates(
  config: GlpiConfig,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/ITILFollowupTemplate", { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** Get a followup template by ID */
export async function getITILFollowupTemplate(
  config: GlpiConfig,
  templateId: number | string,
  params?: { expand_dropdowns?: boolean },
) {
  return glpiRequest<Record<string, unknown>>(
    config, "GET",
    withQs(`/ITILFollowupTemplate/${id(templateId)}`, { expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** Create a followup template */
export async function createITILFollowupTemplate(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<{ id: number }>(config, "POST", "/ITILFollowupTemplate", { input });
}

/** Update a followup template */
export async function updateITILFollowupTemplate(
  config: GlpiConfig,
  templateId: number | string,
  input: Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "PUT", `/ITILFollowupTemplate/${id(templateId)}`, { input });
}

// ---------------------------------------------------------------------------
// Change (change management)
// ---------------------------------------------------------------------------

/** List changes */
export async function listChanges(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean } & SortParams) {
  return glpiRequest<unknown[]>(
    config,
    "GET",
    withQs("/Change/", { range: params?.range, expand_dropdowns: params?.expand_dropdowns, sort: params?.sort, order: params?.order }),
  );
}

/** Get a change by ID */
export async function getChange(config: GlpiConfig, changeId: number | string, params?: { expand_dropdowns?: boolean }) {
  return glpiRequest<Record<string, unknown>>(
    config, "GET",
    withQs(`/Change/${id(changeId)}`, { expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** Create a change */
export async function createChange(config: GlpiConfig, input: Record<string, unknown>) {
  const payload = { ...input };
  if (payload.users_id_requester !== undefined && payload._users_id_requester === undefined) {
    payload._users_id_requester = payload.users_id_requester;
  }
  return glpiRequest<{ id: number }>(config, "POST", "/Change/", { input: payload });
}

/** Update a change */
export async function updateChange(config: GlpiConfig, changeId: number | string, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "PUT", `/Change/${id(changeId)}`, { input });
}

/** List followups for a change */
export async function listChangeFollowups(
  config: GlpiConfig,
  changeId: number | string,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown>(
    config, "GET",
    withQs(`/Change/${id(changeId)}/ITILFollowup`, { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

// ---------------------------------------------------------------------------
// Problem (problem management)
// ---------------------------------------------------------------------------

/** List problems */
export async function listProblems(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean } & SortParams) {
  return glpiRequest<unknown[]>(
    config,
    "GET",
    withQs("/Problem/", { range: params?.range, expand_dropdowns: params?.expand_dropdowns, sort: params?.sort, order: params?.order }),
  );
}

/** Get a problem by ID */
export async function getProblem(config: GlpiConfig, problemId: number | string, params?: { expand_dropdowns?: boolean }) {
  return glpiRequest<Record<string, unknown>>(
    config, "GET",
    withQs(`/Problem/${id(problemId)}`, { expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** Create a problem */
export async function createProblem(config: GlpiConfig, input: Record<string, unknown>) {
  const payload = { ...input };
  if (payload.users_id_requester !== undefined && payload._users_id_requester === undefined) {
    payload._users_id_requester = payload.users_id_requester;
  }
  return glpiRequest<{ id: number }>(config, "POST", "/Problem/", { input: payload });
}

/** Update a problem */
export async function updateProblem(config: GlpiConfig, problemId: number | string, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "PUT", `/Problem/${id(problemId)}`, { input });
}

/** List followups for a problem */
export async function listProblemFollowups(
  config: GlpiConfig,
  problemId: number | string,
  params?: { range?: string; expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown>(
    config, "GET",
    withQs(`/Problem/${id(problemId)}/ITILFollowup`, { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

// ===========================================================================
// PHASE 2 — High-priority tools (+17)
// ===========================================================================

// ---------------------------------------------------------------------------
// Session & Context
// ---------------------------------------------------------------------------

/** List available search options for an itemtype */
export async function listSearchOptions(config: GlpiConfig, itemtype: string) {
  return glpiRequest<unknown>(config, "GET", `/listSearchOptions/${encodeURIComponent(itemtype)}`);
}

/** Change the active entity for the session */
export async function changeActiveEntities(config: GlpiConfig, entityId: number | string, isRecursive?: boolean) {
  const body: Record<string, unknown> = { entities_id: entityId };
  if (isRecursive !== undefined) body.is_recursive = isRecursive;
  return glpiRequest<unknown>(config, "POST", "/changeActiveEntities", body);
}

/** Get the full session info (active entity, profile, etc.) */
export async function getFullSession(config: GlpiConfig) {
  return glpiRequest<unknown>(config, "GET", "/getFullSession");
}

// ---------------------------------------------------------------------------
// Ticket_User (ticket actors — users)
// ---------------------------------------------------------------------------

/** List users linked to a ticket */
export async function listTicketUsers(config: GlpiConfig, ticketId: number | string) {
  return glpiRequest<unknown[]>(config, "GET", `/Ticket/${id(ticketId)}/Ticket_User`);
}

/** Add a user to a ticket (requester, observer, or assigned) */
export async function addTicketUser(config: GlpiConfig, input: { tickets_id: number | string; users_id: number | string; type: number }) {
  return glpiRequest<unknown>(config, "POST", "/Ticket_User", { input });
}

/** Remove a user-ticket link by Ticket_User ID */
export async function deleteTicketUser(config: GlpiConfig, ticketUserId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/Ticket_User/${id(ticketUserId)}`);
}

// ---------------------------------------------------------------------------
// Group_Ticket (ticket actors — groups)
// ---------------------------------------------------------------------------

/** List groups linked to a ticket */
export async function listTicketGroups(config: GlpiConfig, ticketId: number | string) {
  return glpiRequest<unknown[]>(config, "GET", `/Ticket/${id(ticketId)}/Group_Ticket`);
}

/** Add a group to a ticket (requester, observer, or assigned) */
export async function addTicketGroup(config: GlpiConfig, input: { tickets_id: number | string; groups_id: number | string; type: number }) {
  return glpiRequest<unknown>(config, "POST", "/Group_Ticket", { input });
}

/** Remove a group-ticket link by Group_Ticket ID */
export async function deleteTicketGroup(config: GlpiConfig, groupTicketId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/Group_Ticket/${id(groupTicketId)}`);
}

// ---------------------------------------------------------------------------
// ITIL Tasks
// ---------------------------------------------------------------------------

/** List tasks for a ticket */
export async function listTicketTasks(config: GlpiConfig, ticketId: number | string, params?: { range?: string }) {
  return glpiRequest<unknown[]>(config, "GET", withQs(`/Ticket/${id(ticketId)}/TicketTask`, { range: params?.range }));
}

/** Add a task to a ticket */
export async function addTicketTask(
  config: GlpiConfig,
  input: { tickets_id: number | string } & Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "POST", "/TicketTask", { input });
}

/** Add a task to a change */
export async function addChangeTask(config: GlpiConfig, input: { changes_id: number | string } & Record<string, unknown>) {
  return glpiRequest<unknown>(config, "POST", "/ChangeTask", { input });
}

/** Add a task to a problem */
export async function addProblemTask(config: GlpiConfig, input: { problems_id: number | string } & Record<string, unknown>) {
  return glpiRequest<unknown>(config, "POST", "/ProblemTask", { input });
}

/** List tasks for a change */
export async function listChangeTasks(config: GlpiConfig, changeId: number | string, params?: { range?: string }) {
  return glpiRequest<unknown[]>(config, "GET", withQs(`/Change/${id(changeId)}/ChangeTask`, { range: params?.range }));
}

/** List tasks for a problem */
export async function listProblemTasks(config: GlpiConfig, problemId: number | string, params?: { range?: string }) {
  return glpiRequest<unknown[]>(config, "GET", withQs(`/Problem/${id(problemId)}/ProblemTask`, { range: params?.range }));
}

// ---------------------------------------------------------------------------
// ITILCategory
// ---------------------------------------------------------------------------

/** List ITIL categories */
export async function listITILCategories(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean }) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/ITILCategory", { range: params?.range, expand_dropdowns: params?.expand_dropdowns }),
  );
}

/** Get an ITIL category by ID */
export async function getITILCategory(config: GlpiConfig, categoryId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/ITILCategory/${id(categoryId)}`);
}

// ---------------------------------------------------------------------------
// RequestType
// ---------------------------------------------------------------------------

/** List request sources (Helpdesk, Email, Phone…) */
export async function listRequestTypes(config: GlpiConfig, params?: { range?: string }) {
  return glpiRequest<unknown[]>(config, "GET", withQs("/RequestType", { range: params?.range }));
}

// ---------------------------------------------------------------------------
// Group
// ---------------------------------------------------------------------------

/** List groups */
export async function listGroups(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean } & ListFilter) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/Group", { range: params?.range, expand_dropdowns: params?.expand_dropdowns, ...filterQs("completename", params) }),
  );
}

/** Get a group by ID */
export async function getGroup(config: GlpiConfig, groupId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/Group/${id(groupId)}`);
}

// ===========================================================================
// PHASE 3 — Medium-priority tools (+15)
// ===========================================================================

// ---------------------------------------------------------------------------
// User CRUD
// ---------------------------------------------------------------------------

/** List users */
export async function listUsers(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean } & ListFilter) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/User", { range: params?.range, expand_dropdowns: params?.expand_dropdowns, ...filterQs("name", params) }),
  );
}

/** Create a user */
export async function createUser(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<{ id: number }>(config, "POST", "/User", { input });
}

/** Update a user */
export async function updateUser(config: GlpiConfig, userId: number | string, input: Record<string, unknown>) {
  return glpiRequest<unknown>(config, "PUT", `/User/${id(userId)}`, { input });
}

// ---------------------------------------------------------------------------
// Rules CRUD
// ---------------------------------------------------------------------------

/**
 * List ticket rules. GET /RuleTicket returns rows of EVERY rule type (asset
 * import, dictionaries, mail collector...: 15 ticket rules out of 177 on the
 * test instance), so the listing is narrowed to sub_type RuleTicket.
 */
export async function listRules(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean }) {
  try {
    return await glpiRequest<unknown[]>(
      config, "GET",
      withQs("/RuleTicket", {
        range: params?.range,
        expand_dropdowns: params?.expand_dropdowns,
        "searchText[sub_type]": "^RuleTicket$",
      }),
    );
  } catch (e) {
    // GLPI 10 cannot list /RuleTicket at all (400 on the sub_type filter, 500 without it); /Rule filtered on the
    // sub_type gives the same rows there.
    if (!(e instanceof GlpiHttpError) || (e.status !== 400 && e.status < 500)) throw e;
    return glpiRequest<unknown[]>(
      config, "GET",
      withQs("/Rule", {
        range: params?.range,
        expand_dropdowns: params?.expand_dropdowns,
        "searchText[sub_type]": "^RuleTicket$",
      }),
    );
  }
}

/** Create a ticket rule */
export async function createRuleTicket(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<{ id: number }>(config, "POST", "/RuleTicket", { input });
}

/** Create a rule criteria */
export async function createRuleCriteria(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<{ id: number }>(config, "POST", "/RuleCriteria", { input });
}

/** Create a rule action */
export async function createRuleAction(config: GlpiConfig, input: Record<string, unknown>) {
  return glpiRequest<{ id: number }>(config, "POST", "/RuleAction", { input });
}

// ---------------------------------------------------------------------------
// Cross-ITIL Followups and Solutions
// ---------------------------------------------------------------------------

/** Add a followup to a Change */
export async function addChangeFollowup(
  config: GlpiConfig,
  input: { items_id: number | string } & Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "POST", "/ITILFollowup", {
    input: { ...input, itemtype: "Change" },
  });
}

/** Add a followup to a Problem */
export async function addProblemFollowup(
  config: GlpiConfig,
  input: { items_id: number | string } & Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "POST", "/ITILFollowup", {
    input: { ...input, itemtype: "Problem" },
  });
}

/** Add a solution to a Change */
export async function addChangeSolution(
  config: GlpiConfig,
  input: { items_id: number | string } & SolutionFields,
) {
  return glpiRequest<unknown>(config, "POST", "/ITILSolution", {
    input: { ...input, itemtype: "Change" },
  });
}

/** Add a solution to a Problem */
export async function addProblemSolution(
  config: GlpiConfig,
  input: { items_id: number | string } & SolutionFields,
) {
  return glpiRequest<unknown>(config, "POST", "/ITILSolution", {
    input: { ...input, itemtype: "Problem" },
  });
}

// ---------------------------------------------------------------------------
// Session info
// ---------------------------------------------------------------------------

/** Get entities available to the current user */
export async function getMyEntities(config: GlpiConfig, isRecursive?: boolean) {
  return glpiRequest<unknown>(config, "GET", withQs("/getMyEntities", { is_recursive: isRecursive }));
}

/**
 * Switch the session's active profile (GLPI 10, 11 and 12). A user with several profiles (e.g. Self-Service and
 * Technician) reads and writes with the active one only: a 403 may just mean the wrong profile is active.
 */
export async function changeActiveProfile(config: GlpiConfig, profileId: number | string) {
  return glpiRequest<unknown>(config, "POST", "/changeActiveProfile", { profiles_id: Number(profileId) });
}

/** Get profiles available to the current user */
export async function getMyProfiles(config: GlpiConfig) {
  return glpiRequest<unknown>(config, "GET", "/getMyProfiles");
}

// ---------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------

/** List locations */
export async function listLocations(config: GlpiConfig, params?: { range?: string; expand_dropdowns?: boolean } & ListFilter) {
  return glpiRequest<unknown[]>(
    config, "GET",
    withQs("/Location", { range: params?.range, expand_dropdowns: params?.expand_dropdowns, ...filterQs("completename", params) }),
  );
}

/** Get a location by ID */
export async function getLocation(config: GlpiConfig, locationId: number | string) {
  return glpiRequest<Record<string, unknown>>(config, "GET", `/Location/${id(locationId)}`);
}

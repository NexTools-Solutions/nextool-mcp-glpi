/**
 * API routes of NexTool modules on GLPI (API v2, GLPI 11 and 12).
 *
 * NexTool modules (Smart Assign, Workflow, Service Order, Azure DevOps, MyDashboards...) add routes under
 * /Nextool/<module>/ of the GLPI API v2. Instead of one tool per route (about 90 routes, most of them on modules a
 * given GLPI does not have), these tools work from the catalogue the NexTool base serves at /Nextool/Contract: the
 * routes of the active modules the user can call now, with the effect of each one (read or write), the kind of right
 * it needs (use = everyday work, admin = module configuration), its parameters and the fields holding personal data.
 *
 * The write policy classifies tools by name, so routes are split by what they do:
 *   - glpi_v2_list_nextool_routes / glpi_v2_get_nextool_data: reads (GET only);
 *   - glpi_v2_run_nextool_action / glpi_v2_delete_nextool_item: everyday writes (right_kind "use");
 *   - glpi_v2_run_nextool_admin_action / glpi_v2_delete_nextool_admin_item: module configuration (right_kind
 *     "admin"), only in the admin preset, like the other GLPI administration writes.
 * Before a write the route is looked up in the catalogue: unknown route, wrong method, a route the user cannot call
 * or the wrong kind of right is refused here, before anything reaches GLPI. GLPI (and the NexTool gate) still checks
 * the rights of every call; this lookup only keeps each tool to its kind of route.
 */

import { withQs } from "@nextoolsolutions/mcp-glpi-core";
import { GlpiV2ApiError, glpiV2Request, type GlpiV2Config } from "./glpi-v2-client.js";

type Row = Record<string, unknown>;

export interface NextoolRouteParameter {
  name: string;
  in: string;
  required: boolean;
  description?: string;
  schema?: Row;
  pii?: boolean;
}

export interface NextoolRoute {
  operation: string;
  module: string;
  path: string;
  methods: string[];
  requirements?: Record<string, string> | unknown[];
  effect: "read" | "write";
  right_kind: "use" | "admin";
  description?: string;
  parameters?: NextoolRouteParameter[];
  pii_fields?: string[];
  callable?: boolean;
  response?: Row;
}

export interface NextoolContract {
  contract_version: number;
  routes: NextoolRoute[];
}

export const CONTRACT_PATH = "/Nextool/Contract";

export const CONTRACT_MISSING =
  "This GLPI does not serve the NexTool module route catalogue (/Nextool/Contract): it needs the NexTool plugin in " +
  "the version that adds it, GLPI 11 or later and at least one active NexTool module with API routes. Reads with " +
  "glpi_v2_get_nextool_data still work when you know the path.";

/** /Nextool/<module>/<segment>/...: letters, digits and a few safe signs per segment; no "." or ".." segment. */
const PATH_RE = /^\/Nextool\/[A-Za-z0-9_]+(?:\/[A-Za-z0-9_.~:@-]+)*$/;

/** Throws when `path` is not a NexTool module route path. Returns the module key (lowercase). */
export function checkNextoolPath(path: string, method: string): string {
  const segments = path.split("/");
  if (!PATH_RE.test(path) || segments.some((s) => s === "." || s === "..")) {
    throw new GlpiV2ApiError(
      `"${path}" is not a NexTool module route. Give the path as glpi_v2_list_nextool_routes lists it, with the ` +
        "values in place of {placeholders} and no query string, e.g. /Nextool/mydashboard/Dashboard/12 " +
        "(query parameters go in `query`).",
      400, method, path,
    );
  }
  return segments[2].toLowerCase();
}

export type QueryValue = string | number | boolean;

/** Query values as GLPI reads them: booleans as 1/0, lists comma separated. */
function queryString(query: Record<string, QueryValue | QueryValue[]> | undefined): Record<string, string> | undefined {
  if (!query) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    const one = (x: QueryValue) => (typeof x === "boolean" ? (x ? "1" : "0") : String(x));
    out[k] = Array.isArray(v) ? v.map(one).join(",") : one(v);
  }
  return out;
}

/** The catalogue; a GLPI without the route answers 404, turned into CONTRACT_MISSING. */
export async function getNextoolContract(
  cfg: GlpiV2Config,
  p: { module?: string; includeUnavailable?: boolean; includeResponse?: boolean } = {},
): Promise<NextoolContract> {
  const qs: Record<string, string | undefined> = {
    module: p.module,
    include_unavailable: p.includeUnavailable ? "1" : undefined,
    include_response: p.includeResponse ? "1" : undefined,
  };
  try {
    const got = await glpiV2Request<NextoolContract>(cfg, "GET", withQs(CONTRACT_PATH, qs), undefined, { v23: true });
    return { contract_version: Number(got?.contract_version ?? 0), routes: Array.isArray(got?.routes) ? got.routes : [] };
  } catch (e) {
    if (e instanceof GlpiV2ApiError && e.status === 404) throw new GlpiV2ApiError(CONTRACT_MISSING, 404, "GET", CONTRACT_PATH);
    throw e;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Does a concrete path match a route template such as /Nextool/x/Ticket/{id}/Card (with its requirements)? */
export function matchesTemplate(template: string, requirements: NextoolRoute["requirements"], path: string): boolean {
  const req = requirements && !Array.isArray(requirements) ? requirements : {};
  let re = "";
  let last = 0;
  for (const m of template.matchAll(/\{([A-Za-z0-9_]+)\}/g)) {
    re += escapeRe(template.slice(last, m.index));
    const r = req[m[1]];
    re += `(?:${typeof r === "string" && r !== "" ? r : "[^/]+"})`;
    last = (m.index ?? 0) + m[0].length;
  }
  re += escapeRe(template.slice(last));
  try {
    return new RegExp(`^${re}$`).test(path);
  } catch {
    return false;
  }
}

export type RouteKind = "use" | "admin";

/**
 * The catalogue entry a write is about to call, or a refusal that says what to do instead. Looks only at the routes
 * of the path's module; include_unavailable so a route the user cannot call gets its own message.
 */
export async function resolveWriteRoute(
  cfg: GlpiV2Config,
  method: string,
  path: string,
  kind: RouteKind,
): Promise<NextoolRoute> {
  const module = checkNextoolPath(path, method);
  const { routes } = await getNextoolContract(cfg, { module, includeUnavailable: true });
  const samePath = routes.filter((r) => matchesTemplate(r.path, r.requirements, path));
  if (samePath.length === 0) {
    throw new GlpiV2ApiError(
      `No NexTool route matches ${path}. List the routes with glpi_v2_list_nextool_routes (module "${module}").`,
      404, method, path,
    );
  }
  const route = samePath.find((r) => r.methods.map((m) => m.toUpperCase()).includes(method));
  if (!route) {
    const methods = [...new Set(samePath.flatMap((r) => r.methods))].join(", ");
    throw new GlpiV2ApiError(`${path} does not accept ${method}; it accepts ${methods}.`, 405, method, path);
  }
  if (route.callable === false) {
    throw new GlpiV2ApiError(
      `You cannot call ${method} ${path} now: the module is not active or licensed for this GLPI, or your profile ` +
        "lacks the module right. Nothing was sent.",
      403, method, path,
    );
  }
  if (route.effect !== "write") {
    throw new GlpiV2ApiError(`${method} ${path} only reads: use glpi_v2_get_nextool_data.`, 400, method, path);
  }
  const routeKind: RouteKind = route.right_kind === "use" ? "use" : "admin";
  if (routeKind !== kind) {
    throw new GlpiV2ApiError(
      routeKind === "admin"
        ? `${method} ${path} changes the configuration of the ${module} module (an administration route). Use ` +
            `${method === "DELETE" ? "glpi_v2_delete_nextool_admin_item" : "glpi_v2_run_nextool_admin_action"}, ` +
            "available only when the connection has the admin tool set. Nothing was sent."
        : `${method} ${path} is everyday work, not module configuration: use ` +
            `${method === "DELETE" ? "glpi_v2_delete_nextool_item" : "glpi_v2_run_nextool_action"}.`,
      403, method, path,
    );
  }
  return route;
}

/** GET on a module route. */
export function getNextoolData(
  cfg: GlpiV2Config,
  path: string,
  query?: Record<string, QueryValue | QueryValue[]>,
): Promise<unknown> {
  checkNextoolPath(path, "GET");
  return glpiV2Request<unknown>(cfg, "GET", withQs(path, queryString(query) ?? {}), undefined, { v23: true });
}

/** A write on a module route, after the catalogue lookup (resolveWriteRoute). */
export async function callNextoolWrite(
  cfg: GlpiV2Config,
  p: { method: "POST" | "PUT" | "PATCH" | "DELETE"; path: string; kind: RouteKind; body?: Row; query?: Record<string, QueryValue | QueryValue[]> },
): Promise<Row> {
  const route = await resolveWriteRoute(cfg, p.method, p.path, p.kind);
  const result = await glpiV2Request<unknown>(cfg, p.method, withQs(p.path, queryString(p.query) ?? {}), p.body, { v23: true });
  const out: Row = { operation: route.operation, method: p.method, path: p.path };
  if (result === undefined) out.done = true;
  else if (Array.isArray(result)) out.data = result;
  else if (typeof result === "object" && result !== null) Object.assign(out, { result });
  else out.result = result;
  return out;
}

/** The catalogue in the shape the list tool returns: a summary without `module`, full descriptors with it. */
export function shapeContract(c: NextoolContract, detailed: boolean): Row {
  const metricHint =
    "Module metrics (counts and series for dashboards) are read with glpi_v2_get_nextool_data: " +
    "/Nextool/Metric/Catalog, then /Nextool/Metric/<module>/<metric>.";
  if (!detailed) {
    const byModule = new Map<string, Row[]>();
    for (const r of c.routes) {
      const list = byModule.get(r.module) ?? [];
      list.push({
        operation: r.operation,
        methods: r.methods,
        path: r.path,
        effect: r.effect,
        right_kind: r.right_kind,
        ...(r.callable === false ? { callable: false } : {}),
      });
      byModule.set(r.module, list);
    }
    return {
      contract_version: c.contract_version,
      total: c.routes.length,
      modules: [...byModule.entries()].map(([module, routes]) => ({ module, routes })),
      note:
        "Summary. Call again with `module` for each route's description, parameters and personal-data fields " +
        "before using it. " + metricHint,
    };
  }
  return {
    contract_version: c.contract_version,
    total: c.routes.length,
    routes: c.routes.map((r) => ({
      ...r,
      parameters: (r.parameters ?? []).map((p) => ({
        name: p.name,
        in: p.in,
        required: p.required,
        ...(p.description ? { description: p.description } : {}),
        ...(p.schema ? { schema: Object.fromEntries(Object.entries(p.schema).filter(([k]) => k !== "x-pii")) } : {}),
        ...(p.pii ? { pii: true } : {}),
      })),
    })),
    note:
      "Reads (effect read): glpi_v2_get_nextool_data. Everyday writes (effect write, right_kind use): " +
      "glpi_v2_run_nextool_action, or glpi_v2_delete_nextool_item for DELETE. Module configuration (right_kind " +
      "admin): the *_admin_* tools. Path parameters go in the path, query parameters in `query`, the rest in " +
      "`body`. Fields in pii_fields hold personal data: show only what the user asked for. " + metricHint,
  };
}

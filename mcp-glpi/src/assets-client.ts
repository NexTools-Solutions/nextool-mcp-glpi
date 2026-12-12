/**
 * Asset / inventory endpoints of the GLPI REST API.
 *
 * The server covered tickets, ITIL records, users and the knowledge base, but
 * nothing under Assets — half of what GLPI is for. This module adds the asset
 * itemtypes, the enriched hardware view, reservations, and counting without
 * pulling the records themselves.
 */

import { GlpiHttpError, sanitizeId, withQs } from "@nextoolsolutions/mcp-glpi-core";
import { glpiRequest, listSearchOptions, search, type GlpiConfig } from "./glpi-client.js";
import { LABELS, sessionLabels, statusKind, type LabelTable } from "./labels.js";

/** Asset itemtypes exposed by the generic asset tools. */
export const ASSET_TYPES = [
  "Computer",
  "Monitor",
  "Printer",
  "NetworkEquipment",
  "Peripheral",
  "Phone",
  "Software",
  "Rack",
  "Enclosure",
] as const;

export type AssetType = (typeof ASSET_TYPES)[number];

/**
 * More asset types of GLPI's Assets and Management menus (GLPI 10, 11 and 12), for the per-type tools on API v1
 * (list, get, create, update, history, ITIL links). The cross-type search keeps ASSET_TYPES: it queries each type.
 */
export const MORE_ASSET_TYPES = [
  "SoftwareLicense",
  "Certificate",
  "Appliance",
  "Line",
  "Cluster",
  "PDU",
  "PassiveDCEquipment",
  "Cable",
  "Unmanaged",
  "DatabaseInstance",
] as const;

export const ALL_ASSET_TYPES = [...ASSET_TYPES, ...MORE_ASSET_TYPES] as const;
export type AnyAssetType = (typeof ALL_ASSET_TYPES)[number];

export function isAssetType(v: string): v is AssetType {
  return (ASSET_TYPES as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function listAssets(
  config: GlpiConfig,
  assetType: AnyAssetType,
  params?: { range?: string; expand_dropdowns?: boolean; only_id?: boolean },
) {
  return glpiRequest<unknown[]>(
    config,
    "GET",
    withQs(`/${sanitizeId(assetType)}/`, {
      range: params?.range,
      expand_dropdowns: params?.expand_dropdowns,
      only_id: params?.only_id,
    }),
  );
}

export async function getAsset(
  config: GlpiConfig,
  assetType: AnyAssetType,
  assetId: number | string,
  params?: { expand_dropdowns?: boolean },
) {
  return glpiRequest<unknown>(
    config,
    "GET",
    withQs(`/${sanitizeId(assetType)}/${sanitizeId(assetId)}`, {
      expand_dropdowns: params?.expand_dropdowns,
    }),
  );
}

export async function createAsset(
  config: GlpiConfig,
  assetType: AnyAssetType,
  input: Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "POST", `/${sanitizeId(assetType)}`, { input });
}

export async function updateAsset(
  config: GlpiConfig,
  assetType: AnyAssetType,
  assetId: number | string,
  input: Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "PUT", `/${sanitizeId(assetType)}/${sanitizeId(assetId)}`, { input });
}

// ---------------------------------------------------------------------------
// Enriched hardware view
// ---------------------------------------------------------------------------

/**
 * Sections the enriched view can pull. These map to the apirest `with_*`
 * expansion flags, so the whole thing is a single request instead of one call
 * per related itemtype.
 *
 * No tickets, problems, changes nor logs: GLPI's with_tickets / with_problems
 * restrict by entity only (a "my tickets only" profile saw other people's
 * tickets) and with_logs is the raw history. glpi_list_asset_itil and
 * glpi_list_asset_history read those with the user's rights.
 */
export const DETAIL_SECTIONS = [
  "devices",
  "disks",
  "softwares",
  "networkports",
  "infocoms",
  "documents",
  "notes",
] as const;

export type DetailSection = (typeof DETAIL_SECTIONS)[number];

/**
 * Sections used when the caller does not choose: the "what is this machine"
 * picture. Software inventory and network ports are big enough to deserve an
 * explicit ask — on a real inventoried host they are two thirds of the payload.
 */
export const DEFAULT_DETAIL_SECTIONS: DetailSection[] = ["devices", "disks"];

/** Noise carried by every expanded sub-item; useless in a hardware summary. */
const SECTION_NOISE = new Set([
  "links", "is_dynamic", "is_deleted", "is_recursive", "is_template", "entities_id",
  "date_mod", "date_creation", "date_creation_item", "is_deleted_item",
]);

/**
 * Drops noise and empty values from one expanded row. A foreign key of 0 means
 * "not set" in GLPI, so it carries no information here either.
 */
export function compactRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (SECTION_NOISE.has(k)) continue;
    if (v === null || v === "" || v === undefined) continue;
    if (v === 0 && k.endsWith("_id")) continue;
    out[k] = v;
  }
  return out;
}

/** Normalises the two shapes apirest uses for expansions into a flat array. */
export function toRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null);
  }
  if (typeof value === "object" && value !== null) {
    // { "<id>": {...}, ... } — the shape used for devices and network ports.
    return Object.values(value as Record<string, unknown>).filter(
      (r): r is Record<string, unknown> => typeof r === "object" && r !== null && !Array.isArray(r),
    );
  }
  return [];
}

/**
 * Compacts an expanded section.
 *
 * The raw expansion of a single inventoried computer runs to ~95 KB: every
 * sub-item carries its full row, including timestamps and HAL links. This keeps
 * the meaningful columns, caps how many rows come back, and reports what was
 * left out so the caller knows to query the sub-itemtype directly.
 */
export function summarizeSection(value: unknown, maxItems: number): unknown {
  // Devices and network ports nest one level deeper: { Item_DeviceX: {...} }.
  if (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).every((k) => /^[A-Z]/.test(k))
  ) {
    const out: Record<string, unknown> = {};
    for (const [group, inner] of Object.entries(value as Record<string, unknown>)) {
      const rows = toRows(inner);
      if (rows.length === 0) continue;
      out[group] = summarizeRows(rows, maxItems);
    }
    return out;
  }

  const rows = toRows(value);
  return rows.length ? summarizeRows(rows, maxItems) : value;
}

export function summarizeRows(rows: Record<string, unknown>[], maxItems: number): unknown {
  const compacted = rows.map(compactRow);
  if (compacted.length <= maxItems) return compacted;
  return {
    total: compacted.length,
    showing: maxItems,
    note: `Only the first ${maxItems} of ${compacted.length} entries are shown. Raise max_items_per_section or query the sub-itemtype directly.`,
    items: compacted.slice(0, maxItems),
  };
}

/**
 * Enriched asset view: operating system, processors, memory, disks, installed
 * software and network ports, expanded in one request.
 */
export async function getAssetDetails(
  config: GlpiConfig,
  assetType: AnyAssetType,
  assetId: number | string,
  sections: DetailSection[] = DEFAULT_DETAIL_SECTIONS,
  maxItemsPerSection = 25,
) {
  const flags: Record<string, string | boolean | number | undefined> = {
    expand_dropdowns: true,
  };
  for (const s of sections) flags[`with_${s}`] = true;

  const item = await glpiRequest<Record<string, unknown>>(
    config,
    "GET",
    withQs(`/${sanitizeId(assetType)}/${sanitizeId(assetId)}`, flags),
  );

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    out[k] = k.startsWith("_") ? summarizeSection(v, maxItemsPerSection) : v;
  }

  // The operating system is not one of the with_* flags; it is a related item.
  try {
    const os = await glpiRequest<unknown>(
      config,
      "GET",
      withQs(`/${sanitizeId(assetType)}/${sanitizeId(assetId)}/Item_OperatingSystem`, {
        expand_dropdowns: true,
      }),
    );
    const rows = toRows(os).map(compactRow);
    if (rows.length) out.operatingsystem = rows;
  } catch {
    // Itemtypes without an OS relation (Monitor, Peripheral) simply have none.
  }

  return out;
}

// ---------------------------------------------------------------------------
// History and linked ITIL items (nextool-mcp-glpi#4)
// ---------------------------------------------------------------------------

/** One entry of an asset's history, the same shape on API v1 and v2 (MCP Connect route). */
export interface HistoryRow {
  id: number;
  date: string | null;
  user: string;
  field: string;
  action: string;
  linked_action: number;
  old_value: string;
  new_value: string;
}

/** History action codes GLPI leaves without a label of their own (a simple message, a plugin entry). */
const HISTORY_OTHER: Readonly<Record<number, string>> = { 12: "Message", 1000: "Plugin" };

const VALUE_MAX = 500;
const HISTORY_RIGHT = "The profile cannot see the history of items (GLPI right: Historical).";

/** Plain, short text: the history keeps the displayed value, sometimes with the HTML of a rich text field. */
export function plainValue(v: unknown): string {
  const text = String(v ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX)}…` : text;
}

/** GLPI "Y-m-d H:i:s" (server time) kept as is; empty and zero dates become null. */
function glpiDate(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s && !s.startsWith("0000") ? s : null;
}

/** A raw glpi_logs row (API v1 sub-item) -> HistoryRow, the field label from the search options. */
export function historyRowFromLog(
  log: Record<string, unknown>,
  fieldNames: Record<string, string>,
  labels: LabelTable = LABELS.en,
): HistoryRow {
  const action = Number(log.linked_action) || 0;
  const option = String(log.id_search_option ?? "0");
  let field = option !== "0" ? (fieldNames[option] ?? "") : "";
  // GLPI 10 writes "0" in itemtype_link when no item is linked (creation, deletion).
  const link = typeof log.itemtype_link === "string" ? log.itemtype_link.split("#")[0] : "";
  if (!field && link && link !== "0") field = link;
  return {
    id: Number(log.id),
    date: glpiDate(log.date_mod),
    user: String(log.user_name ?? ""),
    field,
    action: labels.history_action[action] ?? LABELS.en.history_action[action] ?? HISTORY_OTHER[action] ?? `Action ${action}`,
    linked_action: action,
    old_value: plainValue(log.old_value),
    new_value: plainValue(log.new_value),
  };
}

const optionNames = new Map<string, { names: Record<string, string>; expires: number }>();

/** search option id -> name, per GLPI URL and itemtype, cached ten minutes (the catalogue rarely changes). */
async function fieldNames(config: GlpiConfig, itemtype: string): Promise<Record<string, string>> {
  const key = `${config.baseUrl}|${itemtype}`;
  const hit = optionNames.get(key);
  if (hit && hit.expires > Date.now()) return hit.names;
  const names: Record<string, string> = {};
  try {
    const raw = (await listSearchOptions(config, itemtype)) as Record<string, unknown>;
    for (const [id, opt] of Object.entries(raw ?? {})) {
      const name = (opt as { name?: unknown } | null)?.name;
      if (/^\d+$/.test(id) && typeof name === "string") names[id] = name;
    }
  } catch {
    // Without the catalogue the field stays empty; the old and new values still tell the change.
  }
  if (optionNames.size > 500) optionNames.clear();
  optionNames.set(key, { names, expires: Date.now() + 10 * 60_000 });
  return names;
}

function isRightError(e: unknown): boolean {
  return e instanceof GlpiHttpError && (e.status === 401 || e.status === 403) && !/session/i.test(e.message);
}

/**
 * History of one asset (GLPI's History tab), newest first. `more` says whether older entries exist past the page.
 * API v1: the `Log` sub-item, which GLPI answers only to a profile with the History right.
 */
export async function assetHistory(
  config: GlpiConfig,
  assetType: AnyAssetType,
  assetId: number | string,
  p: { start?: number; limit?: number } = {},
): Promise<{ rows: HistoryRow[]; more: boolean }> {
  const start = Math.max(0, p.start ?? 0);
  const limit = Math.min(100, Math.max(1, p.limit ?? 25));
  let raw: unknown;
  try {
    raw = await glpiRequest<unknown>(
      config,
      "GET",
      withQs(`/${sanitizeId(assetType)}/${sanitizeId(assetId)}/Log`, {
        range: `${start}-${start + limit}`,
        sort: "id",
        order: "DESC",
      }),
    );
  } catch (e) {
    if (isRightError(e)) throw new Error(HISTORY_RIGHT);
    throw e;
  }
  const logs = toRows(raw).sort((a, b) => Number(b.id) - Number(a.id));
  const [names, labels] = logs.length ? await Promise.all([fieldNames(config, assetType), sessionLabels(config)]) : [{}, LABELS.en];
  return { rows: logs.slice(0, limit).map((l) => historyRowFromLog(l, names, labels)), more: logs.length > limit };
}

/** ITIL types that can be linked to an asset, as the asset tools name them. */
export const ITIL_LINK_KINDS = ["change", "problem", "ticket"] as const;
export type ItilLinkKind = (typeof ITIL_LINK_KINDS)[number];

/** A Change, Problem or Ticket linked to an asset, the same shape on API v1 and v2. */
export interface ItilLinkRow {
  type: ItilLinkKind;
  id: number;
  name: string;
  status: number;
  status_name: string;
  date: string | null;
  date_mod: string | null;
  solvedate: string | null;
  closedate: string | null;
}

export interface ItilLinks {
  rows: ItilLinkRow[];
  /** Visible items found (before the page). */
  total: number;
  /** More links exist than were checked. */
  truncated: boolean;
  /** Types the profile cannot read at all. */
  not_allowed: ItilLinkKind[];
}

const ITIL_CLASS: Record<ItilLinkKind, "Change" | "Problem" | "Ticket"> = { change: "Change", problem: "Problem", ticket: "Ticket" };
/** Links checked per call: every one costs a GET (see assetItilLinks). */
const ITIL_SCAN_MAX = 100;

export async function mapLimit<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/**
 * Changes, problems and tickets linked to one asset, newest first, only the ones the profile can see.
 *
 * API v1: the `with_changes` / `with_problems` / `with_tickets` expansions in one request. GLPI checks each change
 * against the profile, but tickets and problems only against the entities: a profile that sees only its own
 * tickets would get everyone's. Every candidate is therefore read with its own GET, which GLPI checks against
 * the profile, and dropped when refused. Up to 100 links are checked per call (`truncated` says when there are
 * more).
 */
export async function assetItilLinks(
  config: GlpiConfig,
  assetType: AnyAssetType,
  assetId: number | string,
  p: { kind?: ItilLinkKind; start?: number; limit?: number } = {},
): Promise<ItilLinks> {
  const kinds: ItilLinkKind[] = p.kind ? [p.kind] : [...ITIL_LINK_KINDS];
  const flags: Record<string, boolean> = {};
  for (const k of kinds) flags[`with_${k}s`] = true;
  const item = await glpiRequest<Record<string, unknown>>(
    config,
    "GET",
    withQs(`/${sanitizeId(assetType)}/${sanitizeId(assetId)}`, flags),
  );

  const notAllowed: ItilLinkKind[] = [];
  const candidates: { kind: ItilLinkKind; id: number; date: string }[] = [];
  for (const k of kinds) {
    const value = item?.[`_${k}s`];
    if (value && !Array.isArray(value) && typeof value === "object" && "error" in (value as object)) {
      notAllowed.push(k);
      continue;
    }
    for (const row of toRows(value)) {
      const id = Number(row.id);
      if (Number.isInteger(id) && id > 0 && !candidates.some((c) => c.kind === k && c.id === id)) {
        candidates.push({ kind: k, id, date: String(row.date ?? "") });
      }
    }
  }
  if (notAllowed.length === kinds.length) {
    throw new Error(`The profile cannot read ${notAllowed.map((k) => `${k}s`).join(", ")}.`);
  }
  candidates.sort((a, b) => (b.date === a.date ? b.id - a.id : b.date < a.date ? -1 : 1));
  const truncated = candidates.length > ITIL_SCAN_MAX;
  const labels: LabelTable = await sessionLabels(config);

  const checked = await mapLimit(candidates.slice(0, ITIL_SCAN_MAX), 5, async (c): Promise<ItilLinkRow | null> => {
    const cls = ITIL_CLASS[c.kind];
    try {
      const it = await glpiRequest<Record<string, unknown>>(config, "GET", `/${cls}/${c.id}`);
      if (!it || Number(it.is_deleted) === 1) return null;
      const status = Number(it.status) || 0;
      return {
        type: c.kind,
        id: c.id,
        name: String(it.name ?? ""),
        status,
        status_name: labels[statusKind(cls)][status] ?? String(status),
        date: glpiDate(it.date),
        date_mod: glpiDate(it.date_mod),
        solvedate: glpiDate(it.solvedate),
        closedate: glpiDate(it.closedate),
      };
    } catch (e) {
      if (e instanceof GlpiHttpError && [400, 401, 403, 404].includes(e.status)) return null;
      throw e;
    }
  });
  const visible = checked.filter((r): r is ItilLinkRow => r !== null);
  const start = Math.max(0, p.start ?? 0);
  const limit = Math.min(100, Math.max(1, p.limit ?? 25));
  return { rows: visible.slice(start, start + limit), total: visible.length, truncated, not_allowed: notAllowed };
}

// ---------------------------------------------------------------------------
// Reservations
// ---------------------------------------------------------------------------

/** Items flagged as reservable. */
export async function listReservationItems(config: GlpiConfig, params?: { range?: string }) {
  return glpiRequest<unknown[]>(
    config,
    "GET",
    withQs("/ReservationItem/", { range: params?.range, expand_dropdowns: true }),
  );
}

export async function listReservations(config: GlpiConfig, params?: { range?: string }) {
  return glpiRequest<unknown[]>(
    config,
    "GET",
    withQs("/Reservation/", { range: params?.range, expand_dropdowns: true }),
  );
}

export async function getReservation(config: GlpiConfig, reservationId: number | string) {
  return glpiRequest<unknown>(config, "GET", `/Reservation/${sanitizeId(reservationId)}`);
}

export async function createReservation(
  config: GlpiConfig,
  input: {
    reservationitems_id: number | string;
    begin: string;
    end: string;
    users_id?: number | string;
    comment?: string;
  },
) {
  return glpiRequest<unknown>(config, "POST", "/Reservation", { input });
}

export async function updateReservation(
  config: GlpiConfig,
  reservationId: number | string,
  input: Record<string, unknown>,
) {
  return glpiRequest<unknown>(config, "PUT", `/Reservation/${sanitizeId(reservationId)}`, { input });
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

export interface CountResult {
  itemtype: string;
  total: number;
}

/**
 * Counts matching items without transferring them: the search endpoint reports
 * `totalcount` even when asked for a single row.
 */
export async function countItems(
  config: GlpiConfig,
  itemtype: string,
  criteria?: Record<string, unknown>[],
): Promise<CountResult> {
  const res = (await search(config, itemtype, { range: "0-0", criteria })) as
    | { totalcount?: number; count?: number }
    | undefined;

  return {
    itemtype,
    total: typeof res?.totalcount === "number" ? res.totalcount : (res?.count ?? 0),
  };
}

/** GLPI ticket status codes, in the order the UI presents them. */
export const TICKET_STATUS: Record<number, string> = {
  1: "New",
  2: "Processing (assigned)",
  3: "Processing (planned)",
  4: "Pending",
  5: "Solved",
  6: "Closed",
  10: "Approval",
};

/** Search option ID of the status field on Ticket. */
const TICKET_STATUS_FIELD = 12;

export interface TicketStats {
  total: number;
  by_status: { status: string; code: number; count: number }[];
  /** Tickets with status codes outside the six built-in GLPI statuses. */
  other_status_count: number;
  /** Counts are separate API reads, so concurrent changes can make them differ. */
  counts_consistent: boolean;
  note?: string;
}

/**
 * Ticket counts per status, one count query per status plus one for the total.
 * Cheap compared to listing the tickets, and the only way to get an aggregate
 * out of the REST API.
 */
export async function ticketStats(
  config: GlpiConfig,
  extraCriteria: Record<string, unknown>[] = [],
): Promise<TicketStats> {
  const total = await countItems(config, "Ticket", extraCriteria.length ? extraCriteria : undefined);

  const by_status: TicketStats["by_status"] = [];
  // Preserve an OR expression supplied by the caller when adding a status constraint.
  const scope: Record<string, unknown>[] = extraCriteria.length ? [{ criteria: extraCriteria }] : [];
  for (const [code, label] of Object.entries(TICKET_STATUS)) {
    const criteria: Record<string, unknown>[] = [
      ...scope,
      {
        link: scope.length ? "AND" : undefined,
        field: TICKET_STATUS_FIELD,
        searchtype: "equals",
        value: code,
      },
    ];
    const r = await countItems(config, "Ticket", criteria);
    by_status.push({ status: label, code: Number(code), count: r.total });
  }

  const other = await countItems(config, "Ticket", [
    ...(scope.length ? scope : [{ field: TICKET_STATUS_FIELD, searchtype: "equals", value: "all" }]),
    // GLPI's status search ignores `notequals`; negate the equals criterion via its link instead.
    ...Object.keys(TICKET_STATUS).map((code) => ({
      link: "AND NOT",
      field: TICKET_STATUS_FIELD,
      searchtype: "equals",
      value: code,
    })),
  ]);
  const counts_consistent = total.total === other.total + by_status.reduce((sum, row) => sum + row.count, 0);
  const notes: string[] = [];
  if (other.total > 0) notes.push("other_status_count includes status codes outside GLPI's built-in statuses (1–6, 10); do not assign them a built-in status label.");
  if (!counts_consistent) notes.push("Counts were read separately and do not reconcile; tickets may have changed during collection. Retry before reporting an exact breakdown.");
  return { total: total.total, by_status, other_status_count: other.total, counts_consistent, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

// ---------------------------------------------------------------------------
// Asset search across types and the assets of a ticket
// ---------------------------------------------------------------------------

/**
 * Which search fields each asset type has (the same in GLPI 10, 11 and 12, v1 and v2). A field the type lacks is
 * not sent: on API v2 an unknown property in a filter is ignored (Software "serial=like=X" returned every
 * software) and in an OR group it is a 500.
 */
export const ASSET_SEARCH_FIELDS: Readonly<Record<AssetType, { serial: boolean; user: boolean; contact: boolean }>> = {
  Computer: { serial: true, user: true, contact: true },
  Monitor: { serial: true, user: true, contact: true },
  Printer: { serial: true, user: true, contact: true },
  NetworkEquipment: { serial: true, user: true, contact: true },
  Peripheral: { serial: true, user: true, contact: true },
  Phone: { serial: true, user: true, contact: true },
  Software: { serial: false, user: true, contact: false },
  Rack: { serial: true, user: true, contact: false },
  Enclosure: { serial: true, user: false, contact: false },
};

export interface AssetQuery {
  text?: string;
  serial?: string;
  inventory_number?: string;
  user_id?: number | string;
  asset_types?: readonly AssetType[];
  limit?: number;
}

/** One asset found, the same shape on API v1 and v2. */
export interface AssetHit {
  asset_type: AssetType;
  id: number;
  name: string;
  serial: string;
  inventory_number: string;
  user: string;
  location: string;
  status: string;
}

export interface AssetSearchResult {
  rows: AssetHit[];
  total: number;
  truncated: boolean;
  /** Types the profile cannot read: searched nowhere, so "not found" there means nothing. */
  not_allowed: AssetType[];
}

export const ASSET_SEARCH_MAX = 50;

/** Types the query can run on: a serial or inventory number skips Software, a user skips Enclosure. */
export function assetSearchTypes(q: AssetQuery): AssetType[] {
  const asked = q.asset_types?.length ? q.asset_types : ASSET_TYPES;
  return asked.filter((t) => {
    const f = ASSET_SEARCH_FIELDS[t];
    return (!q.serial && !q.inventory_number || f.serial) && (q.user_id === undefined || f.user);
  });
}

/** The itemtype of a ticket item goes into a request: a class name only. */
export function checkAssetQuery(q: AssetQuery): void {
  for (const v of [q.text, q.serial, q.inventory_number]) {
    if (v !== undefined && v.length > 200) throw new Error("Search texts are limited to 200 characters.");
  }
}

export function checkItemtype(itemtype: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(itemtype)) {
    throw new Error(`"${itemtype}" is not an itemtype: give the GLPI class name, e.g. Computer, Monitor or Printer.`);
  }
}

type OptionKey = "id" | "name" | "serial" | "otherserial" | "contact" | "user" | "location" | "state";
const OPTION_UIDS: Record<OptionKey, string> = {
  id: "id", name: "name", serial: "serial", otherserial: "otherserial", contact: "contact",
  user: "User.name", location: "Location.completename", state: "State.completename",
};
const optionIdCache = new Map<string, { ids: Partial<Record<OptionKey, number>>; expires: number }>();

/** Search option IDs of the asset fields, found by uid (the numbers differ: in Rack 7 is the room, not the contact). */
async function assetOptionIds(config: GlpiConfig, itemtype: AssetType): Promise<Partial<Record<OptionKey, number>>> {
  const key = `${config.baseUrl}|${itemtype}`;
  const hit = optionIdCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.ids;
  const raw = (await listSearchOptions(config, itemtype)) as Record<string, { uid?: unknown } | null>;
  const byUid = new Map<string, number>();
  for (const [id, opt] of Object.entries(raw ?? {})) {
    if (/^\d+$/.test(id) && typeof opt?.uid === "string") byUid.set(opt.uid, Number(id));
  }
  const ids: Partial<Record<OptionKey, number>> = {};
  for (const [k, uid] of Object.entries(OPTION_UIDS) as [OptionKey, string][]) {
    const n = byUid.get(`${itemtype}.${uid}`);
    if (n !== undefined) ids[k] = n;
  }
  if (optionIdCache.size > 200) optionIdCache.clear();
  optionIdCache.set(key, { ids, expires: Date.now() + 10 * 60_000 });
  return ids;
}

const cell = (row: Record<string, unknown>, id: number | undefined): string => {
  if (id === undefined) return "";
  const v = row[String(id)];
  return Array.isArray(v) ? v.map(plainValue).filter(Boolean).join(", ") : plainValue(v);
};

/**
 * Assets matching a text (name, serial, inventory number or alternate user name), a serial, an inventory number
 * and/or the user, across the asset types (API v1 search). Up to `limit` rows in all, the total of every type.
 */
export async function searchAssets(config: GlpiConfig, q: AssetQuery): Promise<AssetSearchResult> {
  checkAssetQuery(q);
  const limit = Math.min(ASSET_SEARCH_MAX, Math.max(1, q.limit ?? 20));
  const perType = await mapLimit(assetSearchTypes(q), 4, async (type) => {
    let o: Partial<Record<OptionKey, number>>;
    try {
      o = await assetOptionIds(config, type);
    } catch (e) {
      if (isRightError(e)) return { type, denied: true, rows: [] as AssetHit[], total: 0 };
      throw e;
    }
    const criteria: Record<string, unknown>[] = [];
    const add = (c: Record<string, unknown>) => criteria.push(criteria.length ? { link: "AND", ...c } : c);
    const text = q.text?.trim();
    if (text) {
      const group = (["name", "serial", "otherserial", "contact"] as const)
        .map((k) => o[k])
        .filter((f): f is number => f !== undefined)
        .map((field, i) => ({ ...(i ? { link: "OR" } : {}), field, searchtype: "contains", value: text }));
      add({ criteria: group });
    }
    if (q.serial?.trim() && o.serial !== undefined) add({ field: o.serial, searchtype: "contains", value: q.serial.trim() });
    if (q.inventory_number?.trim() && o.otherserial !== undefined) add({ field: o.otherserial, searchtype: "contains", value: q.inventory_number.trim() });
    if (q.user_id !== undefined && o.user !== undefined) add({ field: o.user, searchtype: "equals", value: Number(q.user_id) });
    const display = [o.id ?? 2, o.name, o.serial, o.otherserial, o.user, o.location, o.state].filter((f): f is number => f !== undefined);
    try {
      const r = await search(config, type, { range: `0-${limit - 1}`, criteria, forcedisplay: display });
      const rows = (r?.data ?? []).map((row): AssetHit => ({
        asset_type: type,
        id: Number(row[String(o.id ?? 2)]),
        name: cell(row, o.name),
        serial: cell(row, o.serial),
        inventory_number: cell(row, o.otherserial),
        user: cell(row, o.user),
        location: cell(row, o.location),
        status: cell(row, o.state),
      }));
      return { type, denied: false, rows, total: Number(r?.totalcount ?? rows.length) };
    } catch (e) {
      if (isRightError(e)) return { type, denied: true, rows: [] as AssetHit[], total: 0 };
      throw e;
    }
  });
  const rows = perType.flatMap((t) => t.rows).slice(0, limit);
  const total = perType.reduce((n, t) => n + t.total, 0);
  return { rows, total, truncated: total > rows.length, not_allowed: perType.filter((t) => t.denied).map((t) => t.type) };
}

/** One asset (or other item) on a ticket, the same shape on API v1 and v2 (MCP Connect route). */
export interface TicketItemRow {
  link_id: number;
  ticket_id: number;
  itemtype: string;
  items_id: number;
  name: string;
  serial: string;
  otherserial: string;
}

const TICKET_ITEM_SCAN_MAX = 100;

/** Items of a ticket the user can see; the others are only counted (GLPI lists them all to whoever sees the ticket). */
export async function ticketItems(config: GlpiConfig, ticketId: number | string): Promise<{ rows: TicketItemRow[]; hidden: number }> {
  const links = toRows(await glpiRequest<unknown>(config, "GET", `/Ticket/${sanitizeId(ticketId)}/Item_Ticket`));
  const checked = await mapLimit(links.slice(0, TICKET_ITEM_SCAN_MAX), 5, async (l): Promise<TicketItemRow | null> => {
    const itemtype = String(l.itemtype ?? "");
    const itemsId = Number(l.items_id);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(itemtype) || !(itemsId > 0)) return null;
    try {
      const it = await glpiRequest<Record<string, unknown>>(config, "GET", `/${itemtype}/${itemsId}`);
      return {
        link_id: Number(l.id), ticket_id: Number(l.tickets_id ?? ticketId), itemtype, items_id: itemsId,
        name: String(it?.name ?? ""), serial: String(it?.serial ?? ""), otherserial: String(it?.otherserial ?? ""),
      };
    } catch (e) {
      if (e instanceof GlpiHttpError && [400, 401, 403, 404].includes(e.status) && !/session/i.test(e.message)) return null;
      throw e;
    }
  });
  const rows = checked.filter((r): r is TicketItemRow => r !== null);
  return { rows, hidden: links.length - rows.length };
}

/** Links an item to a ticket; one already there is returned with already_linked instead of a duplicate. */
export async function addTicketItem(
  config: GlpiConfig,
  ticketId: number | string,
  itemtype: string,
  itemsId: number | string,
): Promise<Partial<TicketItemRow> & { already_linked: boolean }> {
  checkItemtype(itemtype);
  const links = toRows(await glpiRequest<unknown>(config, "GET", `/Ticket/${sanitizeId(ticketId)}/Item_Ticket`));
  const same = links.find((l) => l.itemtype === itemtype && Number(l.items_id) === Number(itemsId));
  const base = { ticket_id: Number(ticketId), itemtype, items_id: Number(itemsId) };
  if (same) return { link_id: Number(same.id), ...base, already_linked: true };
  const created = await glpiRequest<Record<string, unknown>>(config, "POST", "/Item_Ticket", {
    input: { tickets_id: Number(ticketId), itemtype, items_id: Number(itemsId) },
  });
  return { link_id: Number(created?.id), ...base, already_linked: false };
}

/** Removes one item from a ticket by its link ID, after checking the link belongs to that ticket. */
export async function deleteTicketItem(config: GlpiConfig, ticketId: number | string, linkId: number | string) {
  const link = await glpiRequest<Record<string, unknown>>(config, "GET", `/Item_Ticket/${sanitizeId(linkId)}`);
  if (Number(link?.tickets_id) !== Number(ticketId)) {
    throw new Error(`Link ${linkId} is not an item of ticket ${ticketId}. Get the link IDs with glpi_list_ticket_items.`);
  }
  await glpiRequest<unknown>(config, "DELETE", `/Item_Ticket/${sanitizeId(linkId)}`);
  return { link_id: Number(linkId), deleted: true };
}

/**
 * Assets on GLPI's API v2: search across types, the detail sections of one asset, the software installed on it
 * and the assets of a ticket. The software names and the ticket items have no REST route in GLPI's API v2
 * (Ticket_Item is GraphQL only, outside the `api` scope); the NexTool MCP Connect module adds them under
 * /Nextool/mcpconnect, with GLPI's own checks.
 */

import { withQs } from "@nextoolsolutions/mcp-glpi-core";
import {
  ASSET_SEARCH_MAX,
  ASSET_SEARCH_FIELDS,
  assetSearchTypes,
  checkAssetQuery,
  checkItemtype,
  mapLimit,
  type AssetHit,
  type AssetQuery,
  type AssetSearchResult,
  type AssetType,
} from "./assets-client.js";
import { countCollection, getAssetV2, glpiV2Request, GlpiV2ApiError, type GlpiV2Config } from "./glpi-v2-client.js";

type Row = Record<string, unknown>;
const seg = (v: string | number) => encodeURIComponent(String(v));

/** RSQL value in double quotes; a quote or backslash in the text is escaped. */
export function rsqlQuoted(text: string): string {
  return `"${text.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

const like = (prop: string, text: string) => `${prop}=like=${rsqlQuoted(`*${text}*`)}`;
const nameOf = (v: unknown) => (v && typeof v === "object" ? String((v as Row).name ?? "") : "");

/** RSQL filter of the query for one type, with only the properties the type has. */
export function assetFilterV2(type: AssetType, q: AssetQuery): string {
  const f = ASSET_SEARCH_FIELDS[type];
  const parts: string[] = [];
  const text = q.text?.trim();
  if (text) {
    const props = ["name", ...(f.serial ? ["serial", "otherserial"] : []), ...(f.contact ? ["contact"] : [])];
    parts.push(props.length > 1 ? `(${props.map((p) => like(p, text)).join(",")})` : like(props[0], text));
  }
  if (q.serial?.trim() && f.serial) parts.push(like("serial", q.serial.trim()));
  if (q.inventory_number?.trim() && f.serial) parts.push(like("otherserial", q.inventory_number.trim()));
  if (q.user_id !== undefined && f.user) parts.push(`user.id==${Number(q.user_id)}`);
  return parts.join(";");
}

/** Same search as the v1 glpi_search_assets, on /Assets/{itemtype} with RSQL. */
/** Our own filter, built per type from properties checked on GLPI 11/12 (not the ignored-filter check). */
const TRUSTED = { trustedFilter: true } as const;

export async function searchAssetsV2(cfg: GlpiV2Config, q: AssetQuery): Promise<AssetSearchResult> {
  checkAssetQuery(q);
  const limit = Math.min(ASSET_SEARCH_MAX, Math.max(1, q.limit ?? 20));
  const perType = await mapLimit(assetSearchTypes(q), 4, async (type) => {
    const filter = assetFilterV2(type, q);
    const path = `/Assets/${seg(type)}`;
    try {
      const raw = await glpiV2Request<unknown>(cfg, "GET", withQs(path, { filter, limit, sort: "name:asc" }), undefined, TRUSTED);
      const rows = (Array.isArray(raw) ? (raw as Row[]) : []).map((r): AssetHit => ({
        asset_type: type,
        id: Number(r.id),
        name: String(r.name ?? ""),
        serial: String(r.serial ?? ""),
        inventory_number: String(r.otherserial ?? ""),
        user: nameOf(r.user),
        location: nameOf(r.location),
        status: nameOf(r.status),
      }));
      const total = rows.length < limit ? rows.length : ((await countCollection(cfg, path, filter, TRUSTED)) ?? rows.length);
      return { type, denied: false, rows, total };
    } catch (e) {
      if (e instanceof GlpiV2ApiError && e.status === 403) return { type, denied: true, rows: [] as AssetHit[], total: 0 };
      throw e;
    }
  });
  const rows = perType.flatMap((t) => t.rows).slice(0, limit);
  const total = perType.reduce((n, t) => n + t.total, 0);
  return { rows, total, truncated: total > rows.length, not_allowed: perType.filter((t) => t.denied).map((t) => t.type) };
}

// ---------------------------------------------------------------------------
// NexTool MCP Connect routes
// ---------------------------------------------------------------------------

const MODULE_MISSING =
  "This GLPI does not offer this to API v2: it needs the NexTool MCP Connect module (free) active, in the version " +
  "that adds it.";

/**
 * Calls a route of the NexTool MCP Connect module. A 404 is either the item the user cannot see or a GLPI without
 * the module: `probe` (the native read of the item) tells which. A refusal of the module right is named.
 */
async function mcpConnect<T>(
  cfg: GlpiV2Config,
  method: string,
  path: string,
  probe: () => Promise<unknown>,
  notVisible: string,
  body?: unknown,
): Promise<T> {
  try {
    return await glpiV2Request<T>(cfg, method, `/Nextool/mcpconnect${path}`, body, { v23: true });
  } catch (e) {
    if (!(e instanceof GlpiV2ApiError)) throw e;
    if (e.status === 404) {
      // The module answers ERROR_ITEM_NOT_FOUND; GLPI's router answers a route it does not know with an empty 404.
      if (/ERROR_ITEM_NOT_FOUND/.test(e.message)) throw new GlpiV2ApiError(notVisible, 404, method, path);
      try {
        await probe();
      } catch {
        throw new GlpiV2ApiError(notVisible, 404, method, path);
      }
      throw new GlpiV2ApiError(MODULE_MISSING, 404, method, path);
    }
    if (e.status === 403 && /ERROR_RIGHT_MISSING/.test(e.message) && !/Historical|cannot read|cannot change the items|GLPI right/.test(e.message)) {
      throw new GlpiV2ApiError(
        "The connected user's profile lacks the NexTool MCP Connect right 'Connect your own AI assistant', which " +
          "this needs.",
        403, method, path,
      );
    }
    throw e;
  }
}

export function assetSoftwareV2(cfg: GlpiV2Config, itemtype: string, assetId: number | string, p?: { start?: number; limit?: number }) {
  return mcpConnect<Row>(
    cfg, "GET", withQs(`/Asset/${seg(itemtype)}/${seg(assetId)}/Software`, { start: p?.start, limit: p?.limit }),
    () => getAssetV2(cfg, itemtype, assetId), `${itemtype} ${assetId} not found or not visible to the connected user.`,
  );
}

const ticketProbe = (cfg: GlpiV2Config, ticketId: number | string) => () =>
  glpiV2Request<unknown>(cfg, "GET", `/Assistance/Ticket/${seg(ticketId)}`);
const ticketHidden = (ticketId: number | string) => `Ticket ${ticketId} not found or not visible to the connected user.`;

export function ticketItemsV2(cfg: GlpiV2Config, ticketId: number | string) {
  return mcpConnect<Row>(cfg, "GET", `/Ticket/${seg(ticketId)}/Item`, ticketProbe(cfg, ticketId), ticketHidden(ticketId));
}

export function addTicketItemV2(cfg: GlpiV2Config, ticketId: number | string, itemtype: string, itemsId: number | string) {
  checkItemtype(itemtype);
  return mcpConnect<Row>(
    cfg, "POST", `/Ticket/${seg(ticketId)}/Item`, ticketProbe(cfg, ticketId),
    `Ticket ${ticketId}, or ${itemtype} ${itemsId}, not found or not visible to the connected user.`,
    { itemtype, items_id: Number(itemsId) },
  );
}

export function removeTicketItemV2(cfg: GlpiV2Config, ticketId: number | string, linkId: number | string) {
  return mcpConnect<Row>(
    cfg, "DELETE", `/Ticket/${seg(ticketId)}/Item/${seg(linkId)}`, ticketProbe(cfg, ticketId),
    `Link ${linkId} is not an item of ticket ${ticketId}, or the ticket is not visible to the connected user.`,
  );
}

// ---------------------------------------------------------------------------
// Detail sections of one asset
// ---------------------------------------------------------------------------

/** Sections of glpi_v2_get_asset_details: native routes of GLPI's API 2.3 (software names: MCP Connect). */
export const V2_DETAIL_SECTIONS = [
  "operating_system",
  "components",
  "volumes",
  "remote_management",
  "software",
  "antivirus",
  "virtual_machines",
  "peripherals",
  "contracts",
  "infocom",
] as const;
export type V2DetailSection = (typeof V2_DETAIL_SECTIONS)[number];
export const V2_DEFAULT_SECTIONS: readonly V2DetailSection[] = ["operating_system", "components", "volumes", "remote_management"];

const SECTION_ROUTE: Record<Exclude<V2DetailSection, "components" | "software">, string> = {
  operating_system: "OSInstallation",
  volumes: "Volume",
  remote_management: "RemoteManagement",
  antivirus: "Antivirus",
  virtual_machines: "VirtualMachine",
  peripherals: "PeripheralConnection",
  contracts: "Contract",
  infocom: "Infocom",
};

/** The same keys in every row of every section: the asset is already known. */
const ROW_NOISE = new Set(["itemtype", "items_id", "entity", "is_recursive", "is_deleted", "date_creation", "date_mod", "links"]);

/** Row without the repeated keys and the empty values. */
export function compactV2Row(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (ROW_NOISE.has(k) || v === null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    out[k] = v;
  }
  return out;
}

const HW = ["Computer", "NetworkEquipment", "Peripheral", "Phone", "Printer"] as const;
/**
 * Components each asset type can hold: GLPI's $CFG_GLPI['itemdevice<type>_types'] (the same in GLPI 11 and 12),
 * under the names of API v2. Asking a type for a component it cannot hold is a 500 in GLPI (Monitor + SIMCard),
 * so only these pairs are read; Monitor, Software and Rack hold none. SIM cards are left out on purpose: they carry
 * the PIN and PUK codes, which GLPI guards with a right of their own, and GLPI 11's route for them fails (500) on a
 * group column that 11 moved to glpi_groups_items.
 */
export const COMPONENT_AFFINITY: Readonly<Record<string, readonly string[]>> = {
  Battery: ["Computer", "Peripheral", "Phone", "Printer"],
  Camera: ["Computer", "Phone"],
  Case: ["Computer"],
  Controller: HW,
  Drive: ["Computer", "Peripheral"],
  Firmware: HW,
  GenericDevice: [...HW, "Enclosure"],
  GraphicCard: ["Computer", "Phone"],
  HardDrive: HW,
  Memory: HW,
  NetworkCard: HW,
  PCIDevice: [...HW, "Enclosure"],
  PowerSupply: ["Computer", "NetworkEquipment", "Peripheral", "Phone", "Enclosure"],
  Processor: ["Computer", "Phone"],
  Sensor: ["Computer", "Peripheral", "Phone"],
  SoundCard: ["Computer"],
  Systemboard: ["Computer", "Phone"],
};

export function componentTypesOf(itemtype: string): string[] {
  return Object.entries(COMPONENT_AFFINITY).filter(([, types]) => types.includes(itemtype)).map(([name]) => name);
}

function capped(rows: Row[], max: number): { rows: Row[]; more?: number } {
  return rows.length > max ? { rows: rows.slice(0, max), more: rows.length - max } : { rows };
}

/**
 * One asset with the sections asked: its record, then each section as a list (infocom as one object). A section
 * the asset type does not have (404) is left out; one the profile cannot read is named in not_allowed.
 */
export async function assetDetailsV2(
  cfg: GlpiV2Config,
  itemtype: string,
  assetId: number | string,
  sections: readonly V2DetailSection[] = V2_DEFAULT_SECTIONS,
  maxItems = 25,
): Promise<Row> {
  const record = ((await getAssetV2(cfg, itemtype, assetId)) ?? {}) as Row;
  // The record without its empty values: a fresh asset has dozens of nulls and false flags nobody asked about.
  const asset = Object.fromEntries(
    Object.entries(record).filter(([, v]) => v !== null && v !== "" && v !== false && !(Array.isArray(v) && v.length === 0)),
  );
  const base = `/Assets/${seg(itemtype)}/${seg(assetId)}`;
  const out: Row = { asset };
  const notAllowed: string[] = [];
  const notes: string[] = [];
  const read = async (section: string, path: string): Promise<unknown | undefined> => {
    try {
      return await glpiV2Request<unknown>(cfg, "GET", path, undefined, { v23: true });
    } catch (e) {
      if (e instanceof GlpiV2ApiError && e.status === 403) notAllowed.push(section);
      else if (!(e instanceof GlpiV2ApiError && (e.status === 404 || e.status === 400))) throw e;
      return undefined;
    }
  };
  await Promise.all(sections.map(async (section) => {
    if (section === "components") {
      const types = componentTypesOf(itemtype);
      if (!types.length) return;
      const found: Row = {};
      const failed: string[] = [];
      await mapLimit(types, 6, async (t) => {
        let raw: unknown;
        try {
          raw = await read("components", `${base}/Component/${t}`);
        } catch (e) {
          // One component type GLPI cannot list must not hide the others.
          if (e instanceof GlpiV2ApiError && e.status >= 500) return void failed.push(t);
          throw e;
        }
        const rows = Array.isArray(raw) ? (raw as Row[]).map(compactV2Row) : [];
        if (rows.length) found[t] = capped(rows, maxItems).rows;
      });
      if (Object.keys(found).length || !notAllowed.includes("components")) out.components = found;
      if (failed.length) notes.push(`GLPI failed to list these components: ${failed.sort().join(", ")}.`);
      return;
    }
    if (section === "software") {
      try {
        const r = await assetSoftwareV2(cfg, itemtype, assetId, { limit: Math.min(100, maxItems) });
        out.software = { total: r.total, rows: r.rows };
      } catch (e) {
        if (!(e instanceof GlpiV2ApiError) || e.message !== MODULE_MISSING) {
          if (e instanceof GlpiV2ApiError && e.status === 403) {
            notAllowed.push("software");
            return;
          }
          throw e;
        }
        const raw = await read("software", `${base}/SoftwareInstallation`);
        const rows = Array.isArray(raw) ? (raw as Row[]).map(compactV2Row) : [];
        out.software = capped(rows, maxItems);
        notes.push("Software shows the installed versions only: the software names need the NexTool MCP Connect module on the GLPI.");
      }
      return;
    }
    const raw = await read(section, `${base}/${SECTION_ROUTE[section]}`);
    if (raw === undefined) return;
    out[section] = Array.isArray(raw) ? capped((raw as Row[]).map(compactV2Row), maxItems) : compactV2Row(raw as Row);
  }));
  if (notAllowed.length) out.not_allowed = [...new Set(notAllowed)];
  if (notes.length) out.note = notes.join(" ");
  return out;
}

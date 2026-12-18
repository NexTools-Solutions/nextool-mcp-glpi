import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { catalogueRead } from "./catalogue.js";
import {
  MAX_RESPONSE_CHARS,
  jsonResult,
  makeWrap,
} from "@nextoolsolutions/mcp-glpi-core";
import type { GlpiV2Config, ITILItemtype } from "./glpi-v2-client.js";
import type { FetchImpl } from "@nextoolsolutions/mcp-glpi-core";
import { itemIdSchema } from "./ids.js";
import { TICKET_STATUS_FILTERS, normalizeStatuses, statusCodes } from "./ticket-lists.js";
import { statusKind, v2Labels, withV2Labels, type LabelKind } from "./labels.js";
import { registerV1CompatTools } from "./tools-v1-compat.js";
import { addTeamMemberOnce, chronological, itilInput, setActors, teamMemberInput, timelineInput } from "./itil-input.js";
import { solutionCatalogue, solutionInputV2 } from "./solution-input.js";
import { timelineInputV2 } from "./timeline-fields.js";
import {
  // Entity
  listEntities, getEntity, createEntity, updateEntity, deleteEntity,
  // Ticket
  listTickets, getTicket, createTicket, updateTicket, deleteTicket,
  // Change
  listChanges, getChange, createChange, updateChange,
  // Problem
  listProblems, getProblem, createProblem, updateProblem,
  // Timeline
  listTimeline, addFollowup, addSolution, addTask, addValidation, updateValidation,
  // Team Members
  listTeamMembers, removeTeamMember,
  // Users
  listUsers, getUser, getMe, createUser, updateUser,
  // Groups
  listGroups, getGroup, createGroup,
  // Knowledgebase
  listKBArticles, getKBArticle, createKBArticle, updateKBArticle, listKBCategories, getKBCategory,
  // Dropdowns
  listITILCategories, getITILCategory, listLocations, listRequestTypes, listSolutionTypes, listSolutionTemplates,
  // Documents
  listDocuments, getDocument, createDocument, downloadDocument,
  // Rules
  listRuleCollections, listRules, getRule, createRule,
  // Session & Status
  getSession, healthCheck,
  // Assets
  listAssetsV2, getAssetV2, assetHistoryV2, assetItilV2,
} from "./glpi-v2-client.js";
import { ASSET_TYPES, ITIL_LINK_KINDS } from "./assets-client.js";
import { changeActiveProfileV2, getActiveProfileV2 } from "./profile-v2.js";
import { callNextoolWrite, getNextoolContract, getNextoolData, shapeContract } from "./nextool-modules-v2.js";
import { ASSET_SEARCH_DESCRIPTION, assetSearchInput, assetSearchOutput, ticketItemtypeSchema } from "./asset-tool-schemas.js";
import {
  addTicketItemV2,
  assetDetailsV2,
  removeTicketItemV2,
  searchAssetsV2,
  ticketItemsV2,
  V2_DEFAULT_SECTIONS,
  V2_DETAIL_SECTIONS,
} from "./assets-v2.js";

/**
 * GLPI 11 High-level API v2 tools (OAuth2): the `glpi_v2_*` family.
 * Registered on a server whose write policy, payload formatting and create
 * idempotency are already installed (see index.ts).
 */
/**
 * GLPI's total for a listing, from `Content-Range: <from>-<to>/<total>`, and whether rows remain after this page.
 * An empty page reads `*` or nothing before the slash: then nothing remains.
 */
export function totalOf(range: string | null | undefined): { total: number; hasMore: boolean } | undefined {
  const m = /^\s*(?:(\d+)\s*-\s*(\d+)|\*)?\s*\/\s*(\d+)\s*$/.exec(range ?? "");
  if (!m) return undefined;
  const total = Number(m[3]);
  const to = m[2] !== undefined ? Number(m[2]) : undefined;
  return { total, hasMore: to !== undefined && to + 1 < total };
}

export interface RegisterV2Options {
  /** Also serve the everyday ticket tools under their v1 names (see tools-v1-compat.ts). */
  v1Compat?: boolean;
}

export function registerV2Tools(server: McpServer, config: GlpiV2Config, opts: RegisterV2Options = {}): void {
  // ---------------------------------------------------------------------------
  // Result helpers (shared — see @nextoolsolutions/mcp-glpi-core)
  // ---------------------------------------------------------------------------

  const wrap = makeWrap(() =>
    !config.baseUrl
    || (!config.accessTokenProvider && (!config.clientId || !config.clientSecret || !config.username || !config.password))
      ? "GLPI_V2_URL, GLPI_V2_CLIENT_ID, GLPI_V2_CLIENT_SECRET, GLPI_V2_USERNAME and GLPI_V2_PASSWORD are required."
      : null,
  );

  // ---------------------------------------------------------------------------
  // ITIL writes: v1 field names converted, people through the team endpoint
  // (see itil-input.ts: the v2 API drops unknown properties without an error)
  // ---------------------------------------------------------------------------

  const ITIL_FIELDS = "Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set.";
  const ITIL_CREATE = { Ticket: createTicket, Change: createChange, Problem: createProblem } as const;
  const ITIL_UPDATE = { Ticket: updateTicket, Change: updateChange, Problem: updateProblem } as const;

  async function createItil(itemtype: ITILItemtype, input: Record<string, unknown>): Promise<unknown> {
    const { data, actors } = itilInput(input);
    const created = ((await ITIL_CREATE[itemtype](config, data)) ?? {}) as Record<string, unknown>;
    const id = Number(created.id);
    if (!Number.isInteger(id) || id <= 0) return created;
    if (itemtype === "Ticket" && !actors.some((a) => a.role === "requester")) {
      // The v2 API does not make the author the requester, as the GLPI form and the v1 API do.
      const s = (await getSession(config).catch(() => null)) as { user_id?: unknown } | null;
      if (typeof s?.user_id === "number") actors.unshift({ type: "User", id: s.user_id, role: "requester", key: "_users_id_requester" });
    }
    const failed = await setActors(config, itemtype, id, actors);
    return failed.length ? { ...created, actors_not_set: failed } : created;
  }

  async function updateItil(itemtype: ITILItemtype, itemId: number | string, input: Record<string, unknown>): Promise<unknown> {
    const { data, actors } = itilInput(input);
    const updated = Object.keys(data).length ? await ITIL_UPDATE[itemtype](config, itemId, data) : { id: Number(itemId) };
    const failed = await setActors(config, itemtype, itemId, actors);
    return failed.length ? { ...(updated as Record<string, unknown>), actors_not_set: failed } : updated;
  }

  // ---------------------------------------------------------------------------
  // Reusable schemas
  // ---------------------------------------------------------------------------

  const listParamsSchema = z.object({
    filter: z.string().optional().describe(
      "RSQL filter on the fields as the API v2 names them (e.g. name=like=*Client*; nested fields with a dot: " +
      "status.id==2, entity.id==0). A field the item does not have is refused with the list of valid fields " +
      "(the API itself would ignore it and return everything).",
    ),
    start: z.number().optional().describe("Offset (default 0)"),
    limit: z.number().optional().describe("Max items (default 100)"),
    sort: z.string().optional().describe("Sort (e.g. name:asc)"),
  });

  const itilItemtypeSchema = z.enum(["Ticket", "Change", "Problem"]).describe("ITIL item type");
  /** Approvals exist on tickets and changes only (GLPI has no problem validation; the route answered 404). */
  const approvalItemtypeSchema = z.enum(["Ticket", "Change"]).describe("Ticket or Change (problems have no approvals)");

  /** Default order of the ITIL listings: latest update first (the API default is id ascending). */
  const RECENT_FIRST = "date_mod:desc";
  const itilListSchema = listParamsSchema.extend({
    sort: z.string().optional().describe("Sort, e.g. date_mod:desc (default), date:desc, id:asc, priority:desc"),
    include_deleted: z.boolean().optional().describe("Also list items in the trash (default false, as in GLPI's own lists)"),
  });
  // A new enum for each use: one instance used twice becomes a JSON Schema $ref
  // (#/properties/status/anyOf/0) that some clients cannot resolve.
  const statusEnum = () => z.enum(TICKET_STATUS_FILTERS);

  /**
   * Coded fields of the ITIL items: the v2 labels status ({id, name}) but sends
   * priority, urgency, impact and the ticket type as numbers. Each gets a
   * `<field>_name` in the language of the status labels (see v2Labels).
   */
  const ITIL_CODES: readonly (readonly [string, LabelKind])[] = [
    ["priority", "priority"],
    ["urgency", "urgency"],
    ["impact", "impact"],
  ];
  const TICKET_CODES: readonly (readonly [string, LabelKind])[] = [...ITIL_CODES, ["type", "ticket_type"]];

  /** Adds the `_name` labels to one ITIL item or a list of them; anything else passes through. */
  async function labelItil(itemtype: ITILItemtype, result: unknown): Promise<unknown> {
    const rows = Array.isArray(result) ? result : result && typeof result === "object" ? [result] : [];
    if (rows.length === 0) return result;
    const labels = await v2Labels(config, {
      kind: statusKind(itemtype),
      statuses: rows.map((r) => (r as { status?: unknown } | null)?.status),
    });
    const codes = itemtype === "Ticket" ? TICKET_CODES : ITIL_CODES;
    const out = rows.map((r) => withV2Labels(r, labels, codes));
    return Array.isArray(result) ? out : out[0];
  }

  /**
   * A listing with GLPI's total: the API sends it in the Content-Range header of the page
   * (`<from>-<to>/<total>`), which was dropped. Read from the same request; rows unchanged, `total` added.
   */
  async function paged(call: (cfg: GlpiV2Config) => Promise<unknown>): Promise<unknown> {
    let range: string | null = null;
    const inner: FetchImpl = config.fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
    const capturing: FetchImpl = async (url, init) => {
      const res = await inner(url, init);
      const cr = res.headers?.get?.("content-range");
      if (cr) range = cr;
      return res;
    };
    const rows = await call({ ...config, fetchImpl: capturing });
    if (!Array.isArray(rows)) return rows;
    const t = totalOf(range);
    return { data: rows, ...(t ? { total: t.total, has_more: t.hasMore } : {}) };
  }

  /**
   * Rows of one page and GLPI's total for the whole listing (`Content-Range: <from>-<to>/<total>`).
   * The v1Compat listings shape the rows themselves, so they get the parts instead of `paged`'s object.
   */
  async function pagedRows(call: (cfg: GlpiV2Config) => Promise<unknown>): Promise<{ rows: Record<string, unknown>[]; total?: number; hasMore?: boolean }> {
    const r = (await paged(call)) as { data?: unknown; total?: number; has_more?: boolean } | unknown[];
    if (Array.isArray(r)) return { rows: r as Record<string, unknown>[] };
    const rows = Array.isArray(r?.data) ? (r.data as Record<string, unknown>[]) : [];
    return { rows, total: r?.total, hasMore: r?.has_more };
  }

  /**
   * Leaves the trash out of an ITIL listing, on the request. GLPI's API v2 lists trashed tickets, changes and
   * problems with the others; dropping them after the page came back shrank the page and made `total` count them
   * (nextool-mcp-glpi#5). The caller's filter is kept and ANDed.
   */
  function withoutTrash(filter: string | undefined, includeDeleted?: boolean): string | undefined {
    if (includeDeleted) return filter;
    return filter ? `(${filter});is_deleted==false` : "is_deleted==false";
  }

  /** RSQL on status.id for the status names; the caller's filter is kept and ANDed. */
  function withStatusFilter(filter: string | undefined, status: string | readonly string[] | undefined): string | undefined {
    const statuses = normalizeStatuses(status);
    if (statuses.length === 0) return filter;
    const codes = statusCodes(statuses);
    const rsql = codes.length === 1 ? `status.id==${codes[0]}` : `status.id=in=(${codes.join(",")})`;
    return filter ? `(${filter});${rsql}` : rsql;
  }


  // ===========================================================================
  // ENTITY (5 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_entities",
    {
      title: "List entities",
      description: "List entities via /Administration/Entity. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => listEntities(c, p)))),
  );

  server.registerTool(
    "glpi_v2_get_entity",
    {
      title: "Get entity",
      description: "Retrieve a single entity by ID.",
      inputSchema: z.object({ entityId: itemIdSchema("Entity ID", { allowZero: true }) }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ entityId }) => jsonResult(await getEntity(config, entityId))),
  );

  server.registerTool(
    "glpi_v2_create_entity",
    {
      title: "Create entity",
      description: "Create a new entity. Fields: name (required), comment, entities_id (parent).",
      inputSchema: z.object({
        input: z.record(z.unknown()).describe(
          'Entity data (e.g. { "name": "My Entity", "entities_id": 0 }); also address, postcode, city, state, country, ' +
            "phone, fax, email, website, registration_number, admin_email and the other notification e-mails",
        ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createEntity(config, input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_update_entity",
    {
      title: "Update entity",
      description: "Update an existing entity by ID.",
      inputSchema: z.object({
        entityId: itemIdSchema("Entity ID", { allowZero: true }),
        input: z.record(z.unknown()).describe("Fields to update"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ entityId, input }) => jsonResult(await updateEntity(config, entityId, input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_delete_entity",
    {
      title: "Delete entity",
      description: "Delete an entity by ID. Use force=true for permanent deletion.",
      inputSchema: z.object({
        entityId: itemIdSchema("Entity ID", { allowZero: true }),
        force: z.boolean().optional().describe("Force permanent deletion"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ entityId, force }) => {
      await deleteEntity(config, entityId, force);
      return jsonResult({ ok: true });
    }),
  );

  // ===========================================================================
  // TICKET (5 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_tickets",
    {
      title: "List tickets",
      description:
        "List tickets via /Assistance/Ticket, most recently updated first by default. Filter by status " +
        "(status: 'open' = not solved nor closed) and/or an RSQL filter; each ticket carries its team " +
        "(requester, assigned, observer) with names. The v2 API cannot filter on the team, so this tool " +
        "cannot narrow to the connected user's own tickets; the v1 family can, when it is enabled." +
        " Coded fields carry labels beside them (priority_name, urgency_name, impact_name, type_name) in the GLPI user's language." +
        " The result has `total` (every matching item, not just this page) and `has_more`: to answer \"how many\", use `total`, never the number of rows. Items in the trash are left out unless include_deleted is true.",
      inputSchema: itilListSchema.extend({
        status: z
          .union([statusEnum(), z.array(statusEnum())])
          .optional()
          .describe(
            "Only tickets in these statuses: new, assigned (= processing), planned, pending, solved, closed, " +
              "approval (GLPI 11+: waiting for approval), or open (= every status but solved and closed). One name or a " +
            "list. Default: every status.",
          ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ status, include_deleted, ...p }) =>
      jsonResult(
        await paged(async (c) =>
          labelItil("Ticket", await listTickets(c, {
            ...p, sort: p.sort ?? RECENT_FIRST, filter: withoutTrash(withStatusFilter(p.filter, status), include_deleted),
          })),
        ),
      ),
    ),
  );

  server.registerTool(
    "glpi_v2_get_ticket",
    {
      title: "Get ticket",
      description:
        "Retrieve a single ticket by ID. Coded fields carry labels beside them (priority_name, urgency_name, impact_name, type_name) in the GLPI user's language.",
      inputSchema: z.object({ ticketId: itemIdSchema("Ticket ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ ticketId }) => jsonResult(await labelItil("Ticket", await getTicket(config, ticketId)))),
  );

  server.registerTool(
    "glpi_v2_create_ticket",
    {
      title: "Create ticket",
      description:
        "Create a new ticket; name is required. " + ITIL_FIELDS +
        " Without a requester, the connected user becomes the requester.",
      inputSchema: z.object({
        input: z.record(z.unknown()).describe(
          'Ticket data (e.g. { "name": "Issue", "content": "Details", "category": 3, "location": 2, "_users_id_requester": 5 })',
        ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createItil("Ticket", input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_update_ticket",
    {
      title: "Update ticket",
      description: "Update an existing ticket by ID. " + ITIL_FIELDS,
      inputSchema: z.object({
        ticketId: itemIdSchema("Ticket ID"),
        input: z.record(z.unknown()).describe('Fields to update (e.g. { "category": 3, "location": 2 })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ ticketId, input }) => jsonResult(await updateItil("Ticket", ticketId, input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_delete_ticket",
    {
      title: "Delete ticket",
      description: "Delete a ticket by ID. Use force=true for permanent deletion.",
      inputSchema: z.object({
        ticketId: itemIdSchema("Ticket ID"),
        force: z.boolean().optional().describe("Force permanent deletion"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ ticketId, force }) => {
      await deleteTicket(config, ticketId, force);
      return jsonResult({ ok: true });
    }),
  );

  // ===========================================================================
  // CHANGE (4 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_changes",
    {
      title: "List changes",
      description:
        "List change requests via /Assistance/Change, most recently updated first by default. Supports RSQL filter, pagination and sorting." +
        " Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language." +
        " The result has `total` (every matching item, not just this page) and `has_more`: to answer \"how many\", use `total`, never the number of rows. Items in the trash are left out unless include_deleted is true.",
      inputSchema: itilListSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ include_deleted, ...p }) =>
      jsonResult(await paged(async (c) =>
        labelItil("Change", await listChanges(c, { ...p, sort: p.sort ?? RECENT_FIRST, filter: withoutTrash(p.filter, include_deleted) })))),
    ),
  );

  server.registerTool(
    "glpi_v2_get_change",
    {
      title: "Get change",
      description: "Retrieve a single change by ID. Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language.",
      inputSchema: z.object({ changeId: itemIdSchema("Change ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ changeId }) => jsonResult(await labelItil("Change", await getChange(config, changeId)))),
  );

  server.registerTool(
    "glpi_v2_create_change",
    {
      title: "Create change",
      description: "Create a new change request; name is required. " + ITIL_FIELDS,
      inputSchema: z.object({
        input: z.record(z.unknown()).describe('Change data (e.g. { "name": "Server upgrade", "category": 3 })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createItil("Change", input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_update_change",
    {
      title: "Update change",
      description: "Update an existing change by ID. " + ITIL_FIELDS,
      inputSchema: z.object({
        changeId: itemIdSchema("Change ID"),
        input: z.record(z.unknown()).describe("Fields to update"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ changeId, input }) => jsonResult(await updateItil("Change", changeId, input as Record<string, unknown>))),
  );

  // ===========================================================================
  // PROBLEM (4 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_problems",
    {
      title: "List problems",
      description:
        "List problems via /Assistance/Problem, most recently updated first by default. Supports RSQL filter, pagination and sorting." +
        " Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language." +
        " The result has `total` (every matching item, not just this page) and `has_more`: to answer \"how many\", use `total`, never the number of rows. Items in the trash are left out unless include_deleted is true.",
      inputSchema: itilListSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ include_deleted, ...p }) =>
      jsonResult(await paged(async (c) =>
        labelItil("Problem", await listProblems(c, { ...p, sort: p.sort ?? RECENT_FIRST, filter: withoutTrash(p.filter, include_deleted) })))),
    ),
  );

  server.registerTool(
    "glpi_v2_get_problem",
    {
      title: "Get problem",
      description: "Retrieve a single problem by ID. Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language.",
      inputSchema: z.object({ problemId: itemIdSchema("Problem ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ problemId }) => jsonResult(await labelItil("Problem", await getProblem(config, problemId)))),
  );

  server.registerTool(
    "glpi_v2_create_problem",
    {
      title: "Create problem",
      description: "Create a new problem; name is required. " + ITIL_FIELDS,
      inputSchema: z.object({
        input: z.record(z.unknown()).describe('Problem data (e.g. { "name": "Network outage", "category": 3 })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createItil("Problem", input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_update_problem",
    {
      title: "Update problem",
      description: "Update an existing problem by ID. " + ITIL_FIELDS,
      inputSchema: z.object({
        problemId: itemIdSchema("Problem ID"),
        input: z.record(z.unknown()).describe("Fields to update"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ problemId, input }) => jsonResult(await updateItil("Problem", problemId, input as Record<string, unknown>))),
  );

  // ===========================================================================
  // TIMELINE (6 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_timeline",
    {
      title: "List timeline",
      description:
        "Timeline entries (followups, solutions, tasks, validations) of a Ticket, Change or Problem, oldest " +
        "first. Paged with start/limit over the whole timeline (the API sends every entry; the page is cut here) " +
        "and `total` gives the number of entries; for the latest entries start at total - limit. Validation and " +
        "solution statuses carry status_name, task states state_name.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        start: z.number().int().min(0).optional().describe("Offset in the timeline (default 0)"),
        limit: z.number().int().optional().describe("Max entries (default 25, ceiling 100)"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, start, limit }) => {
      const raw = await listTimeline(config, itemtype, itemId);
      const entries = chronological(Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [], (e) => {
        const item = (e.item ?? {}) as Record<string, unknown>;
        return item.date ?? item.date_creation ?? item.submission_date;
      });
      // The API ignores start/limit on /Timeline (checked on GLPI 11.0.7): the page is cut from the full list.
      const from = start ?? 0;
      const size = Math.min(Math.max(limit ?? 25, 1), 100);
      const page = entries.slice(from, from + size);
      const labels = page.length ? await v2Labels(config) : undefined;
      const data = labels
        ? page.map((e) =>
            e.type === "Validation" || e.type === "Solution"
              ? { ...e, item: withV2Labels(e.item, labels, [["status", "validation_status"]]) }
              : e.type === "Task"
                ? { ...e, item: withV2Labels(e.item, labels, [["state", "task_state"]]) }
                : e,
          )
        : page;
      return jsonResult({ data, total: entries.length });
    }),
  );

  server.registerTool(
    "glpi_v2_add_followup",
    {
      title: "Add followup",
      description:
        "Add a followup to a Ticket, Change or Problem. Fields: content, is_private, request_type (request type ID) " +
        "and followup_template (followup template ID: its text, privacy and request source are used for what is not " +
        "sent; a template with variables needs content). The v1 names requesttypes_id and itilfollowuptemplates_id " +
        "are accepted and converted. API v2 cannot set Pending or answer a solution from a followup: those are " +
        "refused, not dropped.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        input: z.record(z.unknown()).describe('Followup data (e.g. { "content": "Update on this ticket" })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, input }) =>
      jsonResult(await addFollowup(config, itemtype, itemId, await timelineInputV2(config, "followup", input as Record<string, unknown>))),
    ),
  );

  server.registerTool(
    "glpi_v2_add_solution",
    {
      title: "Add solution",
      description:
        "Add a solution to a Ticket, Change or Problem. Fields: content (solution text), type (solution type ID, " +
        "glpi_v2_list_solution_types) and solution_template (solution template ID, glpi_v2_list_solution_templates: " +
        "its text and type are used for what is not sent; a template with variables needs content). The v1 names " +
        "solutiontypes_id and solutiontemplates_id are accepted and converted. GLPI refuses a second solution while " +
        "one is pending approval.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        input: z
          .record(z.unknown())
          .describe('Solution data (e.g. { "content": "Resolved by...", "type": 2 } or { "solution_template": 3 })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, input }) =>
      jsonResult(await addSolution(config, itemtype, itemId, await solutionInputV2(config, input as Record<string, unknown>))),
    ),
  );

  server.registerTool(
    "glpi_v2_add_task",
    {
      title: "Add task",
      description:
        "Add a task to a Ticket, Change or Problem. Fields: content, state (0 information, 1 to do, 2 done), duration " +
        "(seconds), user_tech (technician user ID), group_tech (group ID), category (task category ID), is_private, " +
        "planned_begin / planned_end and task_template (task template ID: its text, category, duration, state, " +
        "technician and group are used for what is not sent; a template with variables needs content). The v1 names " +
        "actiontime, users_id_tech, groups_id_tech, taskcategories_id, begin, end and tasktemplates_id are accepted " +
        "and converted. API v2 cannot set Pending from a task: that is refused, not dropped.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        input: z.record(z.unknown()).describe('Task data (e.g. { "content": "Investigate root cause", "state": 1 })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, input }) =>
      jsonResult(await addTask(config, itemtype, itemId, await timelineInputV2(config, "task", input as Record<string, unknown>))),
    ),
  );

  server.registerTool(
    "glpi_v2_add_validation",
    {
      title: "Add validation request",
      description: "Request validation (approval) for a Ticket or Change.",
      inputSchema: z.object({
        itemtype: approvalItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        input: z.record(z.unknown()).describe(
          'Validation data: { "requested_approver_type": "User" | "Group", "requested_approver_id": <ID>, ' +
            '"submission_comment": "Please review" }. users_id_validate, groups_id_validate and comment_submission are accepted.',
        ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, input }) =>
      jsonResult(await addValidation(config, itemtype, itemId, timelineInput("validation", input as Record<string, unknown>))),
    ),
  );

  server.registerTool(
    "glpi_v2_update_validation",
    {
      title: "Update validation",
      description: "Approve or refuse a validation request.",
      inputSchema: z.object({
        itemtype: approvalItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        validationId: itemIdSchema("Validation ID"),
        input: z.record(z.unknown()).describe(
          'Validation update: { "status": 3 (approved) | 4 (refused), "approval_comment": "Approved" }; comment_validation is accepted.',
        ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, validationId, input }) =>
      jsonResult(await updateValidation(config, itemtype, itemId, validationId,
        timelineInput("validation_update", input as Record<string, unknown>))),
    ),
  );

  // ===========================================================================
  // TEAM MEMBERS (3 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_team_members",
    {
      title: "List team members",
      description: "List all team members (requester, assigned, observer, etc.) of an ITIL item.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId }) => jsonResult(await listTeamMembers(config, itemtype, itemId))),
  );

  server.registerTool(
    "glpi_v2_add_team_member",
    {
      title: "Add team member",
      description:
        "Add a user, group or supplier as a team member (requester, assigned or observer) to an ITIL item. " +
        "A member already on the item with that role is reported as already_member, not as an error. " +
        "Creating a ticket without a requester already makes the connected user its requester.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        input: z.record(z.unknown()).describe(
          'Member data: { "type": "User" | "Group" | "Supplier", "id": <member ID>, "role": "requester" | "assigned" | "observer" }, ' +
            'e.g. { "type": "User", "id": 5, "role": "requester" }',
        ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, input }) => {
      const member = teamMemberInput(input as Record<string, unknown>);
      const { already_member } = await addTeamMemberOnce(config, itemtype, itemId, member);
      return jsonResult({ ok: true, ...member, ...(already_member ? { already_member: true } : {}) });
    }),
  );

  server.registerTool(
    "glpi_v2_remove_team_member",
    {
      title: "Remove team member",
      description:
        "Remove a user, group or supplier from the team of an ITIL item, in one role (requester, assigned or " +
        "observer), as listed by glpi_v2_list_team_members.",
      inputSchema: z.object({
        itemtype: itilItemtypeSchema,
        itemId: itemIdSchema("Item ID"),
        input: z.record(z.unknown()).describe(
          'Member to remove: { "type": "User" | "Group" | "Supplier", "id": <member ID>, "role": "requester" | "assigned" | "observer" }',
        ),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ itemtype, itemId, input }) => {
      const member = teamMemberInput(input as Record<string, unknown>);
      await removeTeamMember(config, itemtype, itemId, member);
      return jsonResult({ ok: true, ...member });
    }),
  );

  // ===========================================================================
  // USERS (5 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_users",
    {
      title: "List users",
      description:
        "List users via /Administration/User. Supports RSQL filter, pagination and sorting. The login is " +
        "`username` (not `name`); names are `firstname` and `realname`, e-mails `emails.email` " +
        "(e.g. filter: realname=like=*silva*).",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => listUsers(c, p)))),
  );

  server.registerTool(
    "glpi_v2_get_user",
    {
      title: "Get user",
      description: "Retrieve a single user by ID.",
      inputSchema: z.object({ userId: itemIdSchema("User ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ userId }) => jsonResult(await getUser(config, userId))),
  );

  server.registerTool(
    "glpi_v2_get_me",
    {
      title: "Get current user",
      description: "Retrieve the currently authenticated user's profile (who \"me\" is: id, login, names).",
      inputSchema: z.object({}),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async () => jsonResult(await getMe(config))),
  );

  server.registerTool(
    "glpi_v2_create_user",
    {
      title: "Create user",
      description: "Create a new user.",
      inputSchema: z.object({
        input: z.record(z.unknown()).describe('User data (e.g. { "username": "jdoe", "realname": "Doe", "firstname": "John" }; the v1 name for the login, name, is accepted)'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createUser(config, input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_update_user",
    {
      title: "Update user",
      description: "Update an existing user by ID.",
      inputSchema: z.object({
        userId: itemIdSchema("User ID"),
        input: z.record(z.unknown()).describe("Fields to update"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ userId, input }) => jsonResult(await updateUser(config, userId, input as Record<string, unknown>))),
  );

  // ===========================================================================
  // GROUPS (3 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_groups",
    {
      title: "List groups",
      description: "List groups via /Administration/Group. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => listGroups(c, p)))),
  );

  server.registerTool(
    "glpi_v2_get_group",
    {
      title: "Get group",
      description: "Retrieve a single group by ID.",
      inputSchema: z.object({ groupId: itemIdSchema("Group ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ groupId }) => jsonResult(await getGroup(config, groupId))),
  );

  server.registerTool(
    "glpi_v2_create_group",
    {
      title: "Create group",
      description: "Create a new group.",
      inputSchema: z.object({
        input: z.record(z.unknown()).describe('Group data (e.g. { "name": "IT Support", "comment": "Level 1" })'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createGroup(config, input as Record<string, unknown>))),
  );

  // ===========================================================================
  // KNOWLEDGEBASE (6 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_kb_articles",
    {
      title: "List KB articles",
      description: "List knowledge base articles. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => listKBArticles(c, p)))),
  );

  server.registerTool(
    "glpi_v2_get_kb_article",
    {
      title: "Get KB article",
      description: "Retrieve a single knowledge base article by ID.",
      inputSchema: z.object({ articleId: itemIdSchema("Article ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ articleId }) => jsonResult(await getKBArticle(config, articleId))),
  );

  server.registerTool(
    "glpi_v2_create_kb_article",
    {
      title: "Create KB article",
      description: "Create a new knowledge base article.",
      inputSchema: z.object({
        input: z.record(z.unknown()).describe('Article data (e.g. { "name": "How to...", "content": "<p>Steps...</p>" }; the v1 name answer is accepted)'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createKBArticle(config, input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_update_kb_article",
    {
      title: "Update KB article",
      description: "Update an existing knowledge base article by ID.",
      inputSchema: z.object({
        articleId: itemIdSchema("Article ID"),
        input: z.record(z.unknown()).describe("Fields to update"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ articleId, input }) =>
      jsonResult(await updateKBArticle(config, articleId, input as Record<string, unknown>)),
    ),
  );

  server.registerTool(
    "glpi_v2_list_kb_categories",
    {
      title: "List KB categories",
      description: "List knowledge base categories. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => catalogueRead("kbcategory", () => listKBCategories(c, p))))),
  );

  server.registerTool(
    "glpi_v2_get_kb_category",
    {
      title: "Get KB category",
      description: "Retrieve a single knowledge base category by ID.",
      inputSchema: z.object({ categoryId: itemIdSchema("Category ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ categoryId }) => jsonResult(await getKBCategory(config, categoryId))),
  );

  // ===========================================================================
  // DROPDOWNS (6 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_itil_categories",
    {
      title: "List ITIL categories",
      description: "List ITIL categories (ticket classification). Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => catalogueRead("itilcategory", () => listITILCategories(c, p))))),
  );

  server.registerTool(
    "glpi_v2_get_itil_category",
    {
      title: "Get ITIL category",
      description: "Retrieve a single ITIL category by ID.",
      inputSchema: z.object({ categoryId: itemIdSchema("Category ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ categoryId }) => jsonResult(await catalogueRead("itilcategory", () => getITILCategory(config, categoryId)))),
  );

  server.registerTool(
    "glpi_v2_list_locations",
    {
      title: "List locations",
      description: "List locations dropdown. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => catalogueRead("location", () => listLocations(c, p))))),
  );

  server.registerTool(
    "glpi_v2_list_request_types",
    {
      title: "List request types",
      description: "List request types dropdown. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => catalogueRead("requesttype", () => listRequestTypes(c, p))))),
  );

  server.registerTool(
    "glpi_v2_list_solution_types",
    {
      title: "List solution types",
      description:
        "List solution types, to pass as type when adding a solution. Supports RSQL filter, pagination and sorting. " +
        "Needs API 2.2 or later.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => solutionCatalogue("types", () => listSolutionTypes(c, p))))),
  );

  server.registerTool(
    "glpi_v2_list_solution_templates",
    {
      title: "List solution templates",
      description:
        "List solution templates (predefined solution text and type), to pass as solution_template when adding a " +
        "solution. Supports RSQL filter, pagination and sorting. Needs API 2.2 or later.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => solutionCatalogue("templates", () => listSolutionTemplates(c, p))))),
  );

  // ===========================================================================
  // ASSETS (4 tools): /Assets/{itemtype} of GLPI, and the history and linked
  // ITIL items that only the NexTool MCP Connect module adds to API v2
  // ===========================================================================

  const assetTypeV2 = z
    .enum(ASSET_TYPES)
    .describe("Asset itemtype, e.g. Computer, Monitor, Printer, NetworkEquipment, Phone, Peripheral, Software");
  const startV2 = z.number().int().min(0).optional().describe("Offset of the first entry (default 0)");
  const limitV2 = z.number().int().min(1).max(100).optional().describe("Entries per page, 1 to 100 (default 25)");

  server.registerTool(
    "glpi_v2_list_assets",
    {
      title: "List assets",
      description:
        "Read-only. List assets of one type (Computer, Monitor, Printer, NetworkEquipment, Peripheral, Phone, " +
        "Software, Rack, Enclosure) visible to the connected user. Supports RSQL filter (e.g. name=like=*srv*), " +
        "pagination and sorting.",
      inputSchema: listParamsSchema.extend({ asset_type: assetTypeV2 }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ asset_type, ...p }) => jsonResult(await paged((c) => listAssetsV2(c, asset_type, p)))),
  );

  server.registerTool(
    "glpi_v2_get_asset",
    {
      title: "Get asset",
      description: "Read-only. One asset by type and ID: name, serial, inventory number, status, location, user, group, model, manufacturer and dates.",
      inputSchema: z.object({ asset_type: assetTypeV2, assetId: itemIdSchema() }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ asset_type, assetId }) => jsonResult(await getAssetV2(config, asset_type, assetId))),
  );

  server.registerTool(
    "glpi_v2_list_asset_history",
    {
      title: "List asset history",
      description:
        "Read-only. What changed on one asset and when: GLPI's History tab, newest first, with date, user, field, " +
        "action and the old and new values (cut to 500 characters), plus the total. GLPI's API v2 has no history " +
        "of its own: this needs the NexTool MCP Connect module on the GLPI, and the History right of the profile " +
        "(without it the answer says so). For the changes, problems and tickets linked to the asset use " +
        "glpi_v2_list_asset_itil.",
      inputSchema: z.object({ asset_type: assetTypeV2, assetId: itemIdSchema(), start: startV2, limit: limitV2 }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ asset_type, assetId, start, limit }) => jsonResult(await assetHistoryV2(config, asset_type, assetId, { start, limit }))),
  );

  server.registerTool(
    "glpi_v2_list_asset_itil",
    {
      title: "List ITIL items linked to an asset",
      description:
        "Read-only. Changes, problems and tickets linked to one asset, newest first: type, ID, title, status and " +
        "dates, only the items the connected user may see; a type the profile cannot read at all is listed in " +
        "not_allowed. Filter with kind. Needs the NexTool MCP Connect module on the GLPI (API v2 has no such " +
        "route of its own). For what changed on the asset itself use glpi_v2_list_asset_history.",
      inputSchema: z.object({
        asset_type: assetTypeV2,
        assetId: itemIdSchema(),
        kind: z.enum(ITIL_LINK_KINDS).optional().describe("Only this type: change, problem or ticket (default: all three)"),
        start: startV2,
        limit: limitV2,
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ asset_type, assetId, kind, start, limit }) =>
      jsonResult(await assetItilV2(config, asset_type, assetId, { kind, start, limit }))),
  );

  server.registerTool(
    "glpi_v2_search_assets",
    {
      title: "Search assets",
      description: ASSET_SEARCH_DESCRIPTION("glpi_v2_get_asset_details", "glpi_v2_list_ticket_items"),
      inputSchema: assetSearchInput(assetTypeV2),
      outputSchema: assetSearchOutput,
    },
    wrap(async (q) => {
      const r = await searchAssetsV2(config, q);
      return jsonResult({ data: r.rows, total: r.total, truncated: r.truncated, not_allowed: r.not_allowed });
    }),
  );

  server.registerTool(
    "glpi_v2_get_asset_details",
    {
      title: "Get asset details",
      description:
        "Read-only. One asset with what GLPI inventoried on it, by section: operating_system, components " +
        "(processors, memory, drives... by type), volumes (disks), remote_management (AnyDesk, TeamViewer...) by " +
        "default; ask for software, antivirus, virtual_machines, peripherals (monitors, printers... connected to it), " +
        "contracts or infocom (purchase, warranty) when the user wants them. A section the asset type does not have " +
        "is left out; one the profile cannot read is named in not_allowed. Software names need the NexTool MCP " +
        "Connect module on the GLPI; without it the versions alone come, with a note. For the record only use " +
        "glpi_v2_get_asset; for its history glpi_v2_list_asset_history; for its tickets glpi_v2_list_asset_itil.",
      inputSchema: z.object({
        asset_type: assetTypeV2,
        assetId: itemIdSchema(),
        sections: z
          .array(z.enum(V2_DETAIL_SECTIONS))
          .optional()
          .describe("Sections to include (default: operating_system, components, volumes, remote_management)"),
        max_items_per_section: z
          .number().int().min(1).max(100).optional()
          .describe("Rows kept per section (default 25); the rest is reported as a count in more"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ asset_type, assetId, sections, max_items_per_section }) =>
      jsonResult(await assetDetailsV2(config, asset_type, assetId, sections?.length ? sections : V2_DEFAULT_SECTIONS, max_items_per_section ?? 25))),
  );

  server.registerTool(
    "glpi_v2_list_ticket_items",
    {
      title: "List ticket items",
      description:
        "Read-only. The assets and other items linked to one ticket (GLPI's Items tab): link_id, itemtype, items_id, " +
        "name, serial and inventory number (otherserial). Items the connected user cannot see are only counted in " +
        "hidden. GLPI's API v2 has no such route: this needs the NexTool MCP Connect module on the GLPI. link_id " +
        "identifies the link for unlinking; link an item with glpi_v2_add_ticket_item.",
      inputSchema: z.object({ ticketId: itemIdSchema("Ticket ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ ticketId }) => jsonResult(await ticketItemsV2(config, ticketId))),
  );

  server.registerTool(
    "glpi_v2_add_ticket_item",
    {
      title: "Link item to ticket",
      description:
        "Link an asset (or another item GLPI allows on tickets) to a ticket, as in the ticket's Items tab. Find the " +
        "asset first with glpi_v2_search_assets. An item already on the ticket is answered with already_linked: " +
        "true. GLPI refuses it on a closed ticket or without the right to change the ticket's items. Needs the " +
        "NexTool MCP Connect module on the GLPI.",
      inputSchema: z.object({
        ticketId: itemIdSchema("Ticket ID"),
        itemtype: ticketItemtypeSchema,
        items_id: itemIdSchema("ID of the item to link"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ ticketId, itemtype, items_id }) => jsonResult(await addTicketItemV2(config, ticketId, itemtype, items_id))),
  );

  server.registerTool(
    "glpi_v2_remove_ticket_item",
    {
      title: "Unlink item from ticket",
      description:
        "Remove one item from a ticket by its link ID (link_id from glpi_v2_list_ticket_items). Only the link goes: " +
        "the asset itself is not touched. Needs the NexTool MCP Connect module on the GLPI.",
      inputSchema: z.object({ ticketId: itemIdSchema("Ticket ID"), linkId: itemIdSchema("Item link ID (link_id)") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ ticketId, linkId }) => jsonResult(await removeTicketItemV2(config, ticketId, linkId))),
  );

  // ===========================================================================
  // DOCUMENTS (4 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_documents",
    {
      title: "List documents",
      description: "List documents via /Management/Document. Supports RSQL filter, pagination and sorting.",
      inputSchema: listParamsSchema,
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async (p) => jsonResult(await paged((c) => listDocuments(c, p)))),
  );

  server.registerTool(
    "glpi_v2_get_document",
    {
      title: "Get document",
      description: "Retrieve document metadata by ID.",
      inputSchema: z.object({ documentId: itemIdSchema("Document ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ documentId }) => jsonResult(await getDocument(config, documentId))),
  );

  server.registerTool(
    "glpi_v2_create_document",
    {
      title: "Create document",
      description: "Create a new document record (metadata only — file upload requires multipart).",
      inputSchema: z.object({
        input: z.record(z.unknown()).describe('Document data (e.g. { "name": "Report Q1", "comment": "..." }; filename is set by GLPI from the uploaded file)'),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ input }) => jsonResult(await createDocument(config, input as Record<string, unknown>))),
  );

  server.registerTool(
    "glpi_v2_download_document",
    {
      title: "Download document",
      description:
        "Download a document by ID. Returns filename, mime and size, and the content: as text for text files " +
        "(encoding utf8), as base64 otherwise. A file too large for one answer comes without content (truncated: true).",
      inputSchema: z.object({ documentId: itemIdSchema("Document ID") }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ documentId }) => {
      const file = await downloadDocument(config, documentId);
      const mime = file.contentType.split(";")[0].trim().toLowerCase();
      let filename = file.filename;
      if (!filename) {
        const meta = (await getDocument(config, documentId).catch(() => undefined)) as Record<string, unknown> | undefined;
        filename = typeof meta?.filename === "string" ? meta.filename : typeof meta?.name === "string" ? meta.name : undefined;
      }
      const isText = mime.startsWith("text/") || /json|xml|csv|javascript|yaml/.test(mime);
      const head = { documentId: Number(documentId), filename: filename ?? null, mime, size: file.bytes.length };
      const content = isText ? new TextDecoder("utf-8").decode(file.bytes) : Buffer.from(file.bytes).toString("base64");
      const budget = MAX_RESPONSE_CHARS - 500;
      if (content.length <= budget) return jsonResult({ ...head, encoding: isText ? "utf8" : "base64", content });
      if (isText) {
        return jsonResult({ ...head, encoding: "utf8", content: content.slice(0, budget), truncated: true });
      }
      return jsonResult({
        ...head, truncated: true,
        note: `File too large to return in one answer (${file.bytes.length} bytes); open it in GLPI (Documents, ID ${documentId}).`,
      });
    }),
  );

  // ===========================================================================
  // RULES (4 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_list_rule_collections",
    {
      title: "List rule collections",
      description: "List the available rule collections (e.g. Ticket, Change, MailCollector, Asset): pass the name as listed, without the Rule prefix.",
      inputSchema: z.object({}),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async () => jsonResult(await listRuleCollections(config))),
  );

  server.registerTool(
    "glpi_v2_list_rules",
    {
      title: "List rules",
      description: "List rules within a specific collection.",
      inputSchema: z.object({
        collection: z.string().describe("Rule collection name as listed by glpi_v2_list_rule_collections, e.g. Ticket (not RuleTicket)"),
        filter: z.string().optional().describe("RSQL filter"),
        start: z.number().optional().describe("Offset"),
        limit: z.number().optional().describe("Max items"),
        sort: z.string().optional().describe("Sort"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ collection, filter, start, limit, sort }) =>
      jsonResult(await paged((c) => listRules(c, collection, { filter, start, limit, sort }))),
    ),
  );

  server.registerTool(
    "glpi_v2_get_rule",
    {
      title: "Get rule",
      description: "Retrieve a single rule by collection and ID.",
      inputSchema: z.object({
        collection: z.string().describe("Rule collection name"),
        ruleId: itemIdSchema("Rule ID"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ collection, ruleId }) => jsonResult(await getRule(config, collection, ruleId))),
  );

  server.registerTool(
    "glpi_v2_create_rule",
    {
      title: "Create rule",
      description: "Create a new rule within a collection.",
      inputSchema: z.object({
        collection: z.string().describe("Rule collection name"),
        input: z.record(z.unknown()).describe("Rule data"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ collection, input }) =>
      jsonResult(await createRule(config, collection, input as Record<string, unknown>)),
    ),
  );

  // ===========================================================================
  // SESSION & STATUS (4 tools)
  // ===========================================================================

  server.registerTool(
    "glpi_v2_get_session",
    {
      title: "Get session",
      description: "Get current session information (active profile, entity, etc.).",
      inputSchema: z.object({}),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async () => jsonResult(await getSession(config))),
  );

  // The profile the connection acts with (nextool-mcp-glpi#6), kept on the GLPI side by NexTool MCP Connect.
  server.registerTool(
    "glpi_v2_get_active_profile",
    {
      title: "Get active profile",
      description:
        "Which of the user's GLPI profiles this connection acts with: active_profile (what the next calls use), its " +
        "source (switch = temporary switch, connection = chosen by the user in GLPI, default = the default profile), " +
        "the user's profiles with `allowed` (the GLPI administrator may limit which ones an AI assistant can use) and " +
        "a temporary switch, if any. Counts and listings depend on the profile: say which one was used when it matters. " +
        "Needs the NexTool MCP Connect module and a connection created by it.",
      inputSchema: z.object({}),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async () => jsonResult(await getActiveProfileV2(config))),
  );

  server.registerTool(
    "glpi_v2_change_active_profile",
    {
      title: "Change active profile",
      description:
        "Switch to another of the user's GLPI profiles (and optionally one entity) for the next calls of this " +
        "connection, e.g. when the user asks to use an administrator profile or when a 403 means another profile is " +
        "needed. Only profiles that glpi_v2_get_active_profile marks allowed. The switch is temporary: it ends after 1 " +
        "hour without use; profile_id 0 goes back to the connection profile right away. Needs the NexTool MCP Connect " +
        "module and a connection created by it.",
      inputSchema: z.object({
        profile_id: z.number().int().min(0).describe("Profile ID from glpi_v2_get_active_profile; 0 = back to the connection profile"),
        entity_id: z.number().int().min(0).optional().describe("Optional: work in this entity only"),
        is_recursive: z.boolean().optional().describe("With entity_id: include its sub-entities (default true)"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ profile_id, entity_id, is_recursive }) =>
      jsonResult(await changeActiveProfileV2(config, { profileId: profile_id, entityId: entity_id, isRecursive: is_recursive })),
    ),
  );

  // ---------------------------------------------------------------------------
  // NexTool module routes (/Nextool/<module>/..., catalogue at /Nextool/Contract; see nextool-modules-v2.ts)
  // ---------------------------------------------------------------------------

  const nextoolPath = z
    .string()
    .min(9)
    .max(300)
    .describe("Route path as glpi_v2_list_nextool_routes lists it, with values in place of {placeholders}, e.g. /Nextool/workflow/Ticket/123/Flow");
  const nextoolQuery = z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]))
    .optional()
    .describe("Query parameters of the route (the parameters listed with in=query), by name");
  const nextoolBody = z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Body of the route: an object with the parameters listed with in=body, by name");

  server.registerTool(
    "glpi_v2_list_nextool_routes",
    {
      title: "List NexTool module routes",
      description:
        "Routes the NexTool modules installed on this GLPI add to the API (Smart Assign, Workflow, Service Order, " +
        "Contract Hours, Azure DevOps, MyDashboards, Ticket Rules, GLPI Sync...), limited to the ones the user can call " +
        "now. Without `module`: a summary per module (path, methods, effect read/write, right_kind use/admin). With " +
        "`module`: each route's description, parameters and personal-data fields; read it before calling a route. " +
        "Needs the NexTool plugin on GLPI 11 or later.",
      inputSchema: z.object({
        module: z.string().regex(/^[a-z0-9_]+$/).optional().describe("Module key from the summary, e.g. workflow, to get the full route details"),
        include_unavailable: z.boolean().optional().describe("Also list routes the user cannot call now (callable: false)"),
        include_response: z.boolean().optional().describe("With module: add the JSON schema of each response"),
      }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ module, include_unavailable, include_response }) =>
      jsonResult(shapeContract(
        await getNextoolContract(config, { module, includeUnavailable: include_unavailable, includeResponse: Boolean(module) && include_response }),
        Boolean(module),
      )),
    ),
  );

  server.registerTool(
    "glpi_v2_get_nextool_data",
    {
      title: "Get NexTool module data",
      description:
        "Read (GET) a NexTool module route listed by glpi_v2_list_nextool_routes with effect read, e.g. the flows " +
        "eligible for a ticket, the billing of a contract, the dashboards of the user, or a module metric " +
        "(/Nextool/Metric/Catalog). The module's own rights decide what comes back.",
      inputSchema: z.object({ path: nextoolPath, query: nextoolQuery }),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async ({ path, query }) => jsonResult(await getNextoolData(config, path, query))),
  );

  const writeTool = (
    name: string,
    kind: "use" | "admin",
    del: boolean,
    title: string,
    description: string,
  ) =>
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: del
          ? z.object({ path: nextoolPath, body: nextoolBody, query: nextoolQuery })
          : z.object({
              method: z.enum(["POST", "PUT", "PATCH"]).describe("HTTP method the route lists"),
              path: nextoolPath,
              body: nextoolBody,
              query: nextoolQuery,
            }),
        outputSchema: z.object({}).passthrough(),
      },
      wrap(async (args: { method?: "POST" | "PUT" | "PATCH"; path: string; body?: Record<string, unknown>; query?: Record<string, string | number | boolean | (string | number)[]> }) =>
        jsonResult(await callNextoolWrite(config, {
          method: del ? "DELETE" : (args.method ?? "POST"),
          path: args.path,
          kind,
          body: args.body,
          query: args.query,
        })),
      ),
    );

  const CONFIRM = "Confirm with the user before calling: it changes data in GLPI.";
  writeTool(
    "glpi_v2_run_nextool_action",
    "use",
    false,
    "Run NexTool module action",
    "Everyday action of a NexTool module (a route with effect write and right_kind use), e.g. start a workflow flow " +
      "on a ticket, sign a service order, escalate a ticket, create the Azure DevOps card of a ticket. Read the " +
      "route with glpi_v2_list_nextool_routes (module) first. Module configuration routes (right_kind admin) are " +
      "refused here. " + CONFIRM,
  );
  writeTool(
    "glpi_v2_delete_nextool_item",
    "use",
    true,
    "Delete NexTool module item",
    "DELETE on a NexTool module route with right_kind use, e.g. remove an item linked to a ticket or a dashboard of " +
      "the user. " + CONFIRM,
  );
  writeTool(
    "glpi_v2_run_nextool_admin_action",
    "admin",
    false,
    "Run NexTool module admin action",
    "Change the configuration of a NexTool module (a route with right_kind admin), e.g. Smart Assign categories, " +
      "Smart Notify announcements, Azure DevOps registers, Ticket Rules parameters. Needs the module's management " +
      "right in GLPI. " + CONFIRM,
  );
  writeTool(
    "glpi_v2_delete_nextool_admin_item",
    "admin",
    true,
    "Delete NexTool module admin item",
    "DELETE on a NexTool module configuration route (right_kind admin), e.g. a Smart Notify announcement. " + CONFIRM,
  );

  server.registerTool(
    "glpi_v2_health_check",
    {
      title: "Health check",
      description: "Check GLPI instance status and API availability.",
      inputSchema: z.object({}),
      outputSchema: z.object({}).passthrough(),
    },
    wrap(async () => {
      const result = await healthCheck(config);
      return jsonResult({ status: "ok", ...result });
    }),
  );

  if (opts.v1Compat) registerV1CompatTools(server, config, { wrap, labelItil, withStatusFilter, pagedRows, withoutTrash });
}

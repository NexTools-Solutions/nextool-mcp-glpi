import type { GlpiV2Config, ITILItemtype } from "./glpi-v2-client.js";
import { addTeamMember, GlpiV2ApiError, listTeamMembers } from "./glpi-v2-client.js";

/**
 * Input of ticket, change and problem writes on the API v2.
 *
 * Models write GLPI fields the way the v1 API and the GLPI database name them
 * (itilcategories_id, locations_id, _users_id_requester…). The v2 API names
 * them differently (category, location, the team endpoint) and drops any
 * property it does not know without an error: the item was created with an
 * empty category, location and requester, and nothing told the model so.
 * These helpers turn the v1 names into the v2 ones; people go through the team
 * endpoint after the write.
 */

/** v1 input keys -> v2 property names (dropdowns accept the id as a number). */
export const INPUT_V2: Record<string, string> = {
  entities_id: "entity",
  itilcategories_id: "category",
  locations_id: "location",
  requesttypes_id: "request_type",
  users_id_recipient: "user_recipient",
  // Dates and service levels under their v1 names (the v2 schema renames them; dropped without an error before).
  time_to_resolve: "resolution_date",
  solvedate: "date_solve",
  closedate: "date_close",
  externalid: "external_id",
  slas_id_ttr: "sla_ttr",
  slas_id_tto: "sla_tto",
  olas_id_ttr: "ola_ttr",
  olas_id_tto: "ola_tto",
};

/** Actor keys of the v1 input (`_users_id_assign`, `_groups_id_observer`…): the v2 sets people through the team endpoint. */
const ACTOR_KEY = /^_?(users|groups|suppliers)_id_(requester|assign|assigned|observer)$/;
const ACTOR_TYPE: Record<string, Actor["type"]> = { users: "User", groups: "Group", suppliers: "Supplier" };
const ROLE_NAME: Record<string, string> = {
  requester: "requester", assign: "assigned", assigned: "assigned", observer: "observer",
  "1": "requester", "2": "assigned", "3": "observer",
};
const MEMBER_TYPE: Record<string, Actor["type"]> = { user: "User", group: "Group", supplier: "Supplier" };

export interface Actor {
  type: "User" | "Group" | "Supplier";
  id: number;
  role: string;
  /** The input key the person came from, to report a refusal against it. */
  key: string;
}

function positiveId(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number(v.trim().replace(/^#/, "")) : Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Splits a v1- or v2-shaped input into the v2 body and the people to add through the team endpoint. */
export function itilInput(input: Record<string, unknown>): { data: Record<string, unknown>; actors: Actor[] } {
  const data: Record<string, unknown> = {};
  const actors: Actor[] = [];
  for (const [k, v] of Object.entries(input)) {
    const m = ACTOR_KEY.exec(k);
    if (!m) {
      data[INPUT_V2[k] ?? k] = v;
      continue;
    }
    for (const one of Array.isArray(v) ? v : [v]) {
      const id = positiveId(one);
      if (id !== undefined) actors.push({ type: ACTOR_TYPE[m[1]], id, role: ROLE_NAME[m[2]], key: k });
    }
  }
  return { data, actors };
}

/**
 * Team member body for POST /Assistance/{itemtype}/{id}/TeamMember:
 * `{ type: "User"|"Group"|"Supplier", id, role: "requester"|"assigned"|"observer" }`.
 * Also accepts the v1 shape the model often writes (`{ itemtype, items_id, type: 1|2|3 }`,
 * `{ users_id, type }`…): sent as it was, GLPI answered 500. Throws a sentence the
 * model can act on when the person or the role cannot be told.
 */
export function teamMemberInput(input: Record<string, unknown>): { type: Actor["type"]; id: number; role: string } {
  const typeText = typeof input.type === "string" ? input.type.trim().toLowerCase() : "";
  const itemtypeText = typeof input.itemtype === "string" ? input.itemtype.trim().toLowerCase() : "";

  let type: Actor["type"] | undefined = MEMBER_TYPE[typeText] ?? MEMBER_TYPE[itemtypeText];
  let id = positiveId(input.id ?? input.items_id);
  for (const [key, t] of [["users_id", "User"], ["groups_id", "Group"], ["suppliers_id", "Supplier"]] as const) {
    if (id === undefined && positiveId(input[key]) !== undefined) {
      id = positiveId(input[key]);
      type = type ?? t;
    }
  }

  // The role: `role` first; in the v1 shape `type` carries it as 1/2/3.
  let role: string | undefined;
  for (const v of [input.role, MEMBER_TYPE[typeText] ? undefined : input.type]) {
    if (v === undefined || v === null || v === "") continue;
    role = ROLE_NAME[String(v).trim().toLowerCase()];
    if (role) break;
  }

  if (!type || id === undefined || !role) {
    throw new Error(
      'Team member needs { "type": "User" | "Group" | "Supplier", "id": <numeric ID>, "role": "requester" | "assigned" | "observer" }, ' +
        'e.g. { "type": "User", "id": 5, "role": "requester" }.',
    );
  }
  return { type, id, role };
}

type Member = { type: Actor["type"]; id: number; role: string };

function memberList(members: unknown): Record<string, unknown>[] {
  if (Array.isArray(members)) return members as Record<string, unknown>[];
  if (members && typeof members === "object") {
    const inner = Object.values(members as Record<string, unknown>).find(Array.isArray);
    if (inner) return inner as Record<string, unknown>[];
  }
  return [];
}

/**
 * POST /TeamMember once. GLPI answers 400 "One or more parameters are invalid" both when the member is already on
 * the item with that role and when the ID does not exist (or is not visible). Since 3.8.2 the connected user becomes
 * the requester on create, and models then add the same person again: on a 400 the team is read, and a member that
 * is already there counts as done. Any other 400 gets a message that says what to check.
 */
export async function addTeamMemberOnce(
  config: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string, m: Member,
): Promise<{ already_member: boolean }> {
  try {
    await addTeamMember(config, itemtype, itemId, m);
    return { already_member: false };
  } catch (e) {
    if (!(e instanceof GlpiV2ApiError) || e.status !== 400) throw e;
    let members: unknown;
    try {
      members = await listTeamMembers(config, itemtype, itemId);
    } catch {
      throw e;
    }
    const there = memberList(members).some((x) =>
      String(x.type).toLowerCase() === m.type.toLowerCase() && Number(x.id) === m.id && String(x.role).toLowerCase() === m.role);
    if (there) return { already_member: true };
    throw new Error(
      `GLPI refused to add ${m.type} ${m.id} as ${m.role} to ${itemtype} ${itemId} (400, invalid parameter): ` +
        `check that this ${m.type.toLowerCase()} ID exists and is visible to the connected user ` +
        `(look it up in the users or groups list) before trying again.`,
    );
  }
}

/** Adds people to an ITIL item through the team endpoint; returns the ones GLPI refused. */
export async function setActors(
  config: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string, actors: Actor[],
): Promise<{ field: string; id: number; error: string }[]> {
  const failed: { field: string; id: number; error: string }[] = [];
  for (const a of actors) {
    try {
      await addTeamMemberOnce(config, itemtype, itemId, { type: a.type, id: a.id, role: a.role });
    } catch (e) {
      failed.push({ field: a.key, id: a.id, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    }
  }
  return failed;
}

// ---------------------------------------------------------------------------
// Timeline writes (task, solution, followup, validation): v1 names -> v2 schema
// ---------------------------------------------------------------------------

export type TimelineKind = "task" | "solution" | "followup" | "validation" | "validation_update";

/**
 * v1 name -> v2 property, per timeline item (GLPI 11.0 and 12.0 OpenAPI: TicketTask, Solution, Followup,
 * TicketValidation). The v2 API answers 201 and drops a name it does not know: a task written with actiontime,
 * users_id_tech and taskcategories_id was saved with no duration, technician or category.
 */
const TIMELINE_V1: Record<TimelineKind, Record<string, string>> = {
  task: {
    actiontime: "duration", users_id_tech: "user_tech", groups_id_tech: "group_tech",
    taskcategories_id: "category", begin: "planned_begin", end: "planned_end",
  },
  solution: { solutiontypes_id: "type" },
  followup: { requesttypes_id: "request_type" },
  validation: { comment_submission: "submission_comment" },
  validation_update: { comment_validation: "approval_comment" },
};

/** The parent is in the path; a parent written in the body is left out. */
const PARENT_KEYS = ["itemtype", "items_id", "tickets_id", "changes_id", "problems_id"];

/**
 * Timeline entries oldest first. GLPI's API v2 returns the timeline grouped by kind (followups, then tasks,
 * documents, solutions, validations), not in time order: a "latest entry" read the last group instead. Stable:
 * entries without a date keep their place at the end.
 */
export function chronological<T>(entries: T[], dateOf: (e: T) => unknown): T[] {
  const key = (e: T) => {
    const d = dateOf(e);
    return typeof d === "string" && d ? d.replace("T", " ") : "\uffff";
  };
  return entries.map((e, i) => ({ e, i, k: key(e) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i))
    .map((x) => x.e);
}

export function timelineInput(kind: TimelineKind, input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...input };
  for (const [v1, v2] of Object.entries(TIMELINE_V1[kind])) {
    if (!(v1 in out)) continue;
    if (!(v2 in out)) out[v2] = out[v1];
    delete out[v1];
  }
  if (kind !== "validation_update") {
    for (const k of PARENT_KEYS) delete out[k];
  }
  if (typeof out.is_private === "number" || typeof out.is_private === "string") {
    out.is_private = out.is_private === "true" || Number(out.is_private) === 1;
  }
  if (kind === "validation" && out.requested_approver_id === undefined) {
    // GLPI 10 (users_id_validate / groups_id_validate) and GLPI 11 v1 (itemtype_target + items_id_target) shapes.
    const user = positiveId(out.users_id_validate);
    const group = positiveId(out.groups_id_validate);
    const target = positiveId(out.items_id_target);
    const targetType = typeof out.itemtype_target === "string" ? out.itemtype_target.trim().toLowerCase() : "";
    if (user !== undefined) {
      out.requested_approver_type = "User";
      out.requested_approver_id = user;
    } else if (group !== undefined) {
      out.requested_approver_type = "Group";
      out.requested_approver_id = group;
    } else if (target !== undefined && (targetType === "user" || targetType === "group")) {
      out.requested_approver_type = targetType === "user" ? "User" : "Group";
      out.requested_approver_id = target;
    }
  }
  if (kind === "validation") {
    for (const k of ["users_id_validate", "groups_id_validate", "itemtype_target", "items_id_target"]) delete out[k];
    if (typeof out.requested_approver_type === "string") {
      const t = out.requested_approver_type.trim().toLowerCase();
      if (t === "user" || t === "group") out.requested_approver_type = t === "user" ? "User" : "Group";
    }
  }
  return out;
}

import type { GlpiV2Config, ITILItemtype } from "./glpi-v2-client.js";
import { addTeamMember } from "./glpi-v2-client.js";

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

/** Adds people to an ITIL item through the team endpoint; returns the ones GLPI refused. */
export async function setActors(
  config: GlpiV2Config, itemtype: ITILItemtype, itemId: number | string, actors: Actor[],
): Promise<{ field: string; id: number; error: string }[]> {
  const failed: { field: string; id: number; error: string }[] = [];
  for (const a of actors) {
    try {
      await addTeamMember(config, itemtype, itemId, { type: a.type, id: a.id, role: a.role });
    } catch (e) {
      failed.push({ field: a.key, id: a.id, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    }
  }
  return failed;
}

/**
 * People and links of tickets, changes and problems (API v1), for the three ITIL types alike.
 *
 * Only tickets had actor tools (Ticket_User, Group_Ticket): "assign the change to Ana" or "link this ticket to
 * problem 12" had no tool. GLPI keeps each pair in its own relation class, mapped here:
 * - actors: <Type>_User / Group_<Type> (or <Type>_Group) / <Type>_Supplier, with type 1 requester, 2 assigned,
 *   3 observer (GLPI 10, 11 and 12);
 * - links: Problem_Ticket, Change_Ticket, Change_Problem, Ticket_Ticket (with a relation: linked, duplicate,
 *   child, parent) and, from GLPI 11, Change_Change and Problem_Problem.
 */

import { glpiRequest, type GlpiConfig } from "./glpi-client.js";

export type ItilType = "Ticket" | "Change" | "Problem";
export type ActorKind = "user" | "group" | "supplier";

const FK: Record<ItilType, string> = { Ticket: "tickets_id", Change: "changes_id", Problem: "problems_id" };

const ACTOR_CLASS: Record<ItilType, Record<ActorKind, string>> = {
  Ticket: { user: "Ticket_User", group: "Group_Ticket", supplier: "Supplier_Ticket" },
  Change: { user: "Change_User", group: "Change_Group", supplier: "Change_Supplier" },
  Problem: { user: "Problem_User", group: "Group_Problem", supplier: "Problem_Supplier" },
};

const ACTOR_FK: Record<ActorKind, string> = { user: "users_id", group: "groups_id", supplier: "suppliers_id" };

export const ACTOR_ROLES = { requester: 1, assigned: 2, observer: 3 } as const;
export type ActorRole = keyof typeof ACTOR_ROLES;
const ROLE_NAME: Record<number, ActorRole> = { 1: "requester", 2: "assigned", 3: "observer" };

function idOf(v: number | string): number {
  return Number(String(v).trim().replace(/^#/, ""));
}

function q(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

/** Every user, group and supplier of an item, one row per link (link_id is what glpi_delete_itil_actor takes). */
export async function listItilActors(config: GlpiConfig, itemtype: ItilType, itemId: number | string) {
  const id = idOf(itemId);
  const out: Array<Record<string, unknown>> = [];
  for (const kind of ["user", "group", "supplier"] as ActorKind[]) {
    const cls = ACTOR_CLASS[itemtype][kind];
    const rows = await glpiRequest<Array<Record<string, unknown>>>(
      config, "GET", `/${cls}?${q({ range: "0-999", [`searchText[${FK[itemtype]}]`]: `^${id}$` })}`,
    );
    for (const r of Array.isArray(rows) ? rows : []) {
      if (Number(r[FK[itemtype]]) !== id) continue;
      out.push({
        link_id: r.id,
        actor: kind,
        id: r[ACTOR_FK[kind]],
        role: ROLE_NAME[Number(r.type)] ?? r.type,
        type: r.type,
      });
    }
  }
  return out;
}

export async function addItilActor(
  config: GlpiConfig,
  itemtype: ItilType,
  itemId: number | string,
  actor: ActorKind,
  actorId: number | string,
  role: ActorRole,
) {
  if (actor === "supplier" && role !== "assigned") {
    throw new Error("A supplier can only be assigned (role assigned), as in GLPI's form.");
  }
  const input = { [FK[itemtype]]: idOf(itemId), [ACTOR_FK[actor]]: idOf(actorId), type: ACTOR_ROLES[role] };
  return glpiRequest<unknown>(config, "POST", `/${ACTOR_CLASS[itemtype][actor]}`, { input });
}

export async function deleteItilActor(config: GlpiConfig, itemtype: ItilType, actor: ActorKind, linkId: number | string) {
  return glpiRequest<unknown>(config, "DELETE", `/${ACTOR_CLASS[itemtype][actor]}/${idOf(linkId)}`);
}

// ---------------------------------------------------------------------------
// Links between ITIL items
// ---------------------------------------------------------------------------

interface LinkClass {
  cls: string;
  a: ItilType;
  aField: string;
  b: ItilType;
  bField: string;
  /** Same-type links carry a relation (GLPI's `link` column). */
  relation?: boolean;
  /** Only from GLPI 11 (older ones answer that the itemtype does not exist). */
  since11?: boolean;
}

const LINK_CLASSES: LinkClass[] = [
  { cls: "Ticket_Ticket", a: "Ticket", aField: "tickets_id_1", b: "Ticket", bField: "tickets_id_2", relation: true },
  { cls: "Problem_Ticket", a: "Problem", aField: "problems_id", b: "Ticket", bField: "tickets_id" },
  { cls: "Change_Ticket", a: "Change", aField: "changes_id", b: "Ticket", bField: "tickets_id" },
  { cls: "Change_Problem", a: "Change", aField: "changes_id", b: "Problem", bField: "problems_id" },
  { cls: "Change_Change", a: "Change", aField: "changes_id_1", b: "Change", bField: "changes_id_2", relation: true, since11: true },
  { cls: "Problem_Problem", a: "Problem", aField: "problems_id_1", b: "Problem", bField: "problems_id_2", relation: true, since11: true },
];

export const LINK_CLASS_NAMES = LINK_CLASSES.map((l) => l.cls) as [string, ...string[]];

/** GLPI's relation codes on same-type links, as read from the first item towards the second. */
export const RELATIONS = { linked: 1, duplicates: 2, child_of: 3, parent_of: 4 } as const;
export type Relation = keyof typeof RELATIONS;
const RELATION_NAME: Record<number, Relation> = { 1: "linked", 2: "duplicates", 3: "child_of", 4: "parent_of" };
/** The same link read from the other side. */
const MIRROR: Record<Relation, Relation> = { linked: "linked", duplicates: "duplicates", child_of: "parent_of", parent_of: "child_of" };

function linkClassFor(x: ItilType, y: ItilType): { def: LinkClass; xIsA: boolean } {
  const def = LINK_CLASSES.find((l) => (l.a === x && l.b === y) || (l.a === y && l.b === x));
  if (!def) throw new Error(`GLPI has no link between ${x} and ${y}.`);
  return { def, xIsA: def.a === x };
}

/** Links of one item, from its point of view: the other item, its type and, for same-type links, the relation. */
export async function listItilLinks(config: GlpiConfig, itemtype: ItilType, itemId: number | string) {
  const id = idOf(itemId);
  const out: Array<Record<string, unknown>> = [];
  const unavailable: string[] = [];
  for (const def of LINK_CLASSES.filter((l) => l.a === itemtype || l.b === itemtype)) {
    const sides: Array<"a" | "b"> = def.a === def.b ? ["a", "b"] : [def.a === itemtype ? "a" : "b"];
    for (const side of sides) {
      const field = side === "a" ? def.aField : def.bField;
      let rows: Array<Record<string, unknown>>;
      try {
        rows = await glpiRequest<Array<Record<string, unknown>>>(
          config, "GET", `/${def.cls}?${q({ range: "0-999", [`searchText[${field}]`]: `^${id}$` })}`,
        );
      } catch (e) {
        if (def.since11 && e instanceof Error && /ERROR_RESOURCE_NOT_FOUND_NOR_COMMONDBTM/.test(e.message)) {
          unavailable.push(def.cls);
          break;
        }
        throw e;
      }
      for (const r of Array.isArray(rows) ? rows : []) {
        if (Number(r[field]) !== id) continue;
        const otherSide = side === "a" ? "b" : "a";
        const row: Record<string, unknown> = {
          link_itemtype: def.cls,
          link_id: r.id,
          itemtype: otherSide === "a" ? def.a : def.b,
          id: r[otherSide === "a" ? def.aField : def.bField],
        };
        if (def.relation) {
          const rel = RELATION_NAME[Number(r.link)];
          // GLPI stores "1 is <rel> of 2": read from item 2 the relation is mirrored.
          row.relation = rel ? (side === "a" ? rel : MIRROR[rel]) : r.link;
        }
        out.push(row);
      }
    }
  }
  return { links: out, ...(unavailable.length ? { not_on_this_glpi: unavailable } : {}) };
}

export async function linkItilItems(
  config: GlpiConfig,
  itemtype: ItilType,
  itemId: number | string,
  otherType: ItilType,
  otherId: number | string,
  relation: Relation | undefined,
) {
  const { def, xIsA } = linkClassFor(itemtype, otherType);
  const [aId, bId] = xIsA ? [idOf(itemId), idOf(otherId)] : [idOf(otherId), idOf(itemId)];
  const input: Record<string, unknown> = { [def.aField]: aId, [def.bField]: bId };
  if (def.relation) input.link = RELATIONS[relation ?? "linked"];
  else if (relation && relation !== "linked") {
    throw new Error(`relation applies only between two ${itemtype}s; a ${itemtype} and a ${otherType} are simply linked.`);
  }
  try {
    return await glpiRequest<unknown>(config, "POST", `/${def.cls}`, { input });
  } catch (e) {
    if (def.since11 && e instanceof Error && /ERROR_RESOURCE_NOT_FOUND_NOR_COMMONDBTM/.test(e.message)) {
      throw new Error(`Linking two ${itemtype}s needs GLPI 11 or later (${def.cls}).`);
    }
    throw e;
  }
}

export async function deleteItilLink(config: GlpiConfig, linkItemtype: string, linkId: number | string) {
  if (!LINK_CLASS_NAMES.includes(linkItemtype)) {
    throw new Error(`link_itemtype must be one of ${LINK_CLASS_NAMES.join(", ")} (as listed by glpi_list_itil_links).`);
  }
  return glpiRequest<unknown>(config, "DELETE", `/${linkItemtype}/${idOf(linkId)}`);
}

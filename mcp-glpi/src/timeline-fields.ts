/**
 * Followup and task input shared by the v1 tools, the v2 tools and the v1-compat tools.
 *
 * What GLPI's form offers on a followup or a task and API v1 takes as well (GLPI 10, 11 and 12):
 * - a template (`_itilfollowuptemplates_id`, `_tasktemplates_id`), rendered by GLPI for the item; fields also sent win;
 * - "pending" (`pending: 1` + `pendingreasons_id`), which puts the ticket, change or problem on Pending status;
 * - on a followup, the answer to a solution waiting for approval (`add_close` approves, `add_reopen` refuses);
 * - on a task, the request source is not a field, but the category, the technician group and the planning are.
 *
 * API v2 writes only the properties of its Followup and Task schemas: a template, `pending` or an approval sent there
 * is dropped without an error. The template is read here (API 2.2+) and its fields copied, as for solutions; pending
 * and the approval have no v2 equivalent, so they are refused with nothing saved instead of being lost.
 */

import { z } from "zod";
import { GlpiHttpError } from "@nextoolsolutions/mcp-glpi-core";
import { getSession, getTimelineTemplate, type GlpiV2Config } from "./glpi-v2-client.js";
import { itemIdSchema } from "./ids.js";
import { timelineInput } from "./itil-input.js";

const pendingSchema = z
  .boolean()
  .optional()
  .describe(
    "true puts the ticket, change or problem on Pending status with this entry, as the form's \"Pending\" switch " +
      "(GLPI 10.0 or later). Optional",
  );
const pendingReasonSchema = itemIdSchema(
  "Pending reason ID (find it with glpi_search on itemtype PendingReason). Implies pending. Optional",
).optional();

/** Followup fields of the v1-named tools (glpi_add_followup, glpi_add_change_followup, glpi_add_problem_followup). */
export const followupFieldsSchema = {
  content: z
    .string()
    .optional()
    .describe(
      "Followup text (HTML or plain text). Required unless itilfollowuptemplates_id is given or solution_response " +
        "is approve.",
    ),
  is_private: z.number().optional().describe("1 for private, 0 for public (default: 0)"),
  requesttypes_id: itemIdSchema(
    "Request source ID (request type: phone, e-mail...; resource glpi://request-types lists them). Optional",
  ).optional(),
  itilfollowuptemplates_id: itemIdSchema(
    "Followup template ID (glpi_list_itil_followup_templates). Fills the text, privacy and request source from the " +
      "template, variables filled by GLPI; fields also sent take precedence. Optional",
  ).optional(),
  pending: pendingSchema,
  pendingreasons_id: pendingReasonSchema,
  solution_response: z
    .enum(["approve", "refuse"])
    .optional()
    .describe(
      "Answer to a solution waiting for approval, as the requester does in GLPI: approve closes the item, refuse " +
        "reopens it (content is then required, as the reason). Optional",
    ),
};

export interface FollowupFieldsInput {
  content?: string;
  is_private?: number;
  requesttypes_id?: number | string;
  itilfollowuptemplates_id?: number | string;
  pending?: boolean;
  pendingreasons_id?: number | string;
  solution_response?: "approve" | "refuse";
}

/** Followup fields a v2-only connection can honour (no Pending, no solution answer on API v2). */
export const followupFieldsSchemaV2Only = (() => {
  const { pending: _p, pendingreasons_id: _r, solution_response: _s, ...rest } = followupFieldsSchema;
  return rest;
})();

/** Task fields of the v1-named tools (glpi_add_ticket_task, glpi_add_change_task, glpi_add_problem_task). */
export const taskFieldsSchema = {
  content: z.string().optional().describe("Task text. Required unless tasktemplates_id is given."),
  is_private: z.number().optional().describe("1=private, 0=public"),
  state: z.number().optional().describe("0=Info, 1=To do, 2=Done"),
  actiontime: z.number().optional().describe("Duration in seconds"),
  users_id_tech: z.number().int().positive().optional().describe("Assigned technician user ID"),
  groups_id_tech: itemIdSchema("Assigned technician group ID. Optional").optional(),
  taskcategories_id: itemIdSchema("Task category ID (find it with glpi_search on itemtype TaskCategory). Optional").optional(),
  begin: z
    .string()
    .optional()
    .describe(
      'Planned start, "YYYY-MM-DD HH:MM:SS" (GLPI server time). Needs end or actiontime; puts the task in the ' +
        "technician's planning. Optional",
    ),
  end: z.string().optional().describe('Planned end, "YYYY-MM-DD HH:MM:SS". Needs begin. Optional'),
  tasktemplates_id: itemIdSchema(
    "Task template ID (find it with glpi_search on itemtype TaskTemplate). Fills text, category, duration, state, " +
      "technician and group from the template; fields also sent take precedence. Optional",
  ).optional(),
  pending: pendingSchema,
  pendingreasons_id: pendingReasonSchema,
};

export interface TaskFieldsInput {
  content?: string;
  is_private?: number;
  state?: number;
  actiontime?: number;
  users_id_tech?: number;
  groups_id_tech?: number | string;
  taskcategories_id?: number | string;
  begin?: string;
  end?: string;
  tasktemplates_id?: number | string;
  pending?: boolean;
  pendingreasons_id?: number | string;
}

function hasText(v: unknown): boolean {
  return typeof v === "string" && v.trim() !== "";
}

function put(out: Record<string, unknown>, key: string, v: unknown): void {
  if (v !== undefined) out[key] = v;
}

function pendingV1(out: Record<string, unknown>, p: { pending?: boolean; pendingreasons_id?: number | string }): void {
  if (p.pending || p.pendingreasons_id !== undefined) {
    out.pending = 1;
    put(out, "pendingreasons_id", p.pendingreasons_id);
  }
}

/** v1 body of a followup. */
export function followupInputV1(p: FollowupFieldsInput): Record<string, unknown> {
  if (p.solution_response === "refuse" && !hasText(p.content)) {
    throw new Error("Refusing a solution needs the reason in content. Nothing was saved.");
  }
  if (!hasText(p.content) && p.itilfollowuptemplates_id === undefined && p.solution_response !== "approve") {
    throw new Error(
      "A followup needs its text: send content, or itilfollowuptemplates_id to use a followup template " +
        "(glpi_list_itil_followup_templates lists them).",
    );
  }
  const out: Record<string, unknown> = {};
  put(out, "content", p.content);
  put(out, "is_private", p.is_private);
  put(out, "requesttypes_id", p.requesttypes_id);
  put(out, "_itilfollowuptemplates_id", p.itilfollowuptemplates_id);
  pendingV1(out, p);
  if (p.solution_response === "approve") out.add_close = 1;
  if (p.solution_response === "refuse") out.add_reopen = 1;
  return out;
}

const PLAN_HELP =
  'Send both begin and end ("YYYY-MM-DD HH:MM:SS"), or begin with actiontime (seconds). Nothing was saved.';

/** v1 body of a task. The planning goes as GLPI's form sends it (plan[begin], plan[end]). */
export function taskInputV1(p: TaskFieldsInput): Record<string, unknown> {
  if (!hasText(p.content) && p.tasktemplates_id === undefined) {
    throw new Error(
      "A task needs its text: send content, or tasktemplates_id to use a task template " +
        "(glpi_search on itemtype TaskTemplate lists them).",
    );
  }
  const out: Record<string, unknown> = {};
  put(out, "content", p.content);
  put(out, "is_private", p.is_private);
  put(out, "state", p.state);
  put(out, "actiontime", p.actiontime);
  put(out, "users_id_tech", p.users_id_tech);
  put(out, "groups_id_tech", p.groups_id_tech);
  put(out, "taskcategories_id", p.taskcategories_id);
  put(out, "_tasktemplates_id", p.tasktemplates_id);
  if (p.begin !== undefined || p.end !== undefined) {
    if (!hasText(p.begin)) throw new Error(`end was sent without begin. ${PLAN_HELP}`);
    if (!hasText(p.end) && p.actiontime === undefined) throw new Error(`begin was sent without end. ${PLAN_HELP}`);
    out.plan = hasText(p.end) ? { begin: p.begin, end: p.end } : { begin: p.begin, _duration: p.actiontime };
  }
  pendingV1(out, p);
  return out;
}

// ---------------------------------------------------------------------------
// API v2
// ---------------------------------------------------------------------------

type V2Kind = "followup" | "task";

const V2 = {
  followup: {
    schema: "FollowupTemplate" as const,
    what: "followup",
    right: '"Followup templates"',
    keys: ["followup_template", "template", "itilfollowuptemplates_id", "_itilfollowuptemplates_id"],
    // template property -> Followup property
    copy: { is_private: "is_private", request_type: "request_type" } as Record<string, string>,
  },
  task: {
    schema: "TaskTemplate" as const,
    what: "task",
    right: '"Task templates"',
    keys: ["task_template", "template", "tasktemplates_id", "_tasktemplates_id"],
    copy: {
      is_private: "is_private", category: "category", duration: "duration", state: "state",
      user_tech: "user_tech", group_tech: "group_tech",
    } as Record<string, string>,
  },
};

/** Keys with no API v2 equivalent: sent to v2 they would be dropped without an error. */
const V2_UNSUPPORTED: Array<{ keys: string[]; kinds: V2Kind[]; why: string }> = [
  {
    keys: ["pending", "pendingreasons_id", "pending_reason"],
    kinds: ["followup", "task"],
    why:
      "GLPI's API v2 cannot put the item on Pending from a followup or task (it would drop the field). Add it " +
      "without pending, then set the status to Pending (4) with glpi_v2_update_ticket (or the change or problem tool).",
  },
  {
    keys: ["solution_response", "add_close", "add_reopen"],
    kinds: ["followup"],
    why:
      "GLPI's API v2 cannot approve or refuse a solution through a followup (it would drop the field). Use " +
      "glpi_add_followup with solution_response on API v1, or answer in GLPI.",
  },
];

const TEMPLATE_VARIABLES = /\{\{|\{%/;

/** "YYYY-MM-DD HH:MM:SS" + seconds, same wall clock (no time zone involved). */
function addSeconds(date: string, seconds: number): string {
  const d = new Date(date.trim().replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) throw new Error(`begin "${date}" is not a "YYYY-MM-DD HH:MM:SS" date. Nothing was saved.`);
  return new Date(d.getTime() + seconds * 1000).toISOString().slice(0, 19).replace("T", " ");
}

function positiveId(v: unknown): number | undefined {
  if (v !== null && typeof v === "object" && "id" in v) return positiveId((v as { id: unknown }).id);
  const n = typeof v === "string" ? Number(v.trim().replace(/^#/, "")) : Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * v2 body of a followup or task: v1 names converted, the template (if any) read and applied for what was not sent,
 * and fields v2 would silently drop refused.
 */
export async function timelineInputV2(
  cfg: GlpiV2Config,
  kind: V2Kind,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  input = { ...input };
  for (const u of V2_UNSUPPORTED) {
    if (!u.kinds.includes(kind)) continue;
    const sent = u.keys.filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== false && input[k] !== 0);
    if (sent.length) throw new Error(`${sent.join(", ")}: ${u.why} Nothing was saved.`);
    for (const k of u.keys) delete input[k];
  }
  const out = timelineInput(kind, input);
  // v1 planning shape (plan: {begin, end}) -> v2 names
  if (kind === "task" && out.plan && typeof out.plan === "object") {
    const plan = out.plan as Record<string, unknown>;
    if (out.planned_begin === undefined && plan.begin !== undefined) out.planned_begin = plan.begin;
    if (out.planned_end === undefined && plan.end !== undefined) out.planned_end = plan.end;
    if (out.planned_end === undefined && typeof plan.begin === "string" && typeof plan._duration === "number") {
      out.planned_end = addSeconds(plan.begin, plan._duration);
    }
    delete out.plan;
  }
  const spec = V2[kind];
  let raw: unknown;
  for (const k of spec.keys) {
    if (k in out) {
      if (raw === undefined && out[k] !== undefined && out[k] !== null && out[k] !== "") raw = out[k];
      delete out[k];
    }
  }

  if (raw !== undefined) {
    const templateId = positiveId(raw);
    if (templateId === undefined) throw new Error(`The ${spec.what} template must be given by its numeric ID.`);
    let tpl: Record<string, unknown>;
    try {
      tpl = await getTimelineTemplate(cfg, spec.schema, templateId);
    } catch (e) {
      if (e instanceof GlpiHttpError && e.status === 403) {
        throw new Error(
          `GLPI did not let this user read ${spec.what} template ${templateId} (403): reading templates through the ` +
            `API needs READ on ${spec.right} (Setup > Dropdowns), which the default Technician profile does not have, ` +
            `and GLPI's API v2 does not apply templates itself. Nothing was saved. Send the ${spec.what} fields ` +
            "instead, or have a GLPI administrator grant that right.",
        );
      }
      if (e instanceof GlpiHttpError && e.status === 404) {
        throw new Error(
          /\/Dropdowns\//.test(e.path) && !/\/\d+$/.test(e.path)
            ? `This GLPI's API v2 has no ${spec.what} template route (it arrived with API 2.2). Nothing was saved.`
            : `${spec.what[0].toUpperCase()}${spec.what.slice(1)} template ${templateId} was not found or is not ` +
              "visible to this user. Nothing was saved.",
        );
      }
      throw e;
    }
    if (!hasText(out.content)) {
      const text = typeof tpl.content === "string" ? tpl.content : "";
      if (TEMPLATE_VARIABLES.test(text)) {
        throw new Error(
          `${spec.what[0].toUpperCase()}${spec.what.slice(1)} template ${templateId} has variables ({{ ... }}) that ` +
            "only GLPI fills in, and GLPI's API v2 does not apply templates. Nothing was saved. Send the text in " +
            "content (the template's other fields are still applied), or use the template from GLPI.",
        );
      }
      out.content = text;
    }
    // A task template set to "use the current user" makes whoever adds the task its technician (as in the form).
    if (kind === "task" && tpl.use_current_user === true && out.user_tech === undefined) {
      const session = await getSession(cfg).catch(() => undefined);
      const me = positiveId((session as Record<string, unknown> | undefined)?.user_id);
      if (me !== undefined) out.user_tech = me;
    }
    for (const [from, to] of Object.entries(spec.copy)) {
      if (out[to] !== undefined) continue;
      const v = tpl[from];
      if (v === undefined || v === null) continue;
      if (typeof v === "object") {
        const idv = positiveId(v);
        if (idv !== undefined) out[to] = idv;
      } else if (!(typeof v === "number" && v === 0 && (to === "duration" || to === "user_tech" || to === "group_tech"))) {
        out[to] = v;
      }
    }
  }

  checkTimelineV2(kind, out);

  // API v2 does not derive the duration from the planning, as the form and API v1 do.
  if (kind === "task" && (out.duration === undefined || out.duration === 0)
    && typeof out.planned_begin === "string" && typeof out.planned_end === "string") {
    const secs = (Date.parse(out.planned_end.replace(" ", "T") + "Z") - Date.parse(out.planned_begin.replace(" ", "T") + "Z")) / 1000;
    if (Number.isFinite(secs) && secs > 0) out.duration = secs;
  }

  if (!hasText(out.content)) {
    throw new Error(
      kind === "followup"
        ? "A followup needs its text: send content, or followup_template (a followup template ID)."
        : "A task needs its text: send content, or task_template (a task template ID).",
    );
  }
  return out;
}

/** Description of the three v1 "add task" tools. */
export function TASK_TOOL_DESCRIPTION(item: "ticket" | "change" | "problem"): string {
  return (
    `Add a task to a ${item}. Besides the text: state, duration (actiontime), technician and technician group, ` +
    "category, planning (begin + end, or begin + actiontime), a task template (tasktemplates_id) and putting the " +
    `${item} on Pending (pending, pendingreasons_id).`
  );
}

/**
 * Approver of a v1 validation. GLPI 10 takes users_id_validate; GLPI 11 deprecated it for itemtype_target +
 * items_id_target and GLPI 12 refuses a validation without them. Both shapes are sent for a user: GLPI 10 has no
 * itemtype_target column and ignores it, GLPI 11 and 12 use the target. A group exists only on GLPI 11 or later.
 */
export function validationTargetV1(
  user: number | string | undefined,
  group: number | string | undefined,
): Record<string, unknown> {
  if ((user === undefined) === (group === undefined)) {
    throw new Error("Send the approver as users_id_validate (a user) or groups_id_validate (a group), one of them.");
  }
  return user !== undefined
    ? { users_id_validate: user, itemtype_target: "User", items_id_target: user }
    : { itemtype_target: "Group", items_id_target: group };
}

/** Task fields a v2-only connection can honour (no Pending on API v2). */
export const taskFieldsSchemaV2Only = (() => {
  const { pending: _p, pendingreasons_id: _r, ...rest } = taskFieldsSchema;
  return rest;
})();

/** GLPI's validation status codes (CommonITILValidation: WAITING 2, ACCEPTED 3, REFUSED 4; GLPI 10, 11 and 12). */
const VALIDATION_STATUS: Record<string, number> = {
  waiting: 2, approve: 3, approved: 3, accept: 3, accepted: 3, refuse: 4, refused: 4, reject: 4, rejected: 4,
};

/**
 * Body of a v1 validation answer. GLPI stores the status as an integer: the words the tool used to suggest
 * ("accepted") reached GLPI as text and were not recognised. Refusing without a reason is refused by GLPI too.
 */
export function validationAnswerV1(p: Record<string, unknown> & { answer?: string; comment_validation?: string }): Record<string, unknown> {
  const { answer, ...rest } = p;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) out[k] = v;
  if (answer !== undefined) out.status = VALIDATION_STATUS[answer];
  if (typeof out.status === "string") {
    const code = VALIDATION_STATUS[out.status.trim().toLowerCase()] ?? (/^\d+$/.test(out.status.trim()) ? Number(out.status) : undefined);
    if (code === undefined) throw new Error('status must be 3 (approved), 4 (refused) or 2 (waiting); or use answer: "approve" | "refuse".');
    out.status = code;
  }
  if (out.status === 4 && !(typeof out.comment_validation === "string" && out.comment_validation.trim())) {
    throw new Error("Refusing an approval needs the reason in comment_validation. Nothing was saved.");
  }
  if (!Object.keys(out).length) throw new Error('Nothing to update: send answer ("approve" or "refuse").');
  return out;
}

// ---------------------------------------------------------------------------
// API v2 input checks. GLPI's API v2 writes what it gets: a date it cannot parse (DateTime) or text in a numeric
// column fails inside GLPI as an uncaught exception, answered as a bare HTTP 500 with nothing saved and no reason
// (seen in production on glpi_v2_add_task). The values are checked here and the reason given instead.
// ---------------------------------------------------------------------------

const V2_ID_FIELDS: Record<"followup" | "task" | "solution", string[]> = {
  followup: ["request_type"],
  task: ["user_tech", "group_tech", "category"],
  solution: ["type"],
};

/** The author of a timeline entry: GLPI accepts any user there without checking rights (see V1ToolOptions). */
const AUTHOR_KEYS = ["user", "users_id"];

const DATE_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/;

/** "YYYY-MM-DD HH:MM[:SS]" or the same with T -> "YYYY-MM-DD HH:MM:SS"; anything else refused. */
export function v2DateTime(field: string, v: unknown): string {
  const m = typeof v === "string" ? DATE_RE.exec(v.trim()) : null;
  if (!m || Number.isNaN(Date.parse(`${m[1]}T${m[2]}${m[3] ?? ":00"}Z`))) {
    throw new Error(
      `${field} must be a date and time "YYYY-MM-DD HH:MM:SS" in the GLPI server's time (got ${JSON.stringify(v)}). ` +
        "Nothing was saved.",
    );
  }
  return `${m[1]} ${m[2]}${m[3] ?? ":00"}`;
}

function v2Id(field: string, v: unknown): number {
  const raw = Array.isArray(v) && v.length === 1 ? v[0] : v;
  const n = positiveId(raw);
  if (n === undefined) {
    throw new Error(
      `${field} must be a numeric GLPI ID (got ${JSON.stringify(v)}); find it with a list or search tool. Nothing was saved.`,
    );
  }
  return n;
}

export function checkTimelineV2(kind: "followup" | "task" | "solution", out: Record<string, unknown>): void {
  const author = AUTHOR_KEYS.filter((k) => out[k] !== undefined && out[k] !== null);
  if (author.length) {
    throw new Error(
      `${author.join(", ")}: the author is always the connected user. GLPI would accept any other user there ` +
        "without checking rights, so this server does not send it. Nothing was saved.",
    );
  }
  for (const f of V2_ID_FIELDS[kind]) {
    if (out[f] === undefined || out[f] === null || out[f] === 0 || out[f] === "") {
      if (out[f] === null || out[f] === "") delete out[f];
      continue;
    }
    out[f] = v2Id(f, out[f]);
  }
  if (kind !== "task") return;
  if (out.state !== undefined) {
    const st = Number(out.state);
    if (![0, 1, 2].includes(st) || (typeof out.state === "string" && !/^\d$/.test(out.state.trim()))) {
      throw new Error(`state must be 0 (information), 1 (to do) or 2 (done) (got ${JSON.stringify(out.state)}). Nothing was saved.`);
    }
    out.state = st;
  }
  if (out.duration !== undefined) {
    const d = Number(out.duration);
    if (!Number.isInteger(d) || d < 0) {
      throw new Error(`duration must be a whole number of seconds (got ${JSON.stringify(out.duration)}). Nothing was saved.`);
    }
    out.duration = d;
  }
  const hasBegin = out.planned_begin !== undefined && out.planned_begin !== null && out.planned_begin !== "";
  const hasEnd = out.planned_end !== undefined && out.planned_end !== null && out.planned_end !== "";
  if (hasBegin || hasEnd) {
    // API v2 stores the planning as sent, skipping GLPI's own date check: an end before the start was saved.
    if (!hasBegin || !hasEnd) {
      if (hasBegin && typeof out.duration === "number" && out.duration > 0) {
        out.planned_begin = v2DateTime("planned_begin", out.planned_begin);
        out.planned_end = addSeconds(out.planned_begin as string, out.duration);
        return;
      }
      throw new Error("A planned task needs planned_begin and planned_end (or planned_begin and duration). Nothing was saved.");
    }
    out.planned_begin = v2DateTime("planned_begin", out.planned_begin);
    out.planned_end = v2DateTime("planned_end", out.planned_end);
    if ((out.planned_end as string) <= (out.planned_begin as string)) {
      throw new Error("planned_end must be after planned_begin. Nothing was saved.");
    }
  }
}

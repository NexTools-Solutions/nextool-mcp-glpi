/**
 * Solution input shared by the v1 tools, the v2 tool and the v1-compat tools.
 *
 * A solution in GLPI has a text, a solution type and, in the form, an optional solution template that fills both.
 * API v1 (GLPI 10, 11 and 12) takes the template as `_solutiontemplates_id` and GLPI renders it for the item. API v2
 * only writes the properties of its Solution schema (content, type...): a template sent there is dropped without
 * an error, so on v2 the template is read here and its text and type are copied into the solution. Its text is
 * used only when it has no template variables (`{{ ... }}`, `{% ... %}`): those are rendered by GLPI alone, and
 * a solution with the raw tags in it would reach the requester.
 *
 * Reading the catalogues needs rights the default Technician profile lacks (GLPI 10, 11 and 12): solution types
 * need READ on "Dropdowns" and templates READ on "Solution templates" (Setup > Dropdowns). Writing a solution
 * with a type ID does not, and neither does the v1 template, which GLPI applies itself. A 403 on those reads is
 * turned into a message saying so, instead of GLPI's bare "You don't have permission".
 */

import { z } from "zod";
import { GlpiHttpError } from "@nextoolsolutions/mcp-glpi-core";
import { getSolutionTemplate, type GlpiV2Config } from "./glpi-v2-client.js";
import { itemIdSchema } from "./ids.js";
import { timelineInput } from "./itil-input.js";
import { checkTimelineV2 } from "./timeline-fields.js";

/** The solution fields of the v1-named tools (glpi_add_solution, glpi_add_change_solution, glpi_add_problem_solution). */
export const solutionFieldsSchema = {
  content: z
    .string()
    .optional()
    .describe("Solution text (HTML or plain text). Required unless solutiontemplates_id is given."),
  solutiontypes_id: itemIdSchema("Solution type ID (see glpi_list_solution_types). Optional").optional(),
  solutiontemplates_id: itemIdSchema(
    "Solution template ID (see glpi_list_solution_templates). Fills the text and the type from the template; " +
      "content or solutiontypes_id also sent take precedence. Optional",
  ).optional(),
};

export interface SolutionFieldsInput {
  content?: string;
  solutiontypes_id?: number | string;
  solutiontemplates_id?: number | string;
}

const NEEDS_TEXT =
  "A solution needs its text: send content, or solutiontemplates_id to use a solution template " +
  "(glpi_list_solution_templates lists them).";

function hasText(v: unknown): boolean {
  return typeof v === "string" && v.trim() !== "";
}

/** v1 body: the template goes as `_solutiontemplates_id`, rendered by GLPI. */
export function solutionInputV1(p: SolutionFieldsInput): {
  content?: string; solutiontypes_id?: number | string; _solutiontemplates_id?: number | string;
} {
  if (!hasText(p.content) && p.solutiontemplates_id === undefined) throw new Error(NEEDS_TEXT);
  return {
    ...(p.content !== undefined ? { content: p.content } : {}),
    ...(p.solutiontypes_id !== undefined ? { solutiontypes_id: p.solutiontypes_id } : {}),
    ...(p.solutiontemplates_id !== undefined ? { _solutiontemplates_id: p.solutiontemplates_id } : {}),
  };
}

/** Keys a template can arrive under on v2: the v2-style name, the v1 names and the form's field. */
const TEMPLATE_KEYS = ["solution_template", "template", "solutiontemplates_id", "_solutiontemplates_id", "_templates_id"];

function positiveId(v: unknown): number | undefined {
  if (v !== null && typeof v === "object" && "id" in v) return positiveId((v as { id: unknown }).id);
  const n = typeof v === "string" ? Number(v.trim().replace(/^#/, "")) : Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

const TEMPLATE_VARIABLES = /\{\{|\{%/;

/**
 * v2 body: v1 names converted (solutiontypes_id -> type) and the template, if any, applied here.
 * Text or type sent explicitly win over the template's.
 */
export async function solutionInputV2(
  cfg: GlpiV2Config,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = timelineInput("solution", input);
  let raw: unknown;
  for (const k of TEMPLATE_KEYS) {
    if (k in out) {
      if (raw === undefined && out[k] !== undefined && out[k] !== null && out[k] !== "") raw = out[k];
      delete out[k];
    }
  }

  if (raw !== undefined) {
    const templateId = positiveId(raw);
    if (templateId === undefined) {
      throw new Error("solutiontemplates_id must be the numeric ID of a solution template (glpi_list_solution_templates).");
    }
    let tpl: Record<string, unknown>;
    try {
      tpl = await getSolutionTemplate(cfg, templateId);
    } catch (e) {
      if (e instanceof GlpiHttpError && e.status === 403) {
        throw new Error(
          `GLPI did not let this user read solution template ${templateId} (403): reading templates through the API ` +
            'needs READ on "Solution templates" (Setup > Dropdowns), which the default Technician profile does not ' +
            "have, and GLPI's API v2 does not apply templates itself. Nothing was saved. Send the solution text in " +
            "content and the solution type ID in type (solutiontypes_id on glpi_add_solution) instead, or have a GLPI " +
            "administrator grant that right.",
        );
      }
      if (e instanceof GlpiHttpError && e.status === 404) {
        throw new Error(`Solution template ${templateId} was not found or is not visible to this user. Nothing was saved.`);
      }
      throw e;
    }
    if (!hasText(out.content)) {
      const text = typeof tpl.content === "string" ? tpl.content : "";
      if (TEMPLATE_VARIABLES.test(text)) {
        throw new Error(
          `Solution template ${templateId} has variables ({{ ... }}) that only GLPI fills in, and GLPI's API v2 ` +
            "does not apply templates. Nothing was saved. Send the solution text in content (the template's type " +
            "is still applied), or use the template from GLPI.",
        );
      }
      out.content = text;
    }
    if (out.type === undefined) {
      const typeId = positiveId(tpl.type);
      if (typeId !== undefined) out.type = typeId;
    }
  }

  checkTimelineV2("solution", out);
  if (!hasText(out.content)) throw new Error(NEEDS_TEXT);
  return out;
}

const CATALOGUE_RIGHT = {
  types: { what: "solution types", right: '"Dropdowns"', alt: "Adding a solution with a type ID still works" },
  templates: {
    what: "solution templates", right: '"Solution templates"',
    alt: "On API v1, solutiontemplates_id still works (GLPI applies the template itself)",
  },
} as const;

/** A list of solution types or templates, with GLPI's 403 (missing right) and 404 (API before 2.2) explained. */
export async function solutionCatalogue<T>(kind: keyof typeof CATALOGUE_RIGHT, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    const c = CATALOGUE_RIGHT[kind];
    if (e instanceof GlpiHttpError && e.status === 403) {
      throw new Error(
        `GLPI did not let this user list ${c.what} (403): its API needs READ on ${c.right} (Setup > Dropdowns), ` +
          `which the default Technician profile does not have. ${c.alt}: ask the user which one to use, or have a ` +
          "GLPI administrator grant that right.",
      );
    }
    if (e instanceof GlpiHttpError && e.status === 404 && /\/Dropdowns\//.test(e.path)) {
      throw new Error(`This GLPI's API v2 has no ${c.what} route (it arrived with API 2.2).`);
    }
    throw e;
  }
}

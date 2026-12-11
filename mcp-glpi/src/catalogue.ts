/**
 * Reads of GLPI dropdowns (ITIL categories, locations, request types, knowledge base categories) with GLPI's
 * refusals explained. The default Technician, Hotliner and Self-Service profiles have no READ on these dropdowns:
 * GLPI's API (v1 and v2) answers a bare 403 "You don't have permission", seen in production on
 * glpi_list_itil_categories. GLPI 12 also removed knowledge base categories (404 on API v2, see
 * KB_CATEGORIES_GONE for API v1).
 */

import { GlpiHttpError } from "@nextoolsolutions/mcp-glpi-core";

const KINDS = {
  itilcategory: {
    what: "ITIL categories",
    right: '"ITIL categories"',
    alt:
      "A category ID can still be set on a ticket (itilcategories_id; category on API v2) and ticket listings " +
      "show each ticket's category_name",
  },
  location: {
    what: "locations",
    right: '"Locations"',
    alt: "A location ID can still be set on a ticket or asset, and listings show location names",
  },
  requesttype: {
    what: "request types (request sources)",
    right: '"Dropdowns"',
    alt: "A request type ID can still be set on a ticket or followup (requesttypes_id; request_type on API v2)",
  },
  kbcategory: {
    what: "knowledge base categories",
    right: '"Knowledge base categories"',
    alt: "Knowledge base articles can still be listed and searched",
  },
} as const;

export type CatalogueKind = keyof typeof KINDS;

export async function catalogueRead<T>(kind: CatalogueKind, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    const c = KINDS[kind];
    if (e instanceof GlpiHttpError && e.status === 403) {
      throw new Error(
        `GLPI did not let this user read ${c.what} (403): its API needs READ on ${c.right} (Setup > Dropdowns, in the ` +
          `user's profile), which the default Technician, Hotliner and Self-Service profiles do not have. ${c.alt}: ` +
          "ask the user which one to use, or have a GLPI administrator grant that right.",
      );
    }
    if (kind === "kbcategory" && e instanceof GlpiHttpError && e.status === 404 && /\/Knowledgebase\/Category\/?$/.test(e.path.split("?")[0])) {
      throw new Error(
        "This GLPI has no knowledge base categories: GLPI 12 replaced them with parent articles. List articles with " +
          "glpi_v2_list_kb_articles instead.",
      );
    }
    throw e;
  }
}

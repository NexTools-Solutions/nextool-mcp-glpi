/** Schemas and texts shared by the asset search and ticket item tools of API v1, API v2 and v1Compat. */

import { z } from "zod";
import { ASSET_SEARCH_MAX } from "./assets-client.js";
import { itemIdSchema } from "./ids.js";

export const ASSET_SEARCH_DESCRIPTION = (detailsTool: string, ticketItemsTool: string) =>
  "Read-only. Find assets across the asset types at once (with no criterion, the first assets of each type): by a text that matches the name, serial, inventory " +
  "number or alternate user name (e.g. a tag read from a label, 'DESK-0342'), by serial, by inventory number, " +
  "and/or by user_id for the assets in someone's use ('my computer', 'what does John have'). Each row has " +
  "asset_type, id, name, serial, inventory_number, user, location and status. total counts every match; " +
  "not_allowed lists the types the profile cannot read, so nothing was searched there. Narrow with asset_types. " +
  `Open one with ${detailsTool}; see the assets of a ticket with ${ticketItemsTool}.`;

export function assetSearchInput<T extends z.ZodTypeAny>(assetType: T) {
  return z.object({
    text: z.string().max(200).optional().describe("Text found in the name, serial, inventory number or alternate user name"),
    serial: z.string().max(200).optional().describe("Serial number, or part of it"),
    inventory_number: z.string().max(200).optional().describe("Inventory number (otherserial), or part of it"),
    user_id: itemIdSchema("User ID: assets whose user is this person").optional(),
    asset_types: z.array(assetType).optional().describe("Only these asset types (default: all)"),
    limit: z.number().int().min(1).max(ASSET_SEARCH_MAX).optional().describe(`Rows returned in all, 1 to ${ASSET_SEARCH_MAX} (default 20)`),
  });
}

export const assetSearchOutput = z.object({
  data: z.unknown(),
  total: z.number().optional(),
  truncated: z.boolean().optional(),
  not_allowed: z.array(z.string()).optional(),
});

export const ticketItemtypeSchema = z
  .string()
  .min(1)
  .max(100)
  .describe("Itemtype of the item: Computer, Monitor, Printer, NetworkEquipment, Peripheral, Phone, Software...");

/**
 * The GLPI profile an API v2 connection acts with (nextool-mcp-glpi#6).
 *
 * GLPI's API v2 opens each request in the user's default profile. On a connection created by the NexTool MCP
 * Connect module, the module keeps the choice on the GLPI side (the profile chosen for the connection, a temporary
 * switch, and an administrator allow-list of profiles the assistant may use) and applies it to every request. The
 * hosted service is stateless, so the choice cannot live in this server's memory: these calls only read and change
 * it through the module routes under /Nextool/mcpconnect/Session/Profile (API 2.3).
 */

import { GlpiV2ApiError, glpiV2Request, type GlpiV2Config } from "./glpi-v2-client.js";

type Row = Record<string, unknown>;

const PATH = "/Nextool/mcpconnect/Session/Profile";

export const PROFILE_MODULE_MISSING =
  "Choosing the profile needs the NexTool MCP Connect module (free) on this GLPI, in the version that adds it, and a " +
  "connection created by it. On other connections the assistant acts with the user's default GLPI profile.";

async function call(cfg: GlpiV2Config, method: "GET" | "POST", body?: Row): Promise<Row> {
  try {
    return (await glpiV2Request<Row>(cfg, method, PATH, body, { v23: true })) ?? {};
  } catch (e) {
    // GLPI's router answers a route it does not know with 404; the module answers 404 when the connection is not one
    // of its own (no link for the user).
    if (e instanceof GlpiV2ApiError && e.status === 404) throw new GlpiV2ApiError(PROFILE_MODULE_MISSING, 404, method, PATH);
    throw e;
  }
}

/** Active profile of the connection, the connection profile, a temporary switch and the user's profiles (`allowed`). */
export function getActiveProfileV2(cfg: GlpiV2Config): Promise<Row> {
  return call(cfg, "GET");
}

/**
 * Switches profile and/or entity for the next calls. `profileId` 0 with no entity ends a switch (back to the
 * connection profile); 0 with an entity keeps the connection profile in that entity.
 */
export function changeActiveProfileV2(
  cfg: GlpiV2Config,
  p: { profileId: number; entityId?: number; isRecursive?: boolean },
): Promise<Row> {
  const body: Row = { profile_id: p.profileId };
  if (p.entityId !== undefined) {
    body.entity_id = p.entityId;
    if (p.isRecursive !== undefined) body.is_recursive = p.isRecursive;
  }
  return call(cfg, "POST", body);
}

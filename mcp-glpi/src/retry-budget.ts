/**
 * Total time a GLPI call may take, retries included.
 *
 * Each attempt has its own timeout (GLPI_TIMEOUT, 30 s by default) and a failure is retried up to GLPI_MAX_RETRIES
 * times: on a slow GLPI one tool call could take about two minutes (seen on the hosted service: 15 calls between 20 s
 * and 90 s in one morning), long after the assistant gave up. A retry is started only when a full attempt still fits
 * in GLPI_TOTAL_TIMEOUT (60 s by default): fast failures (a reset connection, a 503) are still retried, an attempt
 * that ran into its own timeout is not.
 */

import { TIMEOUT_MS } from "@nextoolsolutions/mcp-glpi-core";

export const TOTAL_TIMEOUT_MS = Math.max(
  TIMEOUT_MS,
  parseInt(process.env.GLPI_TOTAL_TIMEOUT ?? "60000", 10) || 60_000,
);

/** Clock of one GLPI call: `canRetry(delay)` says whether waiting `delay` ms and one more attempt still fit. */
export function retryBudget(now: () => number = Date.now): { canRetry(delay: number): boolean } {
  const started = now();
  return {
    canRetry: (delay: number) => now() - started + delay + TIMEOUT_MS <= TOTAL_TIMEOUT_MS,
  };
}

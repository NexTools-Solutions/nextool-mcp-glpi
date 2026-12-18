# Changelog

Releases are tagged `v<mcp-glpi version>`. Details per package:
[mcp-glpi/CHANGELOG.md](mcp-glpi/CHANGELOG.md) and [mcp-glpi-core/CHANGELOG.md](mcp-glpi-core/CHANGELOG.md).

## [Unreleased]

## [3.15.0] - 2026-12-18

### Added
- NexTool module routes on API v2 (GLPI 11 and 12 with the NexTool plugin 6.74.0 or later): six tools work from the
  catalogue the NexTool base serves at `/Nextool/Contract` instead of one tool per route:
  `glpi_v2_list_nextool_routes`, `glpi_v2_get_nextool_data`, `glpi_v2_run_nextool_action`,
  `glpi_v2_delete_nextool_item` (everyday work) and `glpi_v2_run_nextool_admin_action` /
  `glpi_v2_delete_nextool_admin_item` (module configuration, `admin` preset only). The NexTool base itself is listed
  as module `nextool` (state of the modules; enable and disable them). New `nextool` preset; `core` gains the
  catalogue, the reads and the everyday action. See mcp-glpi/CHANGELOG.md.

## [3.14.0] - 2026-12-14

### Fixed
- Ticket counts on API v2 connections came out short (#5): the trash is filtered on the request and every ITIL
  listing carries `total`, `has_more` and, on a partial page, a `count_note`; the v2 listings no longer count the
  trash (`include_deleted` brings it back).

### Added
- Choose the GLPI profile the assistant acts with on API v2 connections (#6): `glpi_v2_get_active_profile`,
  `glpi_v2_change_active_profile` and, on `v1Compat`, `glpi_change_active_profile` / `glpi_change_active_entities`,
  on the NexTool MCP Connect module routes. See mcp-glpi/CHANGELOG.md.

## [3.13.0] - 2026-12-12

### Added
- People and links of tickets, changes and problems (`glpi_list/add/delete_itil_actor`, `glpi_list/add/delete_itil_link`);
  my groups' ticket queue; status filter on changes and problems; text search and order on knowledge base,
  documents, locations, groups and users; `glpi_change_active_profile`; file upload (`glpi_add_document`) and the
  documents of an item; more asset types. API v2: totals on listings, entity contact fields, due date and SLA under
  their v1 names. See mcp-glpi/CHANGELOG.md.

## [3.12.0] - 2026-12-11

### Fixed
- A review of every tool against GLPI 10, 11 and 12: empty page instead of 400 past the end of a listing; search
  criteria checked; knowledge base categories on GLPI 12; ticket rules on GLPI 10; approvals answered with GLPI's
  status codes; ticket status 10 (Approval); dropdown names and 403s explained for technician profiles; change
  approvals in the timeline. API v2: removing a team member, rule collection names, user login and article text,
  values that made GLPI answer 500 refused with the reason, timeline oldest first. See mcp-glpi/CHANGELOG.md.

## [3.11.0] - 2026-12-11

### Added
- Solution type and solution template on every "add solution" tool, on API v1 and v2 (on v2 the template is read and
  its text and type are used, since API v2 has no template field). New `glpi_list_solution_types`,
  `glpi_list_solution_templates` and their `glpi_v2_*` pair to find the IDs; a profile without READ on those
  catalogues gets a 403 that says which right is missing and what still works.
- Followups: request source, followup template, Pending with its reason and approving or refusing a solution.
  Tasks: technician group, category, planning, task template and Pending; tasks on changes and problems
  (`glpi_add_change_task`, `glpi_add_problem_task`). Validations: a group as approver (GLPI 11+). On API v2 the
  followup and task templates are applied by the server, and Pending or a solution answer (no v2 field) are refused
  instead of dropped.

### Fixed
- `glpi_create_ticket_validation` failed on GLPI 12, which needs `itemtype_target` + `items_id_target`.

## [3.10.0] - 2026-12-10

### Added
- `glpi_list_timeline` lists in `omitted` the parts GLPI hid from the connected user, instead of dropping them
  without a word; `GLPI_TOTAL_TIMEOUT` (default 60 s) caps one request with its retries.

### Fixed
- API v1: an expired session (GLPI's `400 ERROR_SESSION_TOKEN_MISSING` or 401) is renewed once and the request
  repeated; credentials GLPI refuses at login are reported plainly and not retried for 5 minutes. API v2:
  `glpi_v2_get_me` no longer spends three requests per call on a profile that cannot read users.

## [3.9.1] - 2026-12-10

### Fixed
- API v2: a create, update or delete GLPI refuses (its 500 "Failed to ... item(s)") is reported with GLPI's own
  reason first, says nothing was saved and is never repeated; a filter on a field the item does not have (which GLPI
  ignores, returning the unfiltered list) is refused with the fields that can be filtered on.

## [3.9.0] - 2026-12-08

### Added
- Assets (issue #4): history of an asset and the changes, problems and tickets linked to it
  (`glpi_list_asset_history`, `glpi_list_asset_itil` and their `glpi_v2_*` pair); search across the asset types by
  text, serial, inventory number or user (`glpi_search_assets`, `glpi_v2_search_assets`); the inventoried sections
  of one asset on API v2 (`glpi_v2_get_asset_details`); the items of a ticket, list, link and unlink
  (`glpi_list_ticket_items`, `glpi_add_ticket_item`, `glpi_delete_ticket_item` and the `glpi_v2_*` trio). On API v2,
  what GLPI does not offer comes from the free NexTool MCP Connect module.
- `v1Compat` serves the asset tools, including `glpi_get_asset_details`.

### Security
- `glpi_get_asset_details` no longer returns the tickets, problems, changes and logs sections, which GLPI's v1
  answered by entity alone (a "my tickets only" profile saw every ticket of the asset).

### Fixed
- NexTool MCP Connect routes are called on API 2.3 even when the credential pins `v2.0` to `v2.2`.

## [3.8.5] - 2026-12-04

### Fixed
- `glpi_v2_*` task, solution, followup and validation writes convert the v1 names (`actiontime`, `users_id_tech`,
  `taskcategories_id`, `solutiontypes_id`, `users_id_validate`, `comment_submission`…), which the v2 API dropped
  without an error or answered with HTTP 500.
- `glpi_v2_download_document` returns the file (base64, or text for text files) instead of failing on a JSON parse.
- A 2xx answer that is not JSON is no longer requested three times.

## [3.8.4] - 2026-12-04

### Fixed
- `v1Compat`: `glpi_add_ticket_user` and `glpi_add_ticket_group` on a v2-only connection answer `ok` with
  `already_member: true` for someone already on the ticket with that role, like `glpi_v2_add_team_member` in 3.8.3.

## [3.8.3] - 2026-12-04

### Fixed
- `glpi_v2_add_team_member` of someone already on the item with that role (for example the connected user, who
  becomes the requester of a ticket created without one) is answered `ok` with `already_member: true` instead of the
  GLPI 400 "One or more parameters are invalid". Any other 400 says to check that the ID exists and is visible.

## [3.8.2] - 2026-12-04

### Fixed
- `glpi_v2_*` ticket, change and problem writes no longer lose category, location and requester written with the v1
  names (`itilcategories_id`, `locations_id`, `_users_id_requester`…), which the v2 API dropped without an error; a
  ticket without a requester gets the connected user. `glpi_v2_add_team_member` documents and accepts
  `{ type, id, role }` (the old example got HTTP 500). A POST answered with 5xx is no longer repeated.

## [3.8.1] - 2026-11-22

### Fixed
- With deletes disabled (the default), an update that sets `is_deleted` (which moves the item to the GLPI trash) is
  blocked like a delete, in the v1, v2 and v1Compat tools (core 1.3.3). Before, "apaga o chamado" in the ChatGPT app
  became `glpi_update_ticket` with `is_deleted: 1` and the server let it through.

## [3.8.0] - 2026-11-22

### Added
- `v1Compat` now covers **every v1 tool of the `core` preset** (59 names; 3.7.0 had 13), so a client that froze the
  v1 tool list finds each name it knows on a v2-only connection:
  - changes and problems (`glpi_list_changes`, `glpi_get_change`, `glpi_list_change_followups`,
    `glpi_list_change_tasks` and the problem counterparts);
  - approvals and people of a ticket (`glpi_list_ticket_validations`, `glpi_create_ticket_validation`,
    `glpi_list_ticket_groups`, `glpi_add_ticket_user`, `glpi_add_ticket_group`);
  - catalogue reads (`glpi_list_users`, `glpi_get_user`, `glpi_list_groups`, `glpi_get_group`, `glpi_list_entities`,
    `glpi_get_entity`, `glpi_list_itil_categories`, `glpi_get_itil_category`, `glpi_list_locations`,
    `glpi_get_location`, `glpi_list_documents`, `glpi_get_document`, the four knowledge base reads), returning the
    v2 item as it is;
  - `glpi_get_my_profiles` and `glpi_get_my_entities`, from the v2 session;
  - `glpi_get_ticket_stats` and `glpi_count_items`, read from the `Content-Range` total GLPI sends with a one-row
    page (deleted items left out; search criteria are refused with a sentence naming the alternatives).
- v1 tools that the v2 API cannot serve (generic search and its options, assets, reservations, document links,
  followup templates, `glpi_update_ticket_validation`, `glpi_search_user_by_email`) are registered under `v1Compat`
  too and answer with one sentence that says so and names the closest tool, instead of "tool not found".
- `v1CompatToolNames()` (library): the names `v1Compat` registers, for a host that wants to leave them out of
  `tools/list`.

### Changed
- `v1Compat`: `glpi_create_ticket` and `glpi_update_ticket` now set the people of a v1 input (`_users_id_requester`,
  `_users_id_assign`, `_users_id_observer` and the `_groups_id_*` keys, one ID or a list) through the team endpoint;
  a create that names no requester makes the connected user the requester, as the v1 API does (the v2 API leaves
  the ticket without one). People GLPI refused are listed in `actors_not_set` (3.7.0 dropped them all as
  `ignored_fields`).
- `v1Compat`: timeline rows keep their entry type for solutions (the solution's own `type` moved to
  `solution_type`) and always carry a `date`; the scan warning of `glpi_list_my_tickets` is `scan_note`.

### Fixed
- Item IDs written the way people write them are accepted in every tool: `"#123"`, `" 123 "`, `"0123"` and
  `"123.0"` are read as 123 instead of failing input validation. An ID that is still wrong (a name, 0, a decimal)
  now gets one message that says what an ID is and where to find it, instead of "Invalid input"
  (NexTools-Solutions/nextool-mcp#2).

## [3.7.0] - 2026-11-22

### Added
- `v1Compat` (library option of `instanceFromConfig`): an instance with only API v2 credentials also serves the
  everyday ticket tools under their **v1 names and v1 input schemas**, running on the v2 API:
  `glpi_list_my_tickets`, `glpi_list_tickets`, `glpi_get_ticket`, `glpi_create_ticket`, `glpi_update_ticket`,
  `glpi_add_followup`, `glpi_list_followups`, `glpi_add_solution`, `glpi_list_ticket_tasks`, `glpi_add_ticket_task`,
  `glpi_list_timeline`, `glpi_list_ticket_users` and `glpi_get_full_session`. For clients that froze a v1 tool list
  (the ChatGPT app directory) talking to a v2-only connection. "My tickets" reads the team of each ticket, since the
  v2 API cannot filter on it (up to 1,000 tickets in the chosen statuses); requester/technician fields of a v1 create
  are reported as `ignored_fields` (the team endpoint needs rights a technician usually lacks). Off by default, and
  ignored when the instance also has v1 credentials.

## [3.6.1] - 2026-11-21

### Fixed
- `glpi_v2_add_followup` and `glpi_v2_add_solution` failed with 404 on GLPI 11: they posted to
  `/{itemtype}/{id}/Timeline` with a `type` field, and GLPI only creates these items at
  `/Timeline/Followup` and `/Timeline/Solution`. Both tools now use those routes (and no longer send `type`).

## [3.6.0] - 2026-11-18

### Added
- Library: the API v2 can use an access token supplied by the host (`accessTokenProvider` + `cacheKey`) instead of
  the OAuth2 password grant. The password grant is unchanged and still the default.

### Fixed
- `glpi_v2_get_me` works for profiles without the right to read users (falls back to the session identity).
- No tool input schema contains a `$ref` any more; a contract test forbids it.

## [3.5.7] - 2026-11-04

### Fixed
- `glpi_get_asset_details` description states when to use the tool, the required asset lookup, default and optional
  sections (only `devices` and `disks` by default), the large-result limitation and read-only behavior.
- The MCP server identity version now follows the package version.

## [3.5.6] - 2026-11-04

### Fixed
- Ticket statistics include nonstandard status counts, preserve OR scopes and flag inconsistent aggregate reads.


## [3.5.5] - 2026-10-05
- Clearer description for `glpi_get_asset_details` (flagged by the OpenAI plugin scan). First release published to npm
  through trusted publishing (OIDC), without a token.

## [3.5.4] - 2026-10-05
- `openWorldHint: true` on every tool (core 1.3.2): GLPI is an external system (flagged by the OpenAI plugin scan).

## [3.5.3] - 2026-10-05
- Every tool parameter now has a description (four were missing), enforced by a contract test.

## [3.5.2] - 2026-10-04
- MCP Registry name `com.nextoolsolutions/glpi` (domain-verified) with the hosted server as a remote
  (`https://mcp.nextoolsolutions.com/mcp`); the release workflow signs in to the registry by DNS
  (secret `MCP_PRIVATE_KEY`) instead of GitHub OIDC.
- Directory files: `glama.json` (Glama maintainers), `Dockerfile` (stdio server, starts and lists tools
  without GLPI credentials), Cursor plugin (`.cursor-plugin/plugin.json` + `mcp.json`) and an
  "Add to Cursor" link in the README. No change in tools or behaviour.

## [3.5.1] - 2026-10-04
- `glpi_v2_list_timeline` honours `start`/`limit` (the endpoint ignores them; the page is cut by the
  server) and returns `total`.
- `glpi_search` labels coded columns in the GLPI language and keeps the code under `"<name> (id)"`.
- API v2: `priority_name`, `urgency_name`, `impact_name`, `type_name` beside the codes (language taken
  from the status labels the API returns); timeline `status_name`/`state_name`; markdown tables use
  the labels.
- Markdown shows nested richtext as text (v2 timeline summaries had raw HTML). Core 1.3.1.

## [3.5.0] - 2026-10-04
- `glpi_search` returns column names (in the GLPI language) by default; `named_columns: false` for IDs.
- v1 labels (status, type, priority, actor role, validation) in the GLPI session language, with GLPI's
  own texts (pt_BR, pt_PT, es_ES, fr_FR, it_IT, de_DE; English fallback), matching the API v2.
- Compact markdown tables per kind of listing (tickets: id, title, status, category, requester,
  technician, priority, updated; timeline: one line per entry). JSON unchanged.
- User/group creation and changes moved out of the `users` preset: administration with writes only in `admin`.
- `instructions` name only the tools the server registered. Core 1.3.0.

## [3.4.0] - 2026-10-04
- `glpi_list_my_tickets` ("my tickets": requester, assigned or observer; open, latest first) and
  `status`/`sort`/`order` on `glpi_list_tickets` (latest update first by default; same `status` on v2).
- Names next to IDs on ticket actors, groups, followups, tasks, validations, timeline and ticket.
- `format: "markdown"` works on every read tool (also in `structuredContent`); size-bounded
  listings with pagination notes that name only real parameters; strict integer IDs.
- Self-contained presets (search and people reads in `tickets`), checked by tests.
- Fixes: `glpi_search` empty in essential mode, rule criteria/actions 400, rule list mixing types,
  v2 session/health 404, errors hidden from validating clients. Core 1.2.0.

## [3.3.1] - 2026-10-04
- Descriptions and npm keywords centered on GLPI (tickets, ITIL, assets, knowledge base, GLPI 10/11).

## [3.3.0] - 2026-10-04
- Configurable server identity (`serverInfo`) and model `instructions` in `initialize`; default instructions and website.

## [3.2.0] - 2026-10-04
- First open-source release: library API, tool presets (`GLPI_TOOLSETS`), MCP annotations on every tool,
  injectable `fetch` with redirects refused, core 1.1.0.

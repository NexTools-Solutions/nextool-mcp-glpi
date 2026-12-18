# Changelog — @nextoolsolutions/mcp-glpi

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow semver.

## [Unreleased]

## [3.15.0] - 2026-12-18

### Added
- NexTool module routes (API v2, GLPI 11 and 12 with the NexTool plugin): six tools work from the catalogue the
  NexTool base serves at `/Nextool/Contract` instead of one tool per route. `glpi_v2_list_nextool_routes` (a summary
  per module, or one module's routes with parameters and personal-data fields), `glpi_v2_get_nextool_data` (GET,
  module metrics included), `glpi_v2_run_nextool_action` / `glpi_v2_delete_nextool_item` (everyday work, right kind
  `use`) and `glpi_v2_run_nextool_admin_action` / `glpi_v2_delete_nextool_admin_item` (module configuration, right
  kind `admin`). Before a write the route is looked up in the catalogue: unknown route, wrong method, a route the
  user cannot call or the wrong kind of right is refused before anything reaches GLPI; paths outside
  `/Nextool/<module>/` are refused for every tool.
- Presets: `core` gains the catalogue, the reads and the everyday action (not the delete); new `nextool` preset with
  the four everyday tools; module configuration only in `admin`, like the other GLPI administration writes.
- Server instructions point to the catalogue when the tools are registered.

## [3.14.0] - 2026-12-14

### Added
- Choose the GLPI profile the assistant acts with on API v2 connections (nextool-mcp-glpi#6):
  `glpi_v2_get_active_profile` (active profile and entity, the connection profile, a temporary switch and the user's
  profiles with `allowed`) and `glpi_v2_change_active_profile` (switch profile and/or entity for the next calls;
  temporary, `profile_id: 0` goes back). On `v1Compat` connections, `glpi_change_active_profile` and
  `glpi_change_active_entities` do the same. The state lives in GLPI (NexTool MCP Connect module routes
  `/Nextool/mcpconnect/Session/Profile`, which also enforce the administrator's allow-list of profiles for AI
  assistants), so it works on the stateless hosted service. The three switch tools are in `core`: switching is the
  user's own access, still checked by GLPI.
- Server instructions: name the profile used when a count or a listing depends on it, and how to switch.

### Fixed
- Ticket counts on API v2 connections came out short (nextool-mcp-glpi#5). GLPI's API v2 lists trashed tickets,
  changes and problems with the others; the `v1Compat` `glpi_list_tickets` (and `glpi_list_changes` /
  `glpi_list_problems`) dropped them after the page came back and sent no total, so a model reported one shrunken
  page as the count. The trash is now filtered on the request (`is_deleted==false`) and the listings carry `total`,
  `has_more` and, on a partial page, a `count_note` saying which number to report.
- `glpi_v2_list_tickets`, `glpi_v2_list_changes` and `glpi_v2_list_problems`: `total` counted the trash. Trashed
  items are now left out, as in GLPI's own lists; `include_deleted: true` brings them back. Every paged v2 listing
  also carries `has_more`.
- Server instructions: a listing is one page; "how many" is answered with `total` (or the stats/count tools), never
  with the number of rows.

## [3.13.0] - 2026-12-12

### Added
- People and links of tickets, changes and problems (API v1): `glpi_list_itil_actors`, `glpi_add_itil_actor`,
  `glpi_delete_itil_actor` (users, groups and suppliers as requester, assigned or observer; only tickets had them) and
  `glpi_list_itil_links`, `glpi_add_itil_link`, `glpi_delete_itil_link` (ticket to problem or change, change to
  problem, two tickets as linked / duplicate / child / parent, two changes or two problems on GLPI 11+). A v2-only
  connection lists the people through the team and says links are not reachable there.
- `glpi_list_my_tickets`: the connected user's groups (`assigned_group`: my team's queue, `requester_group`,
  `observer_group`).
- `glpi_list_changes` / `glpi_list_problems`: `status` ("open" or codes), with the total.
- Text search and order (`search`, `sort`, `order`) on `glpi_list_knowbase_items`, `glpi_list_documents`,
  `glpi_list_locations`, `glpi_list_groups` and `glpi_list_users`.
- `glpi_change_active_profile` (a 403 may only mean another of the user's profiles should be active);
  `glpi_get_my_entities` takes `is_recursive`.
- `glpi_add_document`: uploads a file (base64, up to 10 MB) as a document, optionally attached to an item;
  `glpi_list_document_items` lists the documents of one item (`itemtype` + `items_id`).
- More asset types on the per-type API v1 tools: SoftwareLicense, Certificate, Appliance, Line, Cluster, PDU,
  PassiveDCEquipment, Cable, Unmanaged, DatabaseInstance.
- API v2: listings carry GLPI's `total` (from Content-Range); entities take address, contact and notification
  e-mails; ITIL writes convert `time_to_resolve`, `slas_id_*` / `olas_id_*`, `solvedate`, `closedate` and
  `externalid`; a task template set to "use the current user" assigns whoever adds the task; a v2-only connection
  lists and reads followup templates.

## [3.12.0] - 2026-12-11

Review of every tool against GLPI 10, 11 and 12 and the hosted service's failures.

### Fixed
- Listings: a page past the last item is an empty page (GLPI answers 400 `ERROR_RANGE_EXCEED_TOTAL`); `range` must
  be `start-end`. GLPI's error code (`[ERROR_...]`) is kept in error messages.
- `glpi_search`: criteria are checked before GLPI answers a bare 400 (field given by name instead of its search option
  ID, missing `searchtype` or `value`, bad `link`).
- Knowledge base categories on GLPI 12, which removed them (articles are filed under parent articles): API v1 and v2
  tools say so instead of answering 400 / 404.
- `glpi_list_rules` on GLPI 10 (400 on the `sub_type` filter, 500 without it): read through `/Rule`.
  `glpi_list_rule_criteria` / `glpi_list_rule_actions` with `rules_id` are filtered by GLPI (a rule outside the first
  1000 rows came back empty).
- `glpi_update_ticket_validation`: answers with `answer: approve | refuse` and sends GLPI's integer status (the
  suggested `"accepted"` was not recognised); refusing needs `comment_validation`.
- Ticket status 10 (Approval, GLPI 11 and 12): `open` includes it, `approval` filters it, ticket statistics count it.
- Names: a dropdown the profile cannot read (ITIL category, request type, location, solution type, task category) is
  named through a visible item (`add_keys_names`), so `category_name` is no longer null for technicians. A 403 on
  listing ITIL categories, locations or request types says which right is missing and what still works.
- `glpi_list_timeline` of a change includes its approvals; a group approver gets its `validator_name`.
- `glpi_add_followup` takes `users_id` (author) only on servers with the administration tools: GLPI accepts any
  author there without checking rights.
- API v2: `glpi_v2_remove_team_member` takes the member (`type`, `id`, `role`, as GLPI's route needs; it always
  answered 404); rule collections are named without the `Rule` prefix (`RuleTicket` is accepted); `glpi_v2_create_user`
  / `update_user` convert `name` to `username` and the KB article tools `answer` to `content` (both were dropped);
  approvals only on tickets and changes.
- API v2 followups, tasks and solutions: values GLPI turns into a bare 500 are refused with the reason (a date that is
  not `YYYY-MM-DD HH:MM:SS`, text in an ID, state or duration; a task ending before it starts); `planned_begin` with
  `duration` gives the end; another author (`user`) is refused.
- API v2 timeline (and `glpi_list_timeline` on a v2-only connection): oldest first (GLPI groups it by kind), paged
  25 by default as described.
- Descriptions: webhooks need GLPI 11; deleting a document moves it to the trash; followup template and knowledge base
  article fields.

## [3.11.0] - 2026-12-11

### Added
- Solution type and solution template on every "add solution" tool. `glpi_add_solution`, `glpi_add_change_solution`
  and `glpi_add_problem_solution` take `solutiontypes_id` and `solutiontemplates_id` (GLPI 10, 11 and 12 apply the
  template: text and type come from it, variables filled for the item; a text or type also sent wins); `content`
  is now optional when a template is given, and a solution with neither is refused before reaching GLPI.
  `glpi_v2_add_solution` takes `solution_template` (also under the v1 name): API v2 has no template field and
  dropped it without an error, so the template is read and its text and type are used for what was not sent. A
  template with variables (`{{ ... }}`) needs `content` on v2, because only GLPI renders them; that case is refused
  with nothing saved. A v2-only connection (`v1Compat`) gets the same `glpi_add_solution` fields.
- `glpi_list_solution_types`, `glpi_list_solution_templates`, `glpi_v2_list_solution_types` and
  `glpi_v2_list_solution_templates` (also served by `v1Compat`), in the `core`, `tickets` and `itil` presets, so the
  assistant finds the IDs instead of guessing them. GLPI lets only profiles with READ on "Dropdowns" (types) or
  "Solution templates" (templates) read them through the API, and the default Technician profile has neither: the
  403 is answered with that explanation and with what still works (a type ID; the template on API v1).
- Followups (`glpi_add_followup`, `glpi_add_change_followup`, `glpi_add_problem_followup`): request source
  (`requesttypes_id`), followup template (`itilfollowuptemplates_id`, rendered by GLPI), putting the item on Pending
  with this entry (`pending`, `pendingreasons_id`, as the form's switch) and the answer to a solution waiting for
  approval (`solution_response`: `approve` closes, `refuse` reopens and needs the reason). `content` is optional with
  a template or an approval.
- Tasks (`glpi_add_ticket_task`): technician group (`groups_id_tech`), category (`taskcategories_id`), planning
  (`begin` + `end`, or `begin` + `actiontime`, in the technician's planning), task template (`tasktemplates_id`) and
  Pending. New `glpi_add_change_task` and `glpi_add_problem_task` with the same fields (changes and problems had
  only the task listings), in the `itil` preset, which now also has `glpi_search`, `glpi_list_search_options` and
  `glpi_list_itil_followup_templates` to find those IDs.
- `glpi_create_ticket_validation`: a group as approver (`groups_id_validate`, GLPI 11 or later).
- API v2: `glpi_v2_add_followup` and `glpi_v2_add_task` apply a followup or task template (`followup_template`,
  `task_template` or the v1 names; API 2.2+), as `glpi_v2_add_solution` does. Pending and the solution answer have
  no field on API v2, which dropped them without an error: they are now refused with nothing saved, saying what to
  do instead. The v2-only connection (`v1Compat`) gets the new followup, task and validation fields.

### Fixed
- `glpi_create_ticket_validation` failed on GLPI 12 (`ERROR_GLPI_ADD`): GLPI 12 no longer accepts
  `users_id_validate` on creation and needs `itemtype_target` + `items_id_target` (GLPI 11 only warned). Both shapes
  are now sent; GLPI 10 ignores the new one.
- `glpi_add_ticket_task` on a v2-only connection (`v1Compat`) dropped the technician (`users_id_tech`).

## [3.10.0] - 2026-12-10

### Added
- `glpi_list_timeline`: when GLPI hides a part of the timeline from the connected user (no right on tasks,
  solutions, validations or documents: 403/404 on that part), the answer lists it in `omitted` with a note saying the
  timeline may be incomplete. Those parts used to vanish without a word and the assistant read "no tasks" where
  there were tasks. A ticket that does not exist is still a 404, and any other failure of a part is an error (it was
  also dropped).
- `GLPI_TOTAL_TIMEOUT` (default 60 s): ceiling for one request with its retries. Retries that would cross it are
  not tried, so a slow GLPI ends in an error in about a minute instead of hanging up to the client's limit (calls of
  up to 98 s were seen).

### Fixed
- API v1: an expired GLPI session is renewed once and the request repeated. GLPI answers an expired or unknown
  session with `400 ERROR_SESSION_TOKEN_MISSING` (not only 401 `ERROR_SESSION_TOKEN_INVALID`), which used to reach
  the user as an error after some idle minutes.
- API v1: GLPI refusing the connection's credentials at login (revoked user or app token, disabled user) now says so
  plainly, with GLPI's reason, and the refusal is remembered for 5 minutes (`GLPI_AUTH_FAILURE_CACHE_MS`): a dead
  credential no longer sends a login to GLPI on every call.
- API v2: `glpi_v2_get_me` for a profile without the right to read users went through three requests on every
  call; the refusal of `/User/Me` is now remembered per credential (1 hour) and the session path is used at once.
- The version announced in `initialize` (`SERVER_VERSION`) was still 3.8.5 in 3.9.0 and 3.9.1; it follows the package
  again, and a test now ties it to `package.json`, `server.json` and the lock.

## [3.9.1] - 2026-12-10

### Fixed
- API v2: a create, update or delete GLPI refuses no longer reads as a server failure. GLPI's API v2 answers every
  refused write with `500 "Failed to <action> item(s)"` and puts the reason in `additional_messages` (item already
  solved, mandatory fields of the ticket template, a plugin rule); the reason came at the end of a raw JSON after
  "500 Internal Server Error", and assistants reported "HTTP 500" (seen adding a solution through MCP Connect). The
  error now starts with GLPI's reason, says nothing was saved (or changed), adds what to do for the common cases
  (fill the template's mandatory fields first; the item is already solved) and asks not to repeat the request. It
  covers every `glpi_v2_*` write and the v1 names served on API v2 (`v1Compat`).
- API v2: a refused update or delete (PATCH/DELETE) was sent up to three times before failing; a refusal is now
  final at once, like a refused create already was.
- API v2: a filter on a field the item does not have was ignored by GLPI without an error, so the answer was the
  UNFILTERED list presented as filtered: `name=like=*maria*` on users (the login is `username`) returned every user,
  and `status==2` (an object; the field is `status.id`) every ticket. A listing whose filter names such a field is
  now refused with the fields that can be filtered on, read from the items GLPI returned (no extra request). The
  filter description and `glpi_v2_list_users` name the right fields.
- API v2: a listing whose filter ends in GLPI's generic 500 (a list field such as `team`) now says to simplify the
  filter.

## [3.9.0] - 2026-12-08

### Added
- History and linked ITIL items of an asset (issue #4). `glpi_list_asset_history` returns GLPI's History tab of
  one asset, newest first: date, user, field, action and the old and new values, cut to 500 characters, paged
  with `start`/`limit` and `more`. The field and the action come in the GLPI session language, with GLPI's own
  texts (as API v2 returns them). `glpi_list_asset_itil` returns the changes, problems and tickets linked to it,
  filtered by `kind`, with title, status and dates. Each linked item is opened with the user's rights before it is
  listed: GLPI's v1 lists linked tickets and problems by entity alone, past "my tickets only" profiles. A type
  the profile cannot read is named in `not_allowed`, and a profile without the History right gets a sentence
  saying so instead of an empty list.
- API v2: `glpi_v2_list_assets` and `glpi_v2_get_asset` (`/Assets/{itemtype}`), plus
  `glpi_v2_list_asset_history` and `glpi_v2_list_asset_itil`. GLPI's API v2 has neither route; these two read
  them from the routes the free NexTool MCP Connect module adds under `/Nextool/mcpconnect`. On a GLPI without
  the module the answer says so, apart from an asset the user cannot see.
- `glpi_search_assets` / `glpi_v2_search_assets`: find assets across the asset types at once by a text matched
  against name, serial, inventory number and alternate user name (a tag read from a label), by serial, by
  inventory number and/or by `user_id` (the assets someone uses). One row shape on both APIs: `asset_type`, `id`,
  `name`, `serial`, `inventory_number`, `user`, `location`, `status`; `total` counts every match and `not_allowed`
  names the types the profile cannot read. Only the fields a type has are sent (API v2 ignores an unknown property
  in a filter, and fails with 500 on one inside an OR group).
- `glpi_v2_get_asset_details`: one asset with what GLPI inventoried on it, by section: `operating_system`,
  `components` (by type), `volumes` and `remote_management` by default; `software`, `antivirus`,
  `virtual_machines`, `peripherals`, `contracts` and `infocom` on request. Rows lose the keys every row repeats
  and the empty values. Component types are read only for the asset types that can hold them (GLPI answers 500
  otherwise); SIM cards are never read (they carry PIN and PUK codes, and GLPI 11's route for them fails). The
  software names come from the NexTool MCP Connect module; without it, the installed versions with a note.
- The items of a ticket (its Items tab): `glpi_list_ticket_items`, `glpi_add_ticket_item` and
  `glpi_delete_ticket_item` (API v1, `Item_Ticket`), and `glpi_v2_list_ticket_items`, `glpi_v2_add_ticket_item`
  and `glpi_v2_remove_ticket_item` (through the NexTool MCP Connect module: GLPI's API v2 reaches `Ticket_Item`
  only by GraphQL). Items the user cannot see are counted in `hidden`, not listed; an item already on the ticket
  is answered with `already_linked: true`; removing checks that the link belongs to the ticket.
- `v1Compat` serves `glpi_list_assets`, `glpi_get_asset`, `glpi_list_asset_history`, `glpi_list_asset_itil`,
  `glpi_search_assets`, the three ticket item tools and `glpi_get_asset_details` on API v2 (they answered "not
  available" before). The details keep the v1 shape (the asset's fields, then the sections under `_` keys);
  network ports, documents and notes have no v2 route and are named in a note.
- Presets: the asset reads in `assets`, the history and ITIL links also in `itil`; the ticket item tools and the
  asset reads they point to in `tickets` and `assets` (and so the reads and the linking in `core`).

### Changed
- `glpi_get_asset_details` points to the history and linked ITIL tools.
- `docs/TOOLS.md` and `docs/v2/TOOLS.md` regenerated from `tools/list` (they stopped at 3.5.7 and at 55 v2 tools).
- The `asset_context` prompt reads the linked ITIL items and the history of the asset.

### Security
- `glpi_get_asset_details` no longer takes the `tickets`, `problems`, `changes` and `logs` sections. GLPI's v1
  answered the ITIL ones by the entity alone, so a profile limited to its own tickets saw every ticket of the
  asset, and `logs` was the raw history without field names. The tools for them (`glpi_list_asset_itil`,
  `glpi_list_asset_history`) check each item and the right.

### Fixed
- The NexTool MCP Connect routes are called on API 2.3 even when the credential URL pins `v2.0` to `v2.2`: those
  versions do not serve them, and the history and ITIL links answered 404 there.

## [3.8.5] - 2026-12-04

### Fixed
- `glpi_v2_add_task`, `glpi_v2_add_solution`, `glpi_v2_add_followup`, `glpi_v2_add_validation` and
  `glpi_v2_update_validation` convert the v1 names models write to the v2 schema (GLPI 11 and 12): `actiontime` ->
  `duration`, `users_id_tech` -> `user_tech`, `groups_id_tech` -> `group_tech`, `taskcategories_id` -> `category`,
  `begin`/`end` -> `planned_begin`/`planned_end`, `solutiontypes_id` -> `type`, `requesttypes_id` -> `request_type`,
  `users_id_validate` / `groups_id_validate` / `itemtype_target` + `items_id_target` -> `requested_approver_type` +
  `requested_approver_id`, `comment_submission` -> `submission_comment`, `comment_validation` -> `approval_comment`.
  The v2 API answered 201 and dropped them (a task was saved with no duration, technician or category), and the
  validation example of the tool's own description got HTTP 500. `is_private` 0/1 becomes a boolean; a parent ID in
  the body is left to the path. The descriptions now list the v2 fields.
- `glpi_v2_download_document` never worked: it parsed the file as JSON, failed, and repeated the GET three times
  (about 8.5 s). It now returns `filename`, `mime`, `size` and the content, as text for text files and base64
  otherwise; a file larger than one answer comes without content and `truncated: true`.
- A 2xx answer that is not JSON is reported at once (`answer is not JSON`) instead of being requested three times.

## [3.8.4] - 2026-12-04

### Fixed
- `v1Compat`: `glpi_add_ticket_user` and `glpi_add_ticket_group` follow the 3.8.3 rule. On a v2-only connection
  (the v1 names the ChatGPT app and the Claude connector call), adding the requester the ticket already got on
  create failed with the GLPI 400; it is now `ok` with `already_member: true`, and any other 400 says to check the ID.

## [3.8.3] - 2026-12-04

### Fixed
- `glpi_v2_add_team_member` of someone already on the item with that role no longer fails. GLPI answers that POST
  with 400 "One or more parameters are invalid", the same answer it gives for an ID that does not exist. Since 3.8.2
  a ticket created without a requester gets the connected user, and models then added that same user as requester:
  the call failed and agents such as Copilot Studio stopped the plan. On a 400 the team is read; a member already
  there is answered `ok` with `already_member: true`. Any other 400 says to check that the ID exists and is visible
  to the connected user. The people a `glpi_v2_*` create or update adds through the team follow the same rule, so
  they are no longer listed in `actors_not_set` when they were already there.

## [3.8.2] - 2026-12-04

### Fixed
- `glpi_v2_create_ticket`, `glpi_v2_update_ticket` and the change and problem counterparts no longer lose the
  category, location and requester a model writes with the v1 names. The v2 API answered 201/200 and dropped
  `itilcategories_id`, `locations_id`, `entities_id`, `requesttypes_id` and `_users_id_*` without an error; they are
  now converted to `category`, `location`, `entity`, `request_type`, and people (`_users_id_requester`,
  `_users_id_assign`, `_groups_id_assign`…) are added through the team endpoint, with refusals listed in
  `actors_not_set`. A ticket created without a requester gets the connected user as requester, as the GLPI form and
  the v1 API do. The descriptions now say the v2 field names. Same conversion `v1Compat` already used, now shared
  (`itil-input.ts`).
- `glpi_v2_add_team_member` taught the v1 body in its description (`{ itemtype, items_id, type: 1 }`), which GLPI
  answers with 500. It now documents `{ type, id, role }`, also accepts the v1 shapes, and refuses a body without
  person or role before calling GLPI, saying the expected shape.
- A POST answered with 5xx is no longer repeated (v1 and v2 clients): the item may already exist, and a refused body
  failed three times with backoff (about 8 s) before the error reached the model.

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
- Library: the API v2 can use an access token supplied by the host instead of the OAuth2 password grant.
  `instanceFromConfig({ v2: { url, accessTokenProvider, cacheKey } })` calls the provider when a token is needed,
  keeps it until shortly before `expiresAt`, and asks again with `force: true` after GLPI answers 401. Caches are
  keyed by `cacheKey`, so two users never share a token. The password grant is unchanged and still the default.

### Fixed
- `glpi_v2_get_me` works for profiles without the right to read users. With the default `api` scope,
  `/Administration/User/Me` answers 403, and so does the user's own record for such profiles: the tool now
  returns the identity the session gives (id, login, first and last name, `source: "session"`), always that of
  the token's owner. Any other error is still raised.
- No tool input schema contains a `$ref` any more. A zod schema used twice (ticket statuses, item IDs) became
  `#/properties/<x>/anyOf/0`, which some MCP clients cannot resolve: they then skip the validation of those
  tools' parameters. A contract test now forbids `$ref` in every tool.

## [3.5.7] - 2026-11-04

### Fixed
- `glpi_get_asset_details` now states when to use the tool, its required asset lookup, default and optional
  sections, large-result limitation, read-only behavior, and the simpler alternative. Its `sections` parameter
  now correctly documents that only `devices` and `disks` are included by default.
- The MCP server identity version now follows the package version.

## [3.5.6] - 2026-11-04

### Fixed
- Ticket statistics explicitly count nonstandard status codes, flag inconsistent counts from separate reads, and preserve OR filters when adding status constraints.

## [3.5.5] - 2026-10-05

### Changed
- `glpi_get_asset_details` description now says first what the tool does (one asset with its hardware details)
  and points to `glpi_get_asset` for the plain record; the OpenAI plugin scan flagged the old one as unclear.

## [3.5.4] - 2026-10-05

### Fixed
- Every tool is annotated `openWorldHint: true` (core 1.3.2): the GLPI instance is an external system, as the
  OpenAI plugin scan pointed out. No change in behaviour.

## [3.5.3] - 2026-10-05

### Fixed
- **Four parameters had no description** (flagged by the Smithery quality scan): `comment` of
  `glpi_create_reservation`, `input` of `glpi_update_webhook`, `active` of `glpi_set_webhook_active` and
  `purge` of `glpi_delete_webhook`. A contract test now requires a description on every parameter of every tool.

## [3.5.2] - 2026-10-04

Distribution metadata only; no change in tools or behaviour.

### Changed
- **MCP Registry name is now `com.nextoolsolutions/glpi`** (`mcpName` in `package.json` and `name` in
  `server.json`), verified by the `nextoolsolutions.com` domain instead of the GitHub namespace
  `io.github.NexTools-Solutions/mcp-glpi`, which was never published.
- `server.json` lists the hosted server as a remote (`streamable-http`,
  `https://mcp.nextoolsolutions.com/mcp`, sign-in by OAuth) beside the npm package, and `websiteUrl`
  points to `https://nextoolsolutions.com/mcp`.

## [3.5.1] - 2026-10-04

Fixes from the live check of 3.5.0 (GLPI 11.0.7, API v1 and v2, user language pt_BR), read-only.

### Fixed
- **`glpi_v2_list_timeline` ignored `limit`:** the tool had no `start`/`limit` in its schema, so the
  argument was dropped and every entry came back (`limit: 3` on a 6-entry ticket returned 6). It now
  pages with `start`/`limit` (default 25, ceiling 100, like the other listings). The GLPI endpoint
  ignores both parameters (checked live), so the page is cut from the full timeline; `total` gives
  the number of entries and the note names the next page (`Next page: start=3 limit=3.`). A ticket
  with more than 25 entries now needs a second page.
- **`glpi_search` returned codes in coded columns** (`"Status": 5`). With named columns (the default)
  status, priority, urgency, impact, ticket type, approval (`global_validation`, validation status)
  and solution-approval status hold the label in the GLPI session language, and the code moves to a
  sibling key `"<name> (id)"`: `"Status": "Solucionado", "Status (id)": 5`. Columns are matched by the
  search option's table/field (a satisfaction "Tipo" is not a ticket type); multi-valued codes
  (`"2$#$3"`) become a comma-separated list. The markdown table leaves the `(id)` columns out;
  `named_columns: false` stays the raw search, and `glpi_list_my_tickets` and the other internal
  searches, which read columns by number, are unaffected.
- **API v2 priority as a number in the markdown table** (`| 3 |`). The v2 ticket, change and problem
  tools (list and get) add `priority_name`, `urgency_name`, `impact_name` and, on tickets, `type_name`
  beside the codes (JSON keeps the codes). The v2 session (`/api.php/v2/session`) carries no language
  and `/Administration/User/Me` needs another scope, so the language is the one whose status table
  matches the status labels the API returned (`{id: 5, name: "Solucionado"}` → pt_BR), cached per
  credential; English (GLPI's msgids) when nothing matches. The ticket/problem/change tables use
  `priority_name`.
- **v2 timeline codes and validation row:** validations and solutions carry `status_name`, tasks
  `state_name` (new `task_state` table: GLPI's Planning states "Information / To do / Done" and their
  translations). Without a status at hand the cached language is used, or one ticket is read
  (`/Assistance/Ticket?limit=1`) once per credential. The markdown validation row showed no author and
  no summary (it read v1 field names); it now shows the requester and "status · → approver · comment".
- **Raw HTML in the v2 timeline markdown** (`<p>Olá <strong></strong>, tudo bem?</p>…`): the core
  flattened richtext only at the top level, and v2 entries nest it in `item`. Core 1.3.1 flattens
  nested richtext (and the validation comments) for markdown; JSON keeps the HTML.

### Dependencies
- `@nextoolsolutions/mcp-glpi-core` `^1.3.1` (nested richtext flattened in markdown).

## [3.5.0] - 2026-10-04

Polish from a real session with Claude: numbered search columns, labels in two languages, a
22-column markdown table, administration in the everyday preset, instructions naming absent
tools. Checked live on GLPI 11.0.7 (API v1 and v2, user language pt_BR), read-only.

### Changed
- **`glpi_search` keys rows by search option name by default** (`named_columns` now defaults to
  `true`; `false` keeps the numeric IDs). Names come from `listSearchOptions` in the GLPI user's
  language ("Título", "Status", "Última atualização"). `glpi_list_my_tickets` and the other
  internal searches read columns by number and are unaffected.
- **v1 labels follow the GLPI session language** (`getFullSession` → `glpilanguage`, cached per
  credential, English if the session cannot be read): `status_name`, `type_name`,
  `priority_name`, `urgency_name`, `impact_name`, the actor `type_name` and the validation
  `status_name`. Tables for pt_BR, pt_PT, es_ES, fr_FR, it_IT and de_DE use GLPI's own texts
  (msgids of GLPI 11 and their translations in `locales/*.po`); a regional variant uses its family
  (es_MX → es_ES); anything else falls back to GLPI's English. The same ticket now reads
  "Em atendimento (atribuído)" on `glpi_get_ticket` and on `glpi_v2_get_ticket`.
  English fallback texts are GLPI's: the actor role "Assigned" became "Assigned to" and the
  validation statuses "None/Waiting/Accepted/Refused" became "Not subject to approval / Waiting
  for approval / Granted / Refused"; the `*_NAMES` constants follow.
- **Compact markdown tables** (`src/markdown-views.ts`): ticket listings show id, title, status,
  category, requester, technician, priority, updated (was 22 columns with bare IDs such as
  `users_id_lastupdater`); problems, changes, assets, users, KB articles, followups and tasks have
  their own sets, and the timeline is one line per entry (type, id, date, author, summary) instead
  of the union of 30+ columns. v1 and v2. JSON is unchanged; `fields: "all"` draws every column.
- **Administration with writes only in `admin`** (owner's decision): `glpi_create_user`,
  `glpi_update_user`, `glpi_v2_create_user`, `glpi_v2_update_user` and `glpi_v2_create_group`
  left the `users` preset (entities, rules and webhooks writes were already only in `admin`).
  `users`: 15 → 10 tools (reads only); `admin`: 42 → 55 (the user writes plus the user/group reads
  they point to). `core` stays at 93 and never holds an entry of `ADMIN_WRITE_TOOLS`.
- **`instructions` built from the registered tools** (`buildInstructions`): each sentence names
  only tools that are present, and the areas listed are those a registered tool covers. A v1-only
  server no longer mentions `glpi_v2_*`. `DEFAULT_INSTRUCTIONS` is the text for every tool of both
  families; `createGlpiServer(instance, { instructions })` still replaces it.

### Added
- `glpi_list_tickets` rows carry `status_name`, `type_name`, `priority_name`, `category_name` and
  `requesters` / `assigned` as `{id, name}` (one search per 50 tickets on options 2/4/5).
- `glpi_list_changes` / `glpi_list_problems` / `glpi_get_change` / `glpi_get_problem`:
  `status_name`, `priority_name`, `urgency_name`, `impact_name`, `category_name` (the get tools also
  the recipient, last updater and entity names).
- `glpi_list_assets`: `location_name`, `state_name`, `user_name`.
- Library exports: `buildInstructions`, `ADMIN_WRITE_TOOLS`, `EVERYDAY_TOOLSETS`, `LABELS`,
  `LABEL_LANGUAGES`, `labelsFor`.
- `test/conversation.test.ts`: search column names, labels per language (and fallback, and one
  session read per credential), compact tables, admin writes only in `admin`, instructions naming
  only registered tools for every preset × family.

### Dependencies
- `@nextoolsolutions/mcp-glpi-core` `^1.3.0` (markdown views).

## [3.4.0] - 2026-10-04

Fixes from a real session with Claude ("list my tickets" returned February tickets, people as
bare numbers, `format: "markdown"` ignored, a tool pointing at another outside its preset, an
invalid ID returning a listing, a 116k-character answer). Checked live on GLPI 11.0.7 (API v1
and v2), read-only.

### Added
- **`glpi_list_my_tickets`**: the connected user's tickets (`getFullSession` -> `glpiID`, or
  `users_id`) as requester, assigned technician or observer (`role`, default any), open by
  default, latest update first. Search with a nested OR group on options 4/5/66; actors come back
  as `{id, name}`, plus `status_name`, `type_name`, `my_roles`, `total` and `user`.
- `glpi_list_tickets`: `status` (`new`, `assigned`/`processing`, `planned`, `pending`, `solved`,
  `closed`, `open` = not solved nor closed), `sort` and `order`. Default order is now latest
  update first (`sort=date_mod&order=DESC`; it was id ascending). With a status filter the tool
  searches for the IDs and returns the full items (`getMultipleItems`) plus `total`.
- `glpi_v2_list_tickets`: the same `status` names (RSQL `status.id=in=(...)`, ANDed with
  `filter`); v2 ticket/change/problem listings sort by `date_mod:desc` by default.
- `glpi_list_changes` / `glpi_list_problems`: `sort` and `order`, latest update first by default.
- Names next to IDs (IDs kept): `user_name`/`type_name` on `glpi_list_ticket_users`,
  `group_name`/`type_name` on `glpi_list_ticket_groups`, `user_name` on followups,
  `user_name`/`tech_name`/`tech_group_name` on tasks, `user_name`/`validator_name`/`status_name`
  on validations, all of them on `glpi_list_timeline` (plus `solutiontype_name` and
  `user_name_approval`, empty in GLPI 11), and `recipient_name`, `category_name`, `entity_name`,
  `requesttype_name`, `location_name`, `status_name`, `type_name` on `glpi_get_ticket`. Resolved
  with GET /<itemtype>/<id>, 5-minute cache per credential (`src/names.ts`).
- `glpi_get_ticket`: `expand_dropdowns`.
- `glpi_search`: `sort`, `order`, `named_columns`; nested criteria groups (`{link, criteria: [...]}`)
  are encoded correctly (they were sent as `[object Object]`). Result: `{ data: rows, total }`.
- `glpi_list_timeline`: `order` (`desc` = latest first).
- Contract tests (`test/contracts.test.ts`): every tool named in a description, a parameter or a
  generated note exists and is in every preset of the tool naming it; notes name only the tool's
  own parameters; every tool advertising `format` returns markdown in text and
  `structuredContent`; every ID parameter rejects non-IDs without calling GLPI; GLPI errors reach
  validating clients.

### Changed
- **Presets are self-contained.** `tickets` adds `glpi_list_my_tickets`, `glpi_search`,
  `glpi_list_search_options` and the people reads (`glpi_get_user`, `glpi_search_user_by_email`,
  `glpi_list_users`, `glpi_get_group`, `glpi_list_groups`, `glpi_v2_get_user`, `glpi_v2_get_me`,
  `glpi_v2_get_group`); `itil` adds the people reads; `assets` adds `glpi_search` and
  `glpi_list_search_options`; `core` adds the new reads. Counts: core 92 -> 93, tickets 42 -> 53,
  itil 38 -> 46, assets 13 -> 15.
- Prompts are registered only when every tool they name is registered. `requester_history` uses
  `glpi_list_my_tickets` (with `users_id`) and `glpi_list_timeline`.
- **Item IDs are positive integers** (number or digit string; entity IDs may be 0) in every v1 and
  v2 tool (`src/ids.ts`). `"abc"` used to reach GLPI as `/ITILCategory/abc` and come back as the
  first page of the collection.
- `glpi_search_user_by_email` returns the user items (login, names), not search columns.
- `glpi_list_webhook_deliveries`: newest first, same row shape with or without filters.
- `glpi_list_timeline`: `range` pages the merged timeline (each part was paged separately).
- `glpi_get_ticket_stats` describes its criteria inline (entity, requester, technician, category).
- Default `instructions` mention `glpi_list_my_tickets` and that tool names depend on presets.
- Core `^1.2.0` (markdown in `structuredContent`, size budget, error results, formatting of v2 items).

### Fixed
- **`glpi_search` and `glpi_search_user_by_email` returned `{"data": {}}`** in the default
  `essential` mode: the itemtype whitelist stripped the search envelope and every column.
- `format: "markdown"` was ignored by clients that read `structuredContent` and on every v2
  single-item tool (and `fields` did nothing there either).
- v2 listings in `essential` mode lost `entity`, `category`, `team` and the requester objects (a v1
  whitelist was applied to v2 payloads).
- `glpi_list_rule_ticket_criteria` / `glpi_list_rule_ticket_actions` always answered 400: the
  sub-itemtypes are `RuleCriteria` / `RuleAction`.
- `glpi_list_rules` listed every rule type (177 rules, 15 of them ticket rules, on the test
  instance); it now filters `sub_type` RuleTicket.
- `glpi_list_webhook_deliveries` with `only_failed`: `morethan` is not a searchtype of
  `sent_try`, so GLPI ignored it; failed now means retried (`sent_try > 1`) or last status >= 300.
- `glpi_v2_get_session` and `glpi_v2_health_check` called the GLPI root (`/session`, `/status`)
  and always got 404; they use the API prefix. Health check falls back to the session when
  `/status` lacks the OAuth `status` scope.
- `glpi_v2_get_me` answered 403 with the default `api` scope; it falls back to the session user.
- `glpi://code-maps` validation status was shifted (3 is Accepted, not Refused).

## [3.3.1] - 2026-10-04

### Changed
- Descriptions (server `initialize`, npm, MCP Registry) and npm keywords centered on GLPI (tickets, ITIL, assets, knowledge base, GLPI 10/11), so searches for GLPI find this server.

## [3.3.0] - 2026-10-04

### Added
- `createGlpiServer(instance, { serverInfo, instructions })`: a host can override the identity sent in `initialize` (title, description, websiteUrl, icons; `version` stays the package version) and the `instructions` for the model.
- Default `instructions` (`DEFAULT_INSTRUCTIONS`, exported) describing what the tools cover and how to use them safely, and `websiteUrl` pointing at the public repository.

## [3.2.0] - 2026-10-04

### Added
- **Library API.** The package root (`exports["."]`, `dist/lib.js`) exports `createGlpiServer`,
  `SERVER_VERSION`, `instanceFromConfig`, `instanceFromEnv`, the `InstanceConfig` /
  `InstanceEnv` / `InstanceOptions` types, `TOOLSETS` / `TOOLSET_NAMES` / `parseToolsets`, the
  error classes and `IdempotencyStore`. Importing it starts no transport; the stdio and HTTP
  servers stay in the `mcp-glpi` and `mcp-glpi-http` bins.
- `instanceFromConfig({ id, v1, v2, policy, toolsets, toolsInclude, toolsExclude, fetchImpl })`
  builds an instance from a plain object, without `process.env`; invalid id/URL, unknown
  toolsets and a missing family throw.
- **Injectable fetch.** `fetchImpl` on `instanceFromConfig` and on `createGlpiServer` options
  reaches every GLPI request: v1 `initSession` and calls, v2 OAuth token and calls, assets and
  webhooks.
- **Named toolsets.** `GLPI_TOOLSETS` (and the `toolsets` option): `core`, `tickets`, `itil`,
  `assets`, `kb`, `documents`, `users`, `search`, `admin`, `v2`. Toolsets and include globs add
  up; exclude still wins; an unknown name fails at startup. `core` = reads of the everyday
  presets plus the non-destructive ticket operations. Tests assert every tool is in a preset.
- Server `title` "NexTool MCP for GLPI" in the MCP implementation info.

### Changed
- **Redirects are never followed** (via mcp-glpi-core 1.1.0): a 3xx from GLPI returns
  `redirect not followed: <status> -> <host>` and is not retried.
- **v2 client: no absolute URLs to other hosts.** `glpiV2Request` accepts relative paths; an
  absolute URL is accepted only on the `GLPI_V2_URL` origin, otherwise it is refused before any
  request (including the token request). Raw paths are normalised so they cannot change host.
- **MCP annotations** (via mcp-glpi-core 1.1.0): every tool now also carries `title`,
  `idempotentHint` (reads, `update_*`/`set_*`, deletes) and `openWorldHint: false`.
- Product name "NexTool MCP for GLPI" in `server.json` and README, with the notice "Not
  affiliated with Teclib'. GLPI is a registered trademark of Teclib'."; `server.json`
  description rewritten (it was cut at 100 characters); `GLPI_TOOLSETS` declared there.
- LICENSE (MIT) copyright holder: NexTool Solutions.
- Dependency on the core is now semver (`^1.1.0`) instead of `file:../mcp-glpi-core`; inside
  the repo the lockfile still links the sibling folder (see README, Development).
- `package.json` `main`/`types` point to the library entry; `CHANGELOG.md` ships in the package.

## [3.1.0] - 2026-10-04

### Added
- HTTP entry (`mcp-glpi-http`): Streamable HTTP at `/mcp/<instance>`, many instances from
  `MCP_INSTANCES_FILE`, mandatory `Authorization: Bearer` keys stored as SHA-256, per-credential
  GLPI session/OAuth/catalogue caches, per-instance idempotency, JSON audit line per request.

## [3.0.0] - 2026-10-04

### Changed
- The API v2 server (`mcp-glpi-v2`) merged into this package: `glpi_v2_*` tools, same names
  and schemas, enabled by `GLPI_V2_URL`. `GLPI_TOOLS_INCLUDE` / `GLPI_TOOLS_EXCLUDE` added.

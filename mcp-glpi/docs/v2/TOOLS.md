# mcp-glpi-v2 — Tools Reference

Complete reference for all 68 API v2 tools (`glpi_v2_*`) of mcp-glpi 3.14.0, generated from the running server (`tools/list`). Tools are organized by category and listed with their registered name and description.

All list tools support common parameters: `filter` (RSQL), `start` (offset), `limit` (max items), `sort` (e.g. `name:asc`).

---

## Entities (5 tools)

API path: `/Administration/Entity`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_entities` | List entities via /Administration/Entity. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_get_entity` | Retrieve a single entity by ID. |
| `glpi_v2_create_entity` | Create a new entity. Fields: name (required), comment, entities_id (parent). |
| `glpi_v2_update_entity` | Update an existing entity by ID. |
| `glpi_v2_delete_entity` | Delete an entity by ID. Use force=true for permanent deletion. |

---

## Tickets (5 tools)

API path: `/Assistance/Ticket`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_tickets` | List tickets via /Assistance/Ticket, most recently updated first by default. Filter by status (status: 'open' = not solved nor closed) and/or an RSQL filter; each ticket carries its team (requester, assigned, observer) with names. The v2 API cannot filter on the team, so this tool cannot narrow to the connected user's own tickets; the v1 family can, when it is enabled. Coded fields carry labels beside them (priority_name, urgency_name, impact_name, type_name) in the GLPI user's language. |
| `glpi_v2_get_ticket` | Retrieve a single ticket by ID. Coded fields carry labels beside them (priority_name, urgency_name, impact_name, type_name) in the GLPI user's language. |
| `glpi_v2_create_ticket` | Create a new ticket; name is required. Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set. Without a requester, the connected user becomes the requester. |
| `glpi_v2_update_ticket` | Update an existing ticket by ID. Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set. |
| `glpi_v2_delete_ticket` | Delete a ticket by ID. Use force=true for permanent deletion. |

---

## Changes (4 tools)

API path: `/Assistance/Change`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_changes` | List change requests via /Assistance/Change, most recently updated first by default. Supports RSQL filter, pagination and sorting. Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language. |
| `glpi_v2_get_change` | Retrieve a single change by ID. Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language. |
| `glpi_v2_create_change` | Create a new change request; name is required. Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set. |
| `glpi_v2_update_change` | Update an existing change by ID. Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set. |

---

## Problems (4 tools)

API path: `/Assistance/Problem`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_problems` | List problems via /Assistance/Problem, most recently updated first by default. Supports RSQL filter, pagination and sorting. Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language. |
| `glpi_v2_get_problem` | Retrieve a single problem by ID. Coded fields carry labels beside them (priority_name, urgency_name, impact_name) in the GLPI user's language. |
| `glpi_v2_create_problem` | Create a new problem; name is required. Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set. |
| `glpi_v2_update_problem` | Update an existing problem by ID. Fields use the v2 names: name, content, type (1=Incident, 2=Request), urgency, impact, priority, category (ITIL category ID), location (location ID), entity (entity ID), request_type, status (code, e.g. 4 = pending), resolution_date (due date, YYYY-MM-DD HH:MM:SS), sla_ttr / sla_tto (SLA IDs). The v1 names itilcategories_id, locations_id, entities_id, requesttypes_id, time_to_resolve, slas_id_ttr / slas_id_tto, solvedate and closedate are accepted and converted. type and request_type exist on tickets only. People: _users_id_requester, _users_id_assign, _users_id_observer, _groups_id_assign, _groups_id_observer (one ID or a list), added through the team after the write; any that GLPI refused are listed in actors_not_set. |

---

## Timeline (6 tools)

API path: `/Assistance/{Ticket|Change|Problem}/{id}/Timeline`

All timeline tools accept `itemtype` (`Ticket`, `Change`, or `Problem`) and `itemId`.

| Tool | Description |
|------|-------------|
| `glpi_v2_list_timeline` | Timeline entries (followups, solutions, tasks, validations) of a Ticket, Change or Problem, oldest first. Paged with start/limit over the whole timeline (the API sends every entry; the page is cut here) and `total` gives the number of entries; for the latest entries start at total - limit. Validation and solution statuses carry status_name, task states state_name. |
| `glpi_v2_add_followup` | Add a followup to a Ticket, Change or Problem. Fields: content, is_private, request_type (request type ID) and followup_template (followup template ID: its text, privacy and request source are used for what is not sent; a template with variables needs content). The v1 names requesttypes_id and itilfollowuptemplates_id are accepted and converted. API v2 cannot set Pending or answer a solution from a followup: those are refused, not dropped. |
| `glpi_v2_add_solution` | Add a solution to a Ticket, Change or Problem. Fields: content (solution text), type (solution type ID, glpi_v2_list_solution_types) and solution_template (solution template ID, glpi_v2_list_solution_templates: its text and type are used for what is not sent; a template with variables needs content). The v1 names solutiontypes_id and solutiontemplates_id are accepted and converted. GLPI refuses a second solution while one is pending approval. |
| `glpi_v2_add_task` | Add a task to a Ticket, Change or Problem. Fields: content, state (0 information, 1 to do, 2 done), duration (seconds), user_tech (technician user ID), group_tech (group ID), category (task category ID), is_private, planned_begin / planned_end and task_template (task template ID: its text, category, duration, state, technician and group are used for what is not sent; a template with variables needs content). The v1 names actiontime, users_id_tech, groups_id_tech, taskcategories_id, begin, end and tasktemplates_id are accepted and converted. API v2 cannot set Pending from a task: that is refused, not dropped. |
| `glpi_v2_add_validation` | Request validation (approval) for a Ticket or Change. |
| `glpi_v2_update_validation` | Approve or refuse a validation request. |

---

## Team Members (3 tools)

API path: `/Assistance/{Ticket|Change|Problem}/{id}/TeamMember`

All team member tools accept `itemtype` (`Ticket`, `Change`, or `Problem`) and `itemId`.

| Tool | Description |
|------|-------------|
| `glpi_v2_list_team_members` | List all team members (requester, assigned, observer, etc.) of an ITIL item. |
| `glpi_v2_add_team_member` | Add a user, group or supplier as a team member (requester, assigned or observer) to an ITIL item. A member already on the item with that role is reported as already_member, not as an error. Creating a ticket without a requester already makes the connected user its requester. |
| `glpi_v2_remove_team_member` | Remove a user, group or supplier from the team of an ITIL item, in one role (requester, assigned or observer), as listed by glpi_v2_list_team_members. |

---

## Users (5 tools)

API path: `/Administration/User`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_users` | List users via /Administration/User. Supports RSQL filter, pagination and sorting. The login is `username` (not `name`); names are `firstname` and `realname`, e-mails `emails.email` (e.g. filter: realname=like=*silva*). |
| `glpi_v2_get_user` | Retrieve a single user by ID. |
| `glpi_v2_get_me` | Retrieve the currently authenticated user's profile (who "me" is: id, login, names). |
| `glpi_v2_create_user` | Create a new user. |
| `glpi_v2_update_user` | Update an existing user by ID. |

---

## Groups (3 tools)

API path: `/Administration/Group`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_groups` | List groups via /Administration/Group. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_get_group` | Retrieve a single group by ID. |
| `glpi_v2_create_group` | Create a new group. |

---

## Knowledgebase (6 tools)

API paths: `/Knowledgebase/Article`, `/Knowledgebase/Category`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_kb_articles` | List knowledge base articles. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_get_kb_article` | Retrieve a single knowledge base article by ID. |
| `glpi_v2_create_kb_article` | Create a new knowledge base article. |
| `glpi_v2_update_kb_article` | Update an existing knowledge base article by ID. |
| `glpi_v2_list_kb_categories` | List knowledge base categories. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_get_kb_category` | Retrieve a single knowledge base category by ID. |

---

## Dropdowns (6 tools)

API path: `/Dropdowns/{type}`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_itil_categories` | List ITIL categories (ticket classification). Supports RSQL filter, pagination and sorting. |
| `glpi_v2_get_itil_category` | Retrieve a single ITIL category by ID. |
| `glpi_v2_list_locations` | List locations dropdown. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_list_request_types` | List request types dropdown. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_list_solution_types` | List solution types, to pass as type when adding a solution. Supports RSQL filter, pagination and sorting. Needs API 2.2 or later. |
| `glpi_v2_list_solution_templates` | List solution templates (predefined solution text and type), to pass as solution_template when adding a solution. Supports RSQL filter, pagination and sorting. Needs API 2.2 or later. |

---

## Documents (4 tools)

API path: `/Management/Document`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_documents` | List documents via /Management/Document. Supports RSQL filter, pagination and sorting. |
| `glpi_v2_get_document` | Retrieve document metadata by ID. |
| `glpi_v2_create_document` | Create a new document record (metadata only — file upload requires multipart). |
| `glpi_v2_download_document` | Download a document by ID. Returns filename, mime and size, and the content: as text for text files (encoding utf8), as base64 otherwise. A file too large for one answer comes without content (truncated: true). |

---

## Assets (9 tools)

API path: `/Assets/{itemtype}`. History, linked ITIL items, software names and the items of a ticket come from the
routes the free NexTool MCP Connect module adds under `/Nextool/mcpconnect` (GLPI's API v2 has none of them).

| Tool | Description |
|------|-------------|
| `glpi_v2_list_assets` | Read-only. List assets of one type (Computer, Monitor, Printer, NetworkEquipment, Peripheral, Phone, Software, Rack, Enclosure) visible to the connected user. Supports RSQL filter (e.g. name=like=*srv*), pagination and sorting. |
| `glpi_v2_get_asset` | Read-only. One asset by type and ID: name, serial, inventory number, status, location, user, group, model, manufacturer and dates. |
| `glpi_v2_list_asset_history` | Read-only. What changed on one asset and when: GLPI's History tab, newest first, with date, user, field, action and the old and new values (cut to 500 characters), plus the total. GLPI's API v2 has no history of its own: this needs the NexTool MCP Connect module on the GLPI, and the History right of the profile (without it the answer says so). For the changes, problems and tickets linked to the asset use glpi_v2_list_asset_itil. |
| `glpi_v2_list_asset_itil` | Read-only. Changes, problems and tickets linked to one asset, newest first: type, ID, title, status and dates, only the items the connected user may see; a type the profile cannot read at all is listed in not_allowed. Filter with kind. Needs the NexTool MCP Connect module on the GLPI (API v2 has no such route of its own). For what changed on the asset itself use glpi_v2_list_asset_history. |
| `glpi_v2_search_assets` | Read-only. Find assets across the asset types at once (with no criterion, the first assets of each type): by a text that matches the name, serial, inventory number or alternate user name (e.g. a tag read from a label, 'DESK-0342'), by serial, by inventory number, and/or by user_id for the assets in someone's use ('my computer', 'what does John have'). Each row has asset_type, id, name, serial, inventory_number, user, location and status. total counts every match; not_allowed lists the types the profile cannot read, so nothing was searched there. Narrow with asset_types. Open one with glpi_v2_get_asset_details; see the assets of a ticket with glpi_v2_list_ticket_items. |
| `glpi_v2_get_asset_details` | Read-only. One asset with what GLPI inventoried on it, by section: operating_system, components (processors, memory, drives... by type), volumes (disks), remote_management (AnyDesk, TeamViewer...) by default; ask for software, antivirus, virtual_machines, peripherals (monitors, printers... connected to it), contracts or infocom (purchase, warranty) when the user wants them. A section the asset type does not have is left out; one the profile cannot read is named in not_allowed. Software names need the NexTool MCP Connect module on the GLPI; without it the versions alone come, with a note. For the record only use glpi_v2_get_asset; for its history glpi_v2_list_asset_history; for its tickets glpi_v2_list_asset_itil. |
| `glpi_v2_list_ticket_items` | Read-only. The assets and other items linked to one ticket (GLPI's Items tab): link_id, itemtype, items_id, name, serial and inventory number (otherserial). Items the connected user cannot see are only counted in hidden. GLPI's API v2 has no such route: this needs the NexTool MCP Connect module on the GLPI. link_id identifies the link for unlinking; link an item with glpi_v2_add_ticket_item. |
| `glpi_v2_add_ticket_item` | Link an asset (or another item GLPI allows on tickets) to a ticket, as in the ticket's Items tab. Find the asset first with glpi_v2_search_assets. An item already on the ticket is answered with already_linked: true. GLPI refuses it on a closed ticket or without the right to change the ticket's items. Needs the NexTool MCP Connect module on the GLPI. |
| `glpi_v2_remove_ticket_item` | Remove one item from a ticket by its link ID (link_id from glpi_v2_list_ticket_items). Only the link goes: the asset itself is not touched. Needs the NexTool MCP Connect module on the GLPI. |

---

## Rules (4 tools)

API path: `/Rule/Collection`

| Tool | Description |
|------|-------------|
| `glpi_v2_list_rule_collections` | List the available rule collections (e.g. Ticket, Change, MailCollector, Asset): pass the name as listed, without the Rule prefix. |
| `glpi_v2_list_rules` | List rules within a specific collection. |
| `glpi_v2_get_rule` | Retrieve a single rule by collection and ID. |
| `glpi_v2_create_rule` | Create a new rule within a collection. |

---

## Session & Health (4 tools)

| Tool | Description |
|------|-------------|
| `glpi_v2_get_session` | Get current session information (active profile, entity, etc.). |
| `glpi_v2_get_active_profile` | Which of the user's GLPI profiles this connection acts with, its source (temporary switch, connection profile, default) and the user's profiles with `allowed`. Needs the NexTool MCP Connect module. |
| `glpi_v2_change_active_profile` | Switch profile and/or entity for the next calls (temporary: 1 hour without use; `profile_id: 0` goes back). Only profiles the GLPI administrator allows for AI assistants. Needs the NexTool MCP Connect module. |
| `glpi_v2_health_check` | Check GLPI instance status and API availability. |

### NexTool module routes (GLPI 11+, NexTool plugin)

The routes NexTool modules add under `/Nextool/<module>/`, worked from the catalogue the NexTool base serves at
`/Nextool/Contract` (routes the user can call now, with `effect` read/write, `right_kind` use/admin, parameters and
`pii_fields`). Writes are looked up in the catalogue first: unknown route, wrong method, a route the user cannot call
or the wrong kind of right is refused before anything reaches GLPI. Calls go to API 2.3 or later.

The NexTool base itself is listed as module `nextool` (NexTool plugin with module management over the API): `GET /Nextool/nextool/Module[/{key}]` reads the state of the modules (installed, enabled, versions, update, license) with `glpi_v2_get_nextool_data`, and `POST /Nextool/nextool/Module/{key}/Enable|Disable` are module configuration (`right_kind: admin`), so they go through `glpi_v2_run_nextool_admin_action`.

| Tool | Description |
|------|-------------|
| `glpi_v2_list_nextool_routes` | Without `module`: a summary per module (path, methods, effect, right_kind). With `module`: each route's description, parameters (`in` = path, query or body) and personal-data fields. `include_unavailable` adds routes the user cannot call now. |
| `glpi_v2_get_nextool_data` | GET on a module route (`path` with the values in place of `{placeholders}`, `query` by name). Also module metrics: `/Nextool/Metric/Catalog`, `/Nextool/Metric/<module>/<metric>`. |
| `glpi_v2_run_nextool_action` | POST/PUT/PATCH on an everyday route (`right_kind: use`): start a workflow flow, sign a service order, create the Azure DevOps card of a ticket... In `core`. |
| `glpi_v2_delete_nextool_item` | DELETE on an everyday route. Destructive: needs `GLPI_ALLOW_DELETE` and a `reason`. In `nextool`. |
| `glpi_v2_run_nextool_admin_action` | POST/PUT/PATCH on a module configuration route (`right_kind: admin`). Only in `admin`. |
| `glpi_v2_delete_nextool_admin_item` | DELETE on a module configuration route. Destructive; only in `admin`. |

---

## Common Parameters

### List Parameters

All `list_*` tools accept these optional parameters:

| Parameter | Type | Description |
|-----------|------|-------------|
| `filter` | string | RSQL filter expression (e.g. `name=like=Client`, `status==2`) |
| `start` | number | Offset for pagination (default: 0) |
| `limit` | number | Maximum items to return (default: 100) |
| `sort` | string | Sort expression (e.g. `name:asc`, `date_creation:desc`) |

### RSQL Filter Syntax

The v2 API uses RSQL for filtering. Common operators:

| Operator | Meaning | Example |
|----------|---------|---------|
| `==` | Equal | `status==2` |
| `!=` | Not equal | `status!=6` |
| `=like=` | Contains (like) | `name=like=server` |
| `=gt=` | Greater than | `id=gt=100` |
| `=lt=` | Less than | `priority=lt=3` |
| `=ge=` | Greater or equal | `date_creation=ge=2025-01-01` |
| `=le=` | Less or equal | `date_mod=le=2025-12-31` |
| `;` | AND | `status==2;priority=gt=3` |
| `,` | OR | `status==2,status==3` |

### ITIL Item Types

Timeline and Team Member tools accept `itemtype` which must be one of:
- `Ticket`
- `Change`
- `Problem`

### Team Member Types

When adding a team member, the `type` field determines their role:
- `1` — Requester
- `2` — Assigned
- `3` — Observer

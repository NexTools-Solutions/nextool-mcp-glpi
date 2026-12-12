# MCP GLPI — Tools Reference

**Version:** 3.13.0 | **Tools:** 129 (68 read / 49 write / 12 destructive) | **Resources:** 4 | **Prompts:** 4
**Last updated:** 2026-12-11 – tables generated from the running server (`tools/list`), not by hand. Regenerate from `tools/list` at each release.

Every tool is prefixed with `glpi_`. The **Kind** column is the MCP annotation the server
publishes (`readOnlyHint` / `destructiveHint`) and also what the write policy enforces.

---

## Safety

| Env var | Default | Effect |
|---------|---------|--------|
| `GLPI_READ_ONLY` | `false` | `true` blocks every write and destructive tool before it reaches GLPI |
| `GLPI_ALLOW_DELETE` | `false` | Destructive tools are refused unless this is `true` |
| `GLPI_REQUIRE_DELETE_REASON` | `true` | Destructive tools require `reason` (≥10 chars) |
| `GLPI_IDEMPOTENCY_WINDOW` | `120` | Seconds in which an identical `create_`/`add_` call is replayed instead of repeated (`0` disables) |

Labels of GLPI codes (`status_name`, `type_name`, `priority_name`, `urgency_name`, `impact_name`, the actor
`type_name`, the validation `status_name`) follow the language of the GLPI session (`glpilanguage`): GLPI's own
texts in pt_BR, pt_PT, es_ES, fr_FR, it_IT, de_DE, English otherwise — the same labels the API v2 returns.
`glpi_search` (named columns) puts the label in coded columns and the code under `"<name> (id)"`
(`"Status": "Solucionado", "Status (id)": 5`).

Instances pointing at a production GLPI that nobody should change through an assistant should run
with `GLPI_READ_ONLY=true`.

## Payload and pagination

Read tools take two extra parameters:

| Parameter | Values | Default | Effect |
|-----------|--------|---------|--------|
| `fields` | `essential`, `all` | `essential` | `essential` drops GLPI's internal bookkeeping (SLA/OLA counters, delay stats, HAL links) and flattens TinyMCE richtext to plain text. `all` returns the raw payload |
| `format` | `json`, `markdown` | `json` | `markdown` renders listings as a table and one item as `key: value` lines, in the text block and in `structuredContent` (`{data: "<markdown>", format: "markdown"}`). Ticket, problem, change, asset, user, KB, followup/task and timeline listings use a compact column set (tickets: id, title, status, category, requester, technician, priority, updated; timeline: one line per entry with type, id, date, author, summary); `fields: "all"` draws every column. The JSON result keeps every field |

| Env var | Default | Effect |
|---------|---------|--------|
| `GLPI_DEFAULT_PAGE_SIZE` | `25` | Applied when no `range`/`limit` is given |
| `GLPI_MAX_PAGE_SIZE` | `100` | Hard ceiling per call; the payload carries a note when it truncates |
| `GLPI_MAX_RESPONSE_CHARS` | `50000` | Character budget of one answer; a longer listing is trimmed and the note gives the next page |
| `GLPI_LIST_TEXT_MAX_CHARS` | `300` | Texts longer than this are cut in listings (not in ticket history listings) |

## Resources

| URI | Contents |
|-----|----------|
| `glpi://entities` | Entity tree (id, name, completename, level) |
| `glpi://itil-categories` | Ticket/change/problem categories |
| `glpi://request-types` | Request sources (Helpdesk, Email, Phone…) |
| `glpi://code-maps` | Status, priority/urgency/impact, ticket type, actor type and validation status codes |

Live catalogues are cached in-process (`GLPI_RESOURCE_CACHE_TTL`, default 300000 ms).

## Prompts

| Name | Purpose |
|------|---------|
| `triage_ticket` | Read a ticket and propose category, urgency/impact and assignment |
| `investigate_recurrence` | Find comparable past tickets and judge whether a Problem is warranted |
| `requester_history` | What a technician should know before calling this person back |
| `asset_context` | Hardware profile of an asset plus its ticket history |

---

## Tools

### Tickets (5)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_tickets` | read | List GLPI tickets of the whole instance (every ticket the connected user may see), most recently updated first by default. Filter by status (e.g. status: 'open' = not solved nor closed) and choose the sort column and direction. Each row carries status_name, type_name, priority_name (in the GLPI user's language), category_name, and requesters and assigned technicians as {id, name}. For the connected user's OWN tickets ("my tickets") use glpi_list_my_tickets instead. |
| `glpi_list_my_tickets` | read | "My tickets": tickets of the connected GLPI user (or of users_id) where they are requester, assigned technician or observer. Defaults: open tickets only (not solved nor closed), most recently updated first. Each row names the people: requesters, assigned and observers as {id, name}, plus status_name and my_roles. Use this for "meus chamados", "my open tickets", "tickets assigned to me". |
| `glpi_get_ticket` | read | Retrieve a single ticket by ID. IDs come with names beside them (recipient_name, category_name, entity_name; status_name, type_name, priority_name in the GLPI user's language). Requesters, technicians and observers are not ticket fields: list them with glpi_list_ticket_users (and groups with glpi_list_ticket_groups). |
| `glpi_create_ticket` | write | Create a new ticket. Common fields: name (title), content (description), entities_id, users_id_requester, itilcategories_id, type (1=Incident, 2=Request), urgency, impact, priority. |
| `glpi_update_ticket` | write | Update an existing ticket by ID. |

### Ticket actors (12)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_ticket_users` | read | List all users linked to a ticket (requesters, observers, assigned), with each person's name (user_name) beside users_id and type_name (in the GLPI user's language). type: 1=Requester, 2=Assigned, 3=Observer. |
| `glpi_add_ticket_user` | write | Add a user to a ticket as requester, observer, or assigned. type: 1=Requester, 2=Assigned, 3=Observer. |
| `glpi_delete_ticket_user` | destructive | Remove a user-ticket link by Ticket_User ID (get the ID from glpi_list_ticket_users). |
| `glpi_list_ticket_groups` | read | List all groups linked to a ticket (requester, observer, assigned), with each group's name (group_name) beside groups_id and type_name (in the GLPI user's language). type: 1=Requester, 2=Assigned, 3=Observer. |
| `glpi_add_ticket_group` | write | Add a group to a ticket as requester, observer, or assigned. type: 1=Requester, 2=Assigned, 3=Observer. |
| `glpi_delete_ticket_group` | destructive | Remove a group-ticket link by Group_Ticket ID (get the ID from glpi_list_ticket_groups). |
| `glpi_list_itil_actors` | read | List the users, groups and suppliers of a ticket, change or problem with their role (requester, assigned, observer) and name (name); link_id identifies each link (to remove it). |
| `glpi_add_itil_actor` | write | Add a user, group or supplier to a ticket, change or problem as requester, assigned or observer (a supplier can only be assigned). E.g. assign change 12 to group 3: itemtype Change, itemId 12, actor group, actorId 3, role assigned. |
| `glpi_delete_itil_actor` | destructive | Remove a user, group or supplier link from a ticket, change or problem by its link_id (glpi_list_itil_actors). |
| `glpi_list_itil_links` | read | List the tickets, changes and problems linked to an item, with the relation between two items of the same type (linked, duplicates, child_of, parent_of, read from this item); link_itemtype and link_id identify each link (to remove it). |
| `glpi_add_itil_link` | write | Link two items: a ticket to a problem or change ("this incident is caused by problem 12"), a change to a problem, or two tickets (relation: linked, duplicates, child_of, parent_of, read from the first item; two changes or two problems need GLPI 11+). |
| `glpi_delete_itil_link` | destructive | Remove a link between a ticket, change or problem and another item, by the link_itemtype and link_id of glpi_list_itil_links. |

### Followups, solutions, tasks (17)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_change_followups` | read | List followups (comments) of a change, with the author's name (user_name). |
| `glpi_list_problem_followups` | read | List followups (comments) of a problem, with the author's name (user_name). |
| `glpi_add_followup` | write | Add a followup (comment) to a ticket. Besides the text: request source (requesttypes_id), a followup template (itilfollowuptemplates_id), putting the ticket on Pending (pending, pendingreasons_id) and the answer to a solution waiting for approval (solution_response: approve or refuse). |
| `glpi_list_followups` | read | List followups (comments) of a ticket, oldest first, with the author's name (user_name). |
| `glpi_add_solution` | write | Add a solution to a ticket (status changes to Solved). Optional solution type (solutiontypes_id) and solution template (solutiontemplates_id, which fills text and type); content is required unless a template is given. |
| `glpi_list_ticket_tasks` | read | List tasks (to-do items) for a ticket, with author, technician and group names (user_name, tech_name, tech_group_name). |
| `glpi_add_ticket_task` | write | Add a task to a ticket. Besides the text: state, duration (actiontime), technician and technician group, category, planning (begin + end, or begin + actiontime), a task template (tasktemplates_id) and putting the ticket on Pending (pending, pendingreasons_id). |
| `glpi_list_change_tasks` | read | List tasks for a change, with author, technician and group names. |
| `glpi_list_problem_tasks` | read | List tasks for a problem, with author, technician and group names. |
| `glpi_add_change_followup` | write | Add a followup (comment) to a change. Besides the text: request source (requesttypes_id), a followup template (itilfollowuptemplates_id), putting the change on Pending (pending, pendingreasons_id) and the answer to a solution waiting for approval (solution_response). |
| `glpi_add_problem_followup` | write | Add a followup (comment) to a problem. Besides the text: request source (requesttypes_id), a followup template (itilfollowuptemplates_id), putting the problem on Pending (pending, pendingreasons_id) and the answer to a solution waiting for approval (solution_response). |
| `glpi_add_change_solution` | write | Add a solution to a change (status changes to Solved). Optional solution type (solutiontypes_id) and solution template (solutiontemplates_id); content is required unless a template is given. |
| `glpi_add_problem_solution` | write | Add a solution to a problem (status changes to Solved). Optional solution type (solutiontypes_id) and solution template (solutiontemplates_id); content is required unless a template is given. |
| `glpi_list_solution_types` | read | List solution types (the 'Solution type' of a ticket, change or problem solution), to pass as solutiontypes_id when adding a solution. |
| `glpi_list_solution_templates` | read | List solution templates (predefined solution texts with their solution type), to pass as solutiontemplates_id when adding a solution. |
| `glpi_add_change_task` | write | Add a task to a change. Besides the text: state, duration (actiontime), technician and technician group, category, planning (begin + end, or begin + actiontime), a task template (tasktemplates_id) and putting the change on Pending (pending, pendingreasons_id). |
| `glpi_add_problem_task` | write | Add a task to a problem. Besides the text: state, duration (actiontime), technician and technician group, category, planning (begin + end, or begin + actiontime), a task template (tasktemplates_id) and putting the problem on Pending (pending, pendingreasons_id). |

### Timeline (1)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_timeline` | read | Followups, tasks, solutions and validations of a ticket, change or problem, merged into one chronological list (oldest first; order 'desc' for the latest first), with the people's names (user_name, tech_name, validator_name) and the solution type name. Replaces calling the four list tools separately and interleaving them by hand. |

### Validations (4)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_ticket_validations` | read | List approval/validation requests for a ticket, with requester and approver names (user_name, validator_name) and status_name in the GLPI user's language (status: 1 = not subject to approval, 2 = waiting, 3 = granted, 4 = refused). |
| `glpi_create_ticket_validation` | write | Create an approval request on a ticket for a user (users_id_validate) or, on GLPI 11 or later, a group (groups_id_validate: any member can answer). |
| `glpi_update_ticket_validation` | write | Answer an approval request: answer approve or refuse (refuse needs comment_validation, the reason). Only the approver (or a user allowed to validate for them) can answer. |
| `glpi_delete_ticket_validation` | destructive | Remove a validation request by ID. |

### Changes (4)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_changes` | read | List change management items, most recently updated first by default, with status_name and priority_name (in the GLPI user's language) and category_name. |
| `glpi_get_change` | read | Retrieve a change by ID, with names beside the IDs and status/priority labels in the GLPI user's language. |
| `glpi_create_change` | write | Create a new change. Common fields: name, content, entities_id, users_id_requester. |
| `glpi_update_change` | write | Update an existing change by ID. |

### Problems (4)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_problems` | read | List problem management items, most recently updated first by default, with status_name and priority_name (in the GLPI user's language) and category_name. |
| `glpi_get_problem` | read | Retrieve a problem by ID, with names beside the IDs and status/priority labels in the GLPI user's language. |
| `glpi_create_problem` | write | Create a new problem. Common fields: name, content, entities_id, users_id_requester. |
| `glpi_update_problem` | write | Update an existing problem by ID. |

### Search and counting (5)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_search` | read | Search GLPI items with criteria. itemtype: Ticket, User, Change, Problem, Computer, etc. Each criterion is {field, searchtype, value, link}: field = search option ID, searchtype = contains \| equals \| notequals \| lessthan \| morethan \| under, link = AND \| OR (omit on the first). Rows come keyed by the search option names in the GLPI user's language ('Título', 'ID', 'Status'...); coded columns (status, priority, urgency, impact, type, approval) hold the GLPI label and the code sits beside it as '<name> (id)' (e.g. 'Status': 'Solucionado', 'Status (id)': 5). named_columns=false returns the raw search keyed by option ID ('1', '2'...). Use glpi_list_search_options to discover the option IDs for criteria, forcedisplay and sort. |
| `glpi_search_user_by_email` | read | Find users by exact email address (returns the user items: id, login, real name, first name...). |
| `glpi_list_search_options` | read | List available search fields for an itemtype. Critical for building search criteria with glpi_search. Returns field IDs, names, and types. |
| `glpi_count_items` | read | Count matching items without transferring them — answers 'how many' in one cheap call. Use glpi_list_search_options to discover criteria field IDs. |
| `glpi_get_ticket_stats` | read | Ticket counts per built-in status (New, Processing assigned/planned, Pending, Solved, Closed), other_status_count for codes outside 1–6 and 10, and the total, without listing the tickets. Report other statuses separately and check counts_consistent before reporting an exact breakdown. For open tickets only, filter status (field 12) equals 'notold'; unfiltered counts include solved and closed tickets. Optional criteria narrow the scope, e.g. one entity: [{field: 80, searchtype: 'equals', value: <entity id>}] (Ticket search option IDs: 80 = entity, 4 = requester, 5 = technician, 7 = category; same criteria shape as glpi_search). |

### Assets and reservations (16)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_assets` | read | List assets of a given type (Computer, Monitor, Printer, NetworkEquipment, Peripheral, Phone, Software, Rack, Enclosure), with location_name, state_name and user_name beside the IDs. Use glpi_search for filtered queries. |
| `glpi_get_asset` | read | Retrieve a single asset by type and ID. For hardware detail use glpi_get_asset_details. |
| `glpi_get_asset_details` | read | Use this read-only tool to inspect one known GLPI hardware asset by type and ID. It returns the base asset record plus the devices and disks sections by default; when GLPI has inventoried them, these sections include the operating system, processors, memory and storage. Request the softwares or networkports section only when the user asks for installed software or network interfaces because those lists can be large. Use glpi_get_asset when only the base asset record is needed. For what changed on the asset (who, when, old and new value) use glpi_list_asset_history; for the changes, problems and tickets linked to it use glpi_list_asset_itil. This tool does not modify the asset. |
| `glpi_create_asset` | write | Create an asset. Common fields: name, entities_id, serial, otherserial, locations_id, states_id, manufacturers_id, users_id, comment. |
| `glpi_update_asset` | write | Update an existing asset by type and ID. |
| `glpi_list_reservation_items` | read | List items flagged as reservable (the catalogue reservations point at). |
| `glpi_list_reservations` | read | List reservations (bookings) of reservable items. |
| `glpi_get_reservation` | read | Retrieve a reservation by ID. |
| `glpi_create_reservation` | write | Book a reservable item. begin/end use 'YYYY-MM-DD HH:MM:SS'. reservationitems_id comes from glpi_list_reservation_items (not the asset ID). |
| `glpi_update_reservation` | write | Update an existing reservation by ID. |
| `glpi_list_asset_history` | read | Read-only. What changed on one asset and when: GLPI's History tab, newest first. Each entry has the date, the user who made the change, the field, the action (field update, component added, software installed, item linked...) and the old and new values, cut to 500 characters. `more` says whether older entries exist; page with start. Needs the History right of the profile: without it the answer says so instead of an empty list. For the changes, problems and tickets linked to the asset use glpi_list_asset_itil. |
| `glpi_list_asset_itil` | read | Read-only. Changes, problems and tickets linked to one asset (the Changes, Problems and Tickets tabs of the asset), newest first: type, ID, title, status and dates. Only the items the connected user may see; a type the profile cannot read at all is listed in not_allowed. Filter with kind. Use the IDs with the change, problem or ticket tools for details. For what changed on the asset itself use glpi_list_asset_history. |
| `glpi_search_assets` | read | Read-only. Find assets across the asset types at once (with no criterion, the first assets of each type): by a text that matches the name, serial, inventory number or alternate user name (e.g. a tag read from a label, 'DESK-0342'), by serial, by inventory number, and/or by user_id for the assets in someone's use ('my computer', 'what does John have'). Each row has asset_type, id, name, serial, inventory_number, user, location and status. total counts every match; not_allowed lists the types the profile cannot read, so nothing was searched there. Narrow with asset_types. Open one with glpi_get_asset_details; see the assets of a ticket with glpi_list_ticket_items. |
| `glpi_list_ticket_items` | read | Read-only. The assets and other items linked to one ticket (GLPI's Items tab): link_id, itemtype, items_id, name, serial and inventory number (otherserial). Items the connected user cannot see are not shown, only counted in hidden. link_id identifies the link for unlinking; link an item with glpi_add_ticket_item. |
| `glpi_add_ticket_item` | write | Link an asset (or another item GLPI allows on tickets) to a ticket, as in the ticket's Items tab. Find the asset first with glpi_search_assets. An item already on the ticket is answered with already_linked: true, not linked twice. GLPI refuses it on a closed ticket or without the right to change the ticket's items. |
| `glpi_delete_ticket_item` | destructive | Remove one item from a ticket by its link ID (link_id from glpi_list_ticket_items). Only the link goes: the asset itself is not touched. |

### Webhooks (8)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_webhooks` | read | List configured webhooks (event, itemtype, target URL, active flag). Requires GLPI 11 or newer. |
| `glpi_get_webhook` | read | Retrieve a webhook definition by ID, including its payload template. |
| `glpi_create_webhook` | write | Create a webhook. Common fields: name, url, itemtype (e.g. Ticket), event (new, update, delete), is_active, payload, http_method, use_cra_challenge. |
| `glpi_update_webhook` | write | Update a webhook definition by ID. |
| `glpi_set_webhook_active` | write | Turn a webhook on or off without touching the rest of its definition. |
| `glpi_delete_webhook` | destructive | Delete a webhook. Set purge to remove it permanently instead of trashing it. |
| `glpi_list_webhook_deliveries` | read | Delivery queue (QueuedWebhook): what was sent, when, and what is still pending, newest first. Filter by webhook name, or only_failed to see what has been retried. |
| `glpi_retry_webhook_delivery` | write | Queue a failed delivery for another attempt by resetting its send time and retry counter. The GLPI cron does the actual sending — there is no immediate-send endpoint. |

### Users and groups (6)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_get_user` | read | Retrieve a user by ID. |
| `glpi_list_users` | read | List all users with optional pagination and dropdown expansion. |
| `glpi_create_user` | write | Create a new GLPI user. Required: name (login). Common: realname, firstname, password, email (via _useremails array). |
| `glpi_update_user` | write | Update an existing user by ID. |
| `glpi_list_groups` | read | List GLPI groups with optional pagination. |
| `glpi_get_group` | read | Retrieve a group by ID. |

### Entities (8)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_entities` | read | List GLPI entities (organizational units) with optional pagination. |
| `glpi_get_entity` | read | Retrieve an entity by ID. |
| `glpi_create_entity` | write | Create a new entity. Fields: name (required), entities_id (parent, 0=Root), comment, address, etc. |
| `glpi_update_entity` | write | Update an existing entity by ID. |
| `glpi_delete_entity` | destructive | Permanently delete an entity by ID. WARNING: irreversible action. |
| `glpi_change_active_entities` | write | Change the active entity for the current session. Essential for multi-entity GLPI instances. Use is_recursive=true to include sub-entities. |
| `glpi_get_my_entities` | read | Get the list of entities available to the current user. |
| `glpi_get_my_profiles` | read | Get the list of profiles available to the current user. |

### Documents (9)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_documents` | read | List documents with optional pagination. |
| `glpi_get_document` | read | Retrieve a document by ID. |
| `glpi_create_document` | write | Create a document record only (metadata, no file): name, entities_id, comment, link. To upload a file use glpi_add_document. |
| `glpi_delete_document` | destructive | Delete a document by ID: GLPI moves it to the trash (restorable from GLPI); the file is kept until it is purged there. |
| `glpi_list_document_items` | read | List links between documents and items. With itemtype and items_id: the documents attached to that item (e.g. the attachments of a ticket); open one with glpi_get_document. |
| `glpi_get_document_item` | read | Retrieve a Document_Item link by ID. |
| `glpi_create_document_item` | write | Create a link between a document and an item (Ticket, KnowbaseItem, etc.). |
| `glpi_delete_document_item` | destructive | Remove a Document_Item link by ID. |
| `glpi_add_document` | write | Upload a file to GLPI as a document, optionally attached to an item (e.g. a ticket: itemtype Ticket, items_id). The file goes inline as base64 (content_base64), up to 10 MB. glpi_create_document only writes the document record, without a file. |

### Knowledge base (10)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_knowbase_items` | read | List knowledge base articles with optional pagination. |
| `glpi_get_knowbase_item` | read | Retrieve a knowledge base article by ID. |
| `glpi_create_knowbase_item` | write | Create a new knowledge base article. Fields: name, answer (HTML content), is_faq, _categories (array of knowledge base category IDs, GLPI 10 and 11) or _parents (array of parent article IDs, GLPI 12, which has no categories). |
| `glpi_update_knowbase_item` | write | Update a knowledge base article by ID. |
| `glpi_delete_knowbase_item` | destructive | Permanently delete a knowledge base article. |
| `glpi_list_knowbase_categories` | read | List knowledge base categories with optional pagination. |
| `glpi_get_knowbase_category` | read | Retrieve a knowledge base category by ID. |
| `glpi_create_knowbase_category` | write | Create a new knowledge base category. |
| `glpi_update_knowbase_category` | write | Update a knowledge base category by ID. |
| `glpi_delete_knowbase_category` | destructive | Permanently delete a knowledge base category. |

### Rules (10)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_get_rule_ticket` | read | Retrieve a ticket business rule (RuleTicket) by ID. |
| `glpi_list_rule_ticket_criteria` | read | List criteria (conditions) of a specific ticket rule (sub-items of RuleTicket). |
| `glpi_list_rule_ticket_actions` | read | List actions of a specific ticket rule (sub-items of RuleTicket). |
| `glpi_list_rule_criteria` | read | List rule criteria via GET /RuleCriteria. Optionally filter by rules_id (works for any rule type: RuleTicket, RuleChange, RuleMailCollector). |
| `glpi_list_rule_actions` | read | List rule actions via GET /RuleAction. Optionally filter by rules_id (works for any rule type: RuleTicket, RuleChange, RuleMailCollector). |
| `glpi_update_rule_action` | write | Update a rule action by ID. Fields: action_type, field, value. |
| `glpi_list_rules` | read | List all ticket business rules (RuleTicket) with optional pagination. |
| `glpi_create_rule_ticket` | write | Create a new ticket business rule. Fields: name, match (AND/OR), is_active, sub_type, ranking, etc. |
| `glpi_create_rule_criteria` | write | Create a new criteria for a rule. Fields: rules_id, criteria (field name), condition, pattern. |
| `glpi_create_rule_action` | write | Create a new action for a rule. Fields: rules_id, action_type (assign/regex_result/append_regex_result), field, value. |

### Dropdowns and session (10)

| Tool | Kind | Description |
|------|------|-------------|
| `glpi_list_itil_followup_templates` | read | List ITIL followup templates (predefined followup texts). |
| `glpi_get_itil_followup_template` | read | Retrieve a followup template by ID. |
| `glpi_create_itil_followup_template` | write | Create a new followup template. Fields: name, content (text, may use GLPI template variables), requesttypes_id (request source), is_private (0/1), pendingreasons_id (GLPI 11+), comment, entities_id, is_recursive. |
| `glpi_update_itil_followup_template` | write | Update a followup template by ID. |
| `glpi_get_full_session` | read | Get the full session info including active entity, profile, and user details. Useful for debugging and verifying the current session context. |
| `glpi_list_itil_categories` | read | List ITIL categories (ticket/change/problem classification). |
| `glpi_get_itil_category` | read | Retrieve an ITIL category by ID. |
| `glpi_list_locations` | read | List GLPI locations with optional pagination. |
| `glpi_get_location` | read | Retrieve a location by ID. |
| `glpi_change_active_profile` | write | Switch the session to another of the user's profiles (glpi_get_my_profiles lists them, with the active one). GLPI answers with the active profile's rights only, so a 403 may just mean that another profile (e.g. Technician instead of Self-Service) should be active. Applies to the following calls of this connection. |

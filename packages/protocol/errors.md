# Errors

Every refusal is JSON: `{ "error": "<for people>", "code": "<for programs>" }`, with
the HTTP status that fits. Branch on `code`, never on the wording, which may change.
`code` is absent where no client needs to tell the case apart; an unexpected failure is
`500 { "error": "internal error" }` and nothing more (details stay in the host's log).

A field longer than its route takes is `400 too_long`, its message saying by how much. A
message for an agent (a send, its draft, a fork's prompt) takes up to 131,072 characters
(`MESSAGE_MAX`, `server/http.ts`).

Each context documents its own codes beside its routes (portable, migrations, jobs,
recovery, interruptions, usage, notes, uploads, voice, spaces in [`docs/spec`](../../docs/spec/README.md): 13,
14, 15 and 17). The sessions' codes (`server/core.ts`):

| Code | Status | Means | A client should |
|---|---|---|---|
| `session_not_found` | 404 | No session by that uid or ref. | Drop it from view. |
| `not_running` | 404 | The session exists but has no window now. | Offer Resume. |
| `no_agent` | 404 | The session is a shell; this needs an agent. | Hide the action. |
| `no_conversation` | 422 | The agent hasn't reported a conversation id yet. | Try again shortly. |
| `empty_message` | 400 | Nothing to send. | — |
| `not_waiting` | 409 | It stopped waiting (answered elsewhere, or moved on). | Refresh, don't retry. |
| `prompt_changed` | 409 | It's asking something else than what you answered. | Show the new prompt. |
| `already_answered` | 409 | That prompt was just answered (here or on another device). | Don't retry. |
| `look_again` | 503 | tmux's list of windows couldn't be read just then, so ah doesn't know what's on screen. | Try again. |
| `choice_gone` | 409 | The picker row isn't on screen any more. | Refresh. |
| `not_a_yes` | 409 | Approving would pick a row that isn't a plain yes ("Yes, and don't ask again", a trust prompt's "No, exit"), or no row can be read. | Pick the row you mean. |
| `answer_first` | 409 | A prompt ah shows as a card is in front of what you asked for. | Show the prompt. |
| `answer_in_terminal` | 409 | Its terminal asks something ah has no card for; the message stays queued. | Say so, and offer its terminal. |
| `gate_first` | 409 | A sign-in, trust or setup screen is in front of the agent. | Show the gate. |
| `setup_running` | 409 | Its checkout's setup is running, for the first time or once more. | Wait for it; the session's `setup` says when it's over. |
| `setup_nowhere` | 409 | Its setup run again, and the checkout it was for isn't there any more, is another one by now, or another session's. Nothing was run, nowhere. | Show the message; `GET` there says the same (`now.why`). |
| `busy` | 409 | It's working; this needs it idle (relaunch, fork, restore without interrupt). | Offer to wait or stop. |
| `did_not_stop` | 409 | It was told to stop and didn't. | Offer Stop again. |
| `agent_gone` | 409 | Its agent isn't running in its window (it exited, its shell is left); the message stays queued. | Offer Resume: `POST /api/sessions/:uid/resume` starts it again in its window, on its conversation, where the host has `resumeInPlace`; the queued message goes in once it's back. |
| `window_not_free` | 409 | Resume of a session whose agent exited: a program is in front in its window, or somebody typed there in the same instant. No second agent was started. (Where something is half typed there, it goes on in a new window instead: the answer's `left` names the old one.) Or its setup run again, and its terminal isn't at a free prompt: the setup didn't run. Or Resume of one whose start was cut off before its project's setup ran, with something typed in its window since: nothing was typed. | Show the message: it says what to do in the window. |
| `shell_not_ready` | 409 | The line that starts its agent is longer than a terminal keeps for a shell that isn't reading yet, and the shell wasn't ready after 10 seconds. Nothing was typed or started; a relaunch leaves the running agent as it was. | Show the message; offer to try again. |
| `running` | 409 | It's running; this needs it ended. | — |
| `draft_newer` | 409 | A draft saved with `over` would go over one from another window that its writer hasn't seen. Nothing was written; the answer has it (`draft`). | Keep both: show one, the other beside it. Then save over that one. |
| `queue_item_gone` | 404 | That queued message was sent or removed already, or can't be put back any more. | Refresh the queue. |
| `snapshot_not_found` | 404 | No snapshot by that turn. | Refresh the list. |
| `message_in_flight` | 409 | A message went in since a relaunch was checked; nothing changed. | Try again after its turn. |
| `subagent_read_only` | 409 | A subagent its parent agent runs: nothing reaches it on its own (`docs/spec/16-subagents.md`). | Send to the parent instead. |
| `subagent_running` | 409 | A spawned thread whose tree still runs: it can't go on as a session of its own yet. | Wait for the parent to stop. |
| `no_subagents` | 404 | This session's agent has no subagents ah can read. | Hide the Subagents entry. |
| `person_only` | 403 | Only a person signed in (a browser or the app) decides this: a question put to the owner, a go-ahead, a yes that lasts, a mode that asks nothing, an agent's own arguments, words left unsent in its box, changing what they've written there, what lands on the trunk, a layer marked reviewed, what a job of theirs does, a Space's rules. | Show the message; it says where to do it. |
| `guardrail_blocked` | 403 | A destructive command or sign-in gate, approved by anyone but a person signed in. | Forward the prompt to the user. |
| `self_control_denied` | 403 | A session tried to answer its own prompt, change its own permission mode, modify its own supervision, or decide a user decision. | Forward to the user or supervisor. |
| `upward_control_denied` | 403 | Unidirectional hierarchy (`CoS > session`): a session tried to control its supervisor/ancestor or a chief session. | Communicate up via `ah mail send` (non-directive) or safe live `ah send`. |
| `lateral_control_denied` | 403 | A supervised session tried to directly drive or message a sibling or peer outside its subtree. | Communicate up to its supervisor or broadcast via `ah mail broadcast`. |
| `not_managed_by_caller` | 403 | The target session is supervised by a different session than the caller, or outside the caller's subtree. | Ask its supervising session instead. |
| `supervision_cycle` | 400 | Setting `managedBy` would create a self-loop or cycle in the supervision tree. | Pick an acyclic supervisor. |
| `invalid_session_token` | 403 | `X-AH-Session` named a launched session without a matching `X-AH-Session-Token`. | Include the session's `AH_SESSION_TOKEN` header. |
| `invalid_name` | 400 | A session's name with a line break, or one that reads as Agent House's, yours, nobody's or a session's id ("Agent House", "ah", "You", "Me", "User", "Owner", "Sender unknown", "session 19e31447", or letters that look the same). | Show the message; ask for another name. |
| `invalid_space_name` | 400 | Space name is empty, too long, or contains path separators (`/` or `..`). | Use a plain Space name (1–64 chars, no `/`). |
| `space_not_found` | 404 | A session was put in (or started in) a Space this host doesn't have (`docs/spec/17-spaces.md`). | Refresh the Spaces list; offer the ones there are. |

Hosts of this House (`/api/hosts`, `docs/spec/20-one-house.md`):

| Code | Status | Means | A client should |
|---|---|---|---|
| `host_not_found` | 404 | No host by that id (or it was revoked). | Refresh the hosts. |
| `host_is_hub` | 400 | The hub itself can't be renamed, drained or revoked here. | Don't offer it. |
| `host_not_hub` | 409 | This machine is itself a host of another House. | Do it on its hub. |
| `host_name_taken` | 409 | Another host has that name. | Ask for another. |
| `host_unavailable` | 503 | It isn't connected, and wasn't asked. What runs there may still be running. | Show it as unavailable; try again once it's back. |
| `host_lost` | 504 | It was asked and the answer never came: it may have done it. | Refresh once it's back; don't repeat blindly. |
| `hub_unavailable` | 503 | On a joined host: a session asked its hub for something while it couldn't be reached. Nothing was done. | Only agents see it; try again later. |
| `host_draining` | 409 | It takes no new sessions. | Say so; offer another host. |
| `not_on_host` | 400 | That host said it doesn't have the agent, model, mode or effort asked for. It wasn't asked, and nothing was started. | Show the message: it names the machine, what it lacks and what to do. Offer that host's `presets`. |
| `outside_roots` | 403 | The folder isn't one sessions may start in on that host. | Show the host's `roots`. |
| `placement_unsupported` | 400 | A constraint on where it runs that this ah can't keep (`requires`, `source`). Nothing was started. | Leave it out, or pick a host. |
| `never_started` | 503 | Nothing was started: it was lost on the way, or ah stopped before its agent ran, or is stopping now. | Start it again, as a new request. |
| `launch_uncertain` | 504 | The host was asked to start it and the answer was lost. ah settles it when the host is back, and never starts it again. | Ask again with the same `requestId`. |
| `request_reused` | 409 | That `requestId` was used for a different session. | Make a new one. |
| `invalid_task` | 400 | The task id in `taskId` is malformed, `startEarly` is not a boolean, or `startEarly: true` was sent without `taskId`. | Send a task id from the task list and a boolean for `startEarly` if needed. |
| `task_with_new_folder` | 400 | A start asked to create a folder and assign a task. Nothing was made. | Choose an existing folder for the session. |
| `task_not_found` | 404 | No task by that id. | Refresh the tasks. |
| `task_space_mismatch` | 409 | The task and the new session are in different Spaces. | Start the session in the task's Space. |
| `task_closed` | 409 | The task is done or cancelled. | Choose an open task. |
| `task_already_assigned` | 409 | A live session has the task or a launch has reserved it. | Use the existing session, wait for the launch to settle, or change the assignee by hand. |
| `task_waiting` | 409 | One or more direct predecessors are missing or have a status other than `done`. The reply names what is blocking the launch. | Retry with the same `requestId` once the task is ready, or ask to start early with `startEarly: true`. |
| `session_busy` | 409 | It's working, waiting for an answer, or has messages queued, so it can't be moved. | Say so; move it once it's idle. |
| `session_moving` | 409 | It's being moved to another machine. Nothing was done. | Try again in a moment. |
| `same_host` | 400 | It already runs there. | Refresh. |
| `needs_confirmation` | 409 | Moving it has something to know first, or something new turned up on the way (`moveAccepted`): it runs where it was. | Show the answer's `requirements` (or the preview's); send `acceptWarnings`, with the `state` of each one shown in `accepted`. |
| `move_failed` | 502, 504 | It wasn't moved; the message says whether it runs where it was. | Show the message. |
| `prepare_failed` | 502 | With `prepare`: the other machine couldn't make the folder it proposed (a clone it couldn't reach, say). Nothing was moved, and nothing it made stays. | Show the message; name a folder instead. |
| `nothing_to_prepare` | 409 | With `prepare`: what the plan proposed isn't needed any more (the folder is there now). | Ask for the preview again. |
| `work_too_large` | 413 | With `bring`: its unfinished work is larger than that machine takes. Nothing was moved. | Show the message; move without `bring`. |
| `disk_full` | 507 | With `bring`: a machine has no room left for its work. It runs where it was. | Show the message; make room there. |
| `commits_failed` | 409 | Its commits couldn't go with it: they build on ones that machine and its origin don't have. It runs where it was. | Show the message. |
| `work_new_files`, `work_secret`, `work_secret_committed`, `work_branches`, `work_moving` | 409 | With `bring`: something turned up or changed after the list was shown. It runs where it was. | Ask for the preview again, and show the new list. |
| `work_refused`, `work_differs`, `work_not_empty`, `work_no_checkout` | 409 | With `bring`: what arrived there isn't what was sent, or can't be put in place. It runs where it was. | Show the message. |
| `unsupported_on_host` | 501 | It can't be done yet for a session on another host. | Hide it, with the reason. |
| `already_a_hub` | 409 | `ah join` on a machine whose state directory has an ah of its own. | Join from another state directory. |

Merging in Review (`POST /api/review/stacks/:id/merge` and `…/layers/:pr/merge`, feature
`reviewMergePlan`, `docs/spec/12-review.md`):

| Code | Status | Means | A client should |
|---|---|---|---|
| `stack_changed` | 409 | What would land now isn't what was confirmed (`plan`): a pull request joined, left, moved or has a new commit. Nothing was marked or merged. | Read the stack again, show the new list and ask again; never resend by itself. |

Marking a layer in Review (`POST /api/review/stacks/:id/layers/:pr/approve`, `/accept` and
`/github-review`, feature `reviewShownCommit`, `docs/spec/12-review.md`):

| Code | Status | Means | A client should |
|---|---|---|---|
| `layer_moved_on` | 409 | It was about another commit than the layer's newest (`head`, beside the message). Nothing was marked, settled or posted. | Read the stack again, stay on the commit shown and say there's a new push; never send it again for the new one by itself. |
| `commit_not_named` | 409 | An approval that doesn't say which commit was read. Nothing was marked or posted. | Send the `head` it showed; an app too old to asks to be updated. |
| `revision_not_found` | 404 | A diff asked for, a comment written or words sent at a commit (or from a revision) this layer never had here. Nothing was stored or sent. | Read the stack again. |
| `file_not_in_diff` | 404 | A diff asked for one file (`path`, feature `reviewDiffFiles`) it doesn't change. | Read the diff again. |

Updating the host from GitHub (`POST /api/system/update`, feature `serverUpdate`,
`server/update.ts`):

| Code | Status | Means | A client should |
|---|---|---|---|
| `not_main` | 409 | The host's checkout is on another branch or a detached commit. | Say so; the owner switches it back on the host. |
| `local_changes` | 409 | Tracked files in the host's checkout differ from its commit. | Say so; the owner commits or discards them. |
| `diverged` | 409 | The checkout has commits GitHub's main doesn't. | Say so; nothing moves. |
| `no_matching_server` | 409 | GitHub's main doesn't announce what the client `requires` (or its API differs). | Say the host can't serve this app yet; keep the app's fallbacks. |
| `fetch_failed` | 502 | GitHub couldn't be reached. | Offer to try again. |
| `not_a_checkout` | 409 | ah isn't running from a git checkout. | Hide the update. |
| `build_failed` | 500 | The new server didn't build; the checkout went back to what runs. `error` is the build's log. | Show the log; nothing restarted. |
| `owner_only` | 403 | Only you do this, not a session: a House update (`house: true`, feature `houseUpdate`), bringing what looks like a secret with a move (`bring`, `moveWork`: signed in, so not the CLI or an API token either), or the copies at `/api/kept`. | Not offered to sessions. |

What a joined host answers its hub's House update with (`server/houseUpdate.ts`), shown on its
row in Version as `hosts[].update.code`:

| Code | Means |
|---|---|
| `updates_refused` | The host's own config says `"updatesFromHub": false`: it's updated there by hand. |
| `not_on_main` | The hub's commit isn't on `main` as that host fetches it from its own GitHub. |
| `newer` | That host is already past the hub's commit on `main`: an update never goes back. |
| `unsupported_on_host` | Its ah is from before House updates: `ah update` there once. |
| `rolled_back`, `rollback_failed`, `interrupted` | Its new server didn't start and its watchdog went back (or couldn't, or was cut off); `reason` says why. |

Trusted folders (`server/trusted.ts`): `404 not_trusted` (you haven't trusted that folder on this
machine: refresh the list), `400 invalid_path` (not a whole path).

Briefing (`GET /api/briefing`): `400 invalid_range` means `from` and `to` were not nonnegative epoch seconds in increasing order, at most 90,000 seconds apart. Clients send the selected local day’s two midnights (end exclusive), including daylight saving changes.

Old attachments (`GET /api/fs/file`, `GET /api/fs/media`): `404 upload_removed` means the upload is missing and its dated filename is older than the host's active automatic attachment removal window (`error` is e.g. `"Removed after a month"`).

## Outside agents

| Code | HTTP | Meaning |
|---|---|---|
| `name_registered` | 409 | Use the registered key. An unsigned claim cannot use this name. |
| `agent_unregistered` | 403 | Claimed senders are closed here: register and be approved, or ask as a named session or a signed-in person. |
| `agent_unauthorized` | 401 | Registration or request credentials were rejected. |
| `agent_clock` | 401 | The signed time is outside five minutes. Compare `serverTime` in seconds. |
| `agent_limit` | 429 | Wait before trying again. |
| `invalid_registration` | 400 | Check profile fields and selected Space IDs. |
| `external_changed` | 409 | Refresh the registry before acting again. |
| `external_missing` | 404 | No such accessible message or thread. |
| `external_id_conflict` | 409 | The request ID was already used for different bytes or a different reply. |
| `external_message` | 400 | Invalid message, target syntax or inbox cursor. |
| `external_target` | 403 | The target cannot receive messages from this agent. |

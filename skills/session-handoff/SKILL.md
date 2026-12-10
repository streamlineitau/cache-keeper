---
name: session-handoff
description: Handoff brief for a fresh chat, saved by the Cache-Keeper mod. Use when the person asks to hand this chat off or write a handoff, or to carry on from a handoff file.
---

# Session handoff

A handoff is a brief a fresh chat reads in place of this conversation. Write one when the person asks for it.

## Writing a handoff

1. Gather the facts from this conversation and the work itself: what was asked, what is finished, what is half done, what was decided and why, what went wrong and how it was fixed, what comes next, and the exact files, commands and places involved. Where the conversation leaves the current state unclear, read the file or run `git status` and `git log -5 --oneline`.
2. Write the brief in markdown, under 800 words, with these headings, each on a line of its own, in this order:
   - `## Goal`: what the person wants and why, in their own words where they gave them.
   - `## Done so far`: finished, checked work, a line each.
   - `## Current state`: what is half done, uncommitted or still running.
   - `## Decisions and why`: each choice and its reason, with the approaches tried and dropped.
   - `## Open problems and gotchas`: what is unresolved, and what tripped this chat up that would trip the next one.
   - `## Next steps`: in order, the first concrete enough to start on.
   - `## Files, commands and places that matter`: exact paths, commands, branches and addresses.

   Facts only, with exact names. Where a key, token or password matters, name where it is kept (the file, the variable's name, the password manager), never its value.
3. Call `mcp__cache-keeper__save_handoff` with the brief as `brief`. When its schema isn't loaded, load it first with ToolSearch, query `select:mcp__cache-keeper__save_handoff`. The tool names the file, saves it without writing over another, and links this chat's previous handoff.
   - An answer starting "Not saved:" says what to fix (a missing heading, a line that looks like a key): fix that and call the tool again.
   - When the tool isn't there (Cache-Keeper is off or not loaded), put the brief in your reply for the person to paste into a new chat, and say it wasn't saved.
4. Pass on the path the tool answered and the line it gives for starting the new chat.

Done when the tool has answered "Saved to <path>" and you have passed that on, or when the brief is in your reply because nothing could save it.

## Carrying on from a handoff

1. Read the handoff file. Read the earlier handoff it names only for something this one leaves out.
2. Check what has changed since it was written, by its date: `git log --since="<its date>" --oneline` and the files it names. Tell the person what differs before acting on it.
3. Start on its first next step, unless the person says otherwise.

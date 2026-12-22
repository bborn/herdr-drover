# Drover

A Herdr layout for running many agents at once. Unnamed tabs are called by the title
the agent set (Claude's "✳ Fix the login redirect" reads "Fix the login redirect"),
the sidebar holds your spaces above an agent list grouped by what needs you (drag an agent onto another space to move it there, or onto "New space" to give it its own), and a
handful of keys make tabs behave the way they do in a browser.

![Drover](preview.png)

## Install

Ask your agent in Herdr: "add the layout github.com/bborn/herdr-drover". It will
read [RECIPE.md](RECIPE.md), copy `layouts/` and `mods/` into your Herdr folder,
merge `keys.json` into yours, and switch to it. Your own layout stays as it was, and
`ctrl-shift-l` switches back.

To do it by hand, copy `layouts/drover.json` to `~/.config/herdr-app/layouts/`, the
`mods/drover-*` folders to `~/.config/herdr-app/mods/`, merge the sections of
`keys.json` into `~/.config/herdr-app/keys.json`, then run
`herdr-app do layout.switch '{"name":"drover"}'`.

## Keys (macOS)

| Key | What it does |
|---|---|
| ⌘P | Search every terminal and your past Claude Code sessions |
| ⌘⇧M | Mention another terminal in the chat you're typing in |
| ⌘⌃P | Herdr's "Go to…" picker, moved from ⌘P |
| ⌘T | New tab in the space's own folder |
| ⌘W | Close the tab, after asking. Its terminals keep running for a while so you can bring it back |
| ⌘⇧T | Reopen the last closed tab, with its agents still running |
| ⌘⌥P | Pin or unpin the tab's agent at the top of the agent list |
| ⌘\\ | Put the keyboard back in the tab's terminal |
| ⌘⇧\\ | Filter the agent list: `[space]`, `is:blocked`, `@machine` or any text |
| ⌘⇧B | Show or hide the spaces list |
| ⌃⌘← / ⌃⌘→ | Make the focused pane smaller or larger, one step at a time: 1/4, 1/3, 1/2, 2/3, 3/4 of its split |
| ⌃⌘= | Make every pane in the tab the same size |

The keys are for macOS only. On Linux or Windows, change `cmd` to `ctrl` and pick
keys that don't clash with your terminal.

## Highlight text in a terminal

Select text in any terminal and a small bar appears at the pointer with two actions:

- **Ask in side chat** splits the pane and starts an agent beside it (Codex if you
  highlighted in Codex, otherwise Claude), in the same folder, with the highlighted text
  already in its input as a quote. You type the question and send it.
- **Quote** puts the text in the input of the terminal you highlighted in, as a `> ` block,
  ready for your reply.

This also works in a program that takes the mouse, such as Claude Code with `"tui": "fullscreen"`:
drag as usual, and the text it copies is used. Holding Shift while dragging makes Herdr do the
selection instead. Nothing is sent for you. The bar closes when the selection goes. For a selection made or
extended with the keyboard, bind `drover-selection.open` (the bar), `drover-selection.quote` or
`drover-selection.side-chat` in `keys.json`.

## Search everything

Press ⌘P and type. You'll see the terminals that match by tab, space, folder or branch name,
or by the text on screen and in the scrollback, followed by past Claude Code sessions where
you or Claude said it. Enter goes to the terminal, or resumes the session in a new tab. A
session that's still open in a terminal will be opened a second time, so pick the terminal for
those.

Sessions are searched in your own messages and Claude's replies (tool output is left out), and
words shorter than 3 letters are skipped there. A program in fullscreen mode has no scrollback,
so only its screen is searched.

## Mention another terminal

Press ⌘⇧M in a chat, pick a terminal and a line like this is added to your input, unsent:

```
[Herdr terminal t7 "web-app / tests" (Codex, ~/code/web-app). Read its screen: hc read t7. Message it: hc send t7 "..." (it will see who sent it).]
```

The agent you send it to can then read that terminal or message it with `hc`. It works in any
agent that can run shell commands. The line is pasted through the clipboard and stays there.

## On your phone

To check on your agents away from your desk, see [afkterm](https://github.com/bborn/afkterm).
You can see your Herdr spaces and tabs on your phone over Tailscale and type into any terminal.
Claude sessions are shown as a chat, and you can answer Claude's questions and permission prompts with buttons.

## Before you install

Some of these mods run programs on your machine:

- `drover-spaces` runs `git status` and `git rev-parse` in each space's folder to
  show its branch, on whichever machine the space is on, and watches the repo's
  folder so the branch stays current. It also runs `hc machine` commands to list
  your machines and to reconnect one when you ask it to.
- `drover-agents` runs `python3` on its own `claude-subagents.py` every 5 seconds to list
  Claude Code's subagents under their agent. It calls `hc get` for each Claude agent's pid,
  reads `sessions/<pid>.json`, the session's `subagents/*.meta.json` and transcript under
  your Claude config folders (read only), and keeps a small cache in
  `~/.cache/herdr-claude-subagents.json`.
  Clicking a subagent starts `hc run --bg --no-notify --parent <agent>` with its
  `claude-subagent-view.py`, which follows that subagent's transcript, and shows it in the
  agent's pane.
- `drover-close-tab` runs `mkdir`, `sh` and its own `reap.sh`, which calls
  `herdr-app ls` and `herdr-app do terminal.kill` to end a closed tab's terminals
  once the reopen window has passed.
- `drover-selection` runs `herdr-app do pane.split` to start the side chat and `hc get` to
  see when it's ready. Quote and side chat paste through the clipboard, and put your
  previous clipboard text back afterwards.
- `drover-reopen-tab` runs `~/.local/bin/herdr-app do` and `rm`.
- `drover-search` reads every terminal's text when you open it. It runs `python3` (its own
  `index.py`), which reads your Claude Code transcripts in `~/.claude/projects` and keeps a
  copy of the conversation text in `~/.cache/drover-search/index.db`, and `sqlite3` to search
  it. Delete that folder to remove the index.
- `drover-mention` reads terminals' text the same way, to match what you type.

Closed tabs are remembered in `data/tab-undo/` inside your Herdr folder. None of
the mods make web requests.

## Try it without installing

`scripts/demo.sh` opens a second Herdr window with Drover and a few demo agents. It
has its own Herdr folder and its own herdr-core session, so your spaces and
terminals aren't affected. `scripts/demo.sh stop` closes it and deletes its folder.

## Changing it

The spaces list and agent list can give each space a fixed logo and color: fill in
`ICONS` and `SPACE_COLORS` near the top of `mods/drover-spaces/main.js`, and the
same tables in `mods/drover-agents/main.js`.

## License

Apache-2.0. `drover-chrome`, `drover-spaces`, `drover-agents` and `drover-tabs`
are modified copies of mods that ship with [Herdr](https://herdr.dev), which is
also Apache-2.0; [RECIPE.md](RECIPE.md) lists what changed in each.

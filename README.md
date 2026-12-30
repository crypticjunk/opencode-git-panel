# opencode-git-panel

A local, read-only Git overview panel for **OpenCode Desktop**. It shows the commit
graph, branches, merges, tags, diffs, unpushed commits and stash right inside the
OpenCode window — no separate Git client, no GitHub.

> **Local only · read only.** No network, no tokens, no writes. The plugin declares a
> single capability (`server-rpc`) and OpenCode enforces it at runtime.

<!-- Screenshot: a capture of the panel in the OpenCode desktop UI goes here. -->

## Features

One panel, four tabs:

- **History** — the commit graph with topological lanes and merge visualization, and a
  scope switch (**HEAD** / **Local** / **All**). Expand a commit to see its details and
  its patch. Unpushed commits carry a warning badge, and a header counter shows how far
  the current branch is ahead of its base.
- **Changes** — working-tree, staged and untracked files, sectioned, with a native diff
  viewer.
- **Branches** — local and remote branches with *current* / *gone* / *ahead-behind*
  badges, plus tags.
- **Stash** — list and preview your stashes (**view-only**).

The diff panes are **resizable**: drag the divider to give the diff more room.

## Privacy & security

- **Local only.** Everything is read from your local Git repository. The plugin never
  touches the network, never calls GitHub, and never reads or stores a token.
- **Read only.** Every Git operation is a read (`log`, `show`, `diff`, `status`, …).
  There is no write path — no commits, no pushes, no stash changes.
- **One capability.** `gui/plugin.toml` declares `capabilities = ["server-rpc"]` and
  nothing else — no `network`, no `secrets`, no `workspace-write`, no `process`. OpenCode
  enforces declared capabilities at runtime, so an undeclared call fails even if code
  tried to make it.
- **No shell.** All Git access goes through `spawn(cmd, args[])` argument arrays — never
  a shell string — so there is no command-injection surface.
- On activation the app shows the exact capability list and SHA-256 hashes of the files,
  and re-prompts on every change.

## Requirements

- OpenCode Desktop with the Psychoscript GUI plugin format (contract `1.22`).
  Tested on OpenCode 2.6.7.
- A local Git repository to inspect.

## Install

The plugin is not published to npm yet, so install it from a local folder:

1. Copy (or clone) this folder to a permanent location, e.g.
   `~/.opencode-plugins/opencode-git-panel`.
2. Add the folder to the `plugins` array in your global config
   (`~/.config/opencode/opencode.json`):

   ```json
   {
     "plugins": [
       "/path/to/opencode-git-panel"
     ]
   }
   ```

3. Restart OpenCode (or reload the window). **Git Panel** appears in the desktop UI.
4. When prompted, review the capability list and file hashes, then approve.

The config entry hot-reloads on save, so editing the GUI updates the panel live.

## Usage

Open a session whose directory is a Git repository — the panel resolves the session
directory and scopes every Git call to that repository. Switch tabs to browse history,
changes, branches and stash.

## Development

- `src/` — the server part: read-only Git RPCs (`overview`, `log`, `branches`, `tags`,
  `show`, `diff`, `commitDiff`, `unpushed`, `stashList`, `stashShow`) plus parsers, all
  shell-free.
- `gui/` — the Psychoscript GUI: `plugin.toml` (manifest), `init.ts` (panel), `graph.ts`
  (commit-lane layout), `types.ts`.
- The GUI talks to the server only through `Server.RpcAsync("git-panel", …)`.

## Known limitations

- **Stash is view-only** (list + preview) by design, which keeps the plugin strictly
  read-only. Stash management (push/pop/drop) is a local write and is out of scope.
- **Local only.** No pull requests, issues, CI or anything requiring GitHub auth — by
  design.

## License

MIT — see [LICENSE](LICENSE).
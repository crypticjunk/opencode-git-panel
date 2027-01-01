# opencode-git-panel

A local, read-only Git overview panel for **OpenCode Desktop**. It shows the commit
graph, branches, merges, tags, diffs, unpushed commits and stash right inside the
OpenCode window — no separate Git client, no GitHub.

> **Local only · read only.** No network, no tokens, no writes. The plugin declares a
> single capability (`server-rpc`) and OpenCode enforces it at runtime.

![Git Panel — History tab with the commit graph, diff-layout toggle and status badges](docs/screenshot.png)

## Features

One panel, five tabs:

- **History** — the commit graph with topological lanes and merge visualization, and a
  scope switch (**HEAD** / **Local** / **All**). Expand a commit to see its details; the
  patch pane opens on the first file's diff — click any file to switch to it, and click
  the selected file again to return to the whole patch. Multi-file commits stay readable
  one file at a time. Badges mark refs (HEAD, branches, tags) — hover for the full name —
  and unpushed commits carry a warning. The header shows the current branch and how far it
  is ahead of its base, flags in-progress operations (merge, rebase, cherry-pick, …) and
  counts your stashes. When a branch filter is active (see Branches), the graph narrows to
  the commits reachable from that branch.
- **Changes** — the working-tree changes of the current checkout, grouped into conflicts,
  untracked, staged and unstaged files, with a native diff viewer. A **Unified / Split**
  switch in the header flips every diff pane between the unified and the side-by-side
  layout.
- **Branches** — local and remote branches with *current* / *gone* / *ahead-behind*
  badges, plus tags. Click a branch to see its details (tip commit, upstream, tracking)
  and to filter the History graph to it — click it again, or press **Clear** in the
  History toolbar, to lift the filter. Branch management (checkout, merge, delete) is
  intentionally not part of this panel.
- **Stash** — list and preview your stashes (**view-only**).
- **Help** — built-in documentation for every tab, the privacy model and the known
  limitations.

Across the tabs:

- **Resizable panes.** Every list/diff split has a draggable divider; the heights you
  drag to are remembered per repository.
- **Remembers your choices.** Diff layout, scope, branch filter, the last expanded commit
  and the pane heights persist per repository and are restored when you reopen it.
- **Stays current.** Switching tabs reloads the data, and Refresh reloads everything.
- **64 interface languages.** The panel follows your desktop's language automatically —
  see [Translations](#translations).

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
changes, branches, stash and the built-in help.

## Translations

Git Panel ships catalogs for all **64 interface languages** that OpenCode supports, and
the panel follows your desktop's interface language automatically — no configuration
needed.

English · 简体中文 · 繁體中文 · 한국어 · Deutsch · Español · Français · Dansk · 日本語 ·
Polski · Русский · Українська · Bosanski · العربية · עברית · Norsk · Português (Brasil) ·
ไทย · Türkçe · हिन्दी · Nederlands · Bahasa Indonesia · Tiếng Việt · Italiano · اردو ·
پنجابی · Azərbaycanca · Suomi · Svenska · አማርኛ · Български · বাংলা · Català · Čeština ·
ދިވެހި · རྫོང་ཁ · Ελληνικά · Eesti · فارسی · Føroyskt · Hrvatski · Magyar · Հայերեն ·
Íslenska · ქართული · Taqbaylit · ខ្មែរ · ລາວ · Lietuvių · Latviešu · Македонски · Монгол ·
Bahasa Melayu · မြန်မာ · नेपाली · Română · සිංහල · Slovenčina · Slovenščina · Shqip ·
Српски · Тоҷикӣ · Türkmençe · Oʻzbekcha

Translations are community-maintained — corrections and additions are always welcome.

## Development

- `src/` — the server part: read-only Git RPCs (`overview`, `log`, `branches`, `tags`,
  `show`, `diff`, `commitDiff`, `unpushed`, `stashList`, `stashShow`) plus parsers, all
  shell-free.
- `gui/` — the Psychoscript GUI: `plugin.toml` (manifest), `init.ts` (panel), `graph.ts`
  (commit-lane layout), `types.ts`, `locales/` (the 64 catalogs).
- The GUI talks to the server only through `Server.RpcAsync("git-panel", …)`.

## Known limitations

- **Stash is view-only** (list + preview) by design, which keeps the plugin strictly
  read-only. Stash management (push/pop/drop) is a local write and is out of scope.
- **Local only.** No pull requests, issues, CI or anything requiring GitHub auth — by
  design.
- **Large patches render as text.** Diffs longer than 1500 lines are shown as clipped
  plain text instead of the native diff view, to keep the UI responsive. Per-file diffs
  in the History tab usually stay under the bound, so a big commit remains navigable
  file by file.
- **Titles update on restart.** Changing the desktop language redraws the panel right
  away, but the command and panel titles are registered once and only pick up the new
  language after an app restart.

## License

MIT — see [LICENSE](LICENSE).
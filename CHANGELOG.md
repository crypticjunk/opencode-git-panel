# Changelog

All notable changes to this project are documented in this file.

## [0.1.0] - 2026-12-30

Initial release.

- **History** tab: commit graph with topological lanes and merge visualization, scope
  switch (HEAD / Local / All), expandable commit details with a per-commit patch, and
  unpushed-commit badges plus an ahead-of-base counter.
- **Changes** tab: working-tree, staged and untracked diffs with a native diff viewer.
- **Branches** tab: local and remote branches with current / gone / ahead-behind badges,
  and tags.
- **Stash** tab: view-only stash list and preview.
- Resizable split panes for the diff views.
- Local and read-only by design: a single `server-rpc` capability, no network, no tokens,
  no write path, shell-free Git access.
// Shapes the GUI reads from the server RPCs — a copy of src/types.ts, which
// mirrors the JSON schemas in src/rpc.ts. The GUI folder must stay
// self-contained (the desktop app only reads the plugin folder), so the shapes
// are duplicated here; keep all three in sync when a shape changes.
//
// Adapted from the audited fork tsjworldcode/opencode-github-panel@0.8.3
// (MIT): the read-only local-git subset.

/** A decoration on a log entry: HEAD, a branch, a remote branch or a tag. */
export interface Ref {
  name: string
  kind: "head" | "local" | "remote" | "tag"
}

/** One commit, as the graph and the lists read it. */
export interface Commit {
  hash: string
  parents: string[]
  author: string
  email: string
  /** Author date in unix seconds (%at). */
  date: number
  subject: string
  refs: Ref[]
}

/** A local or remote branch with its tracking info. */
export interface Branch {
  name: string
  remote: boolean
  current: boolean
  upstream: string | null
  ahead: number
  behind: number
  /** The upstream branch was deleted. */
  gone: boolean
  sha: string
  date: number
  subject: string
}

/** A tag; annotated ones point at their peeled commit. */
export interface Tag {
  name: string
  target: string
  /** ISO-strict creator date. */
  date: string
  subject: string
}

/** One working-tree entry from `git status --porcelain=v2`. */
export interface FileChange {
  path: string
  origPath: string | null
  /** Index status letter; "." when untouched. */
  index: string
  /** Worktree status letter; "." when untouched. */
  worktree: string
  conflicted: boolean
  untracked: boolean
}

/** An in-progress repository operation, if any. */
export type Operation = "merge" | "rebase" | "cherry-pick" | "revert" | "am" | null

/** The repository header the Changes and History tabs anchor on. */
export interface Overview {
  root: string
  name: string
  branch: string | null
  /** HEAD commit; null on an unborn branch. */
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  operation: Operation
  defaultBranch: string | null
  /** Stash count, read from the stash reflog. */
  stashes: number
  files: FileChange[]
}

/** One file of a commit, from `show --name-status`. */
export interface CommitFile {
  status: string
  path: string
}

/** A commit's metadata and file list. */
export interface CommitDetails {
  hash: string
  author: string
  email: string
  date: number
  /** Full commit message. */
  body: string
  files: CommitFile[]
}

/** A stash entry. */
export interface Stash {
  selector: string
  message: string
  /** ISO-strict date (%cI). */
  date: string
}

/** A stash's stat and patch. */
export interface StashPreview {
  selector: string
  stat: string
  patch: string
}

/** The commits on HEAD that no remote has, plus the ahead count against the base. */
export interface Unpushed {
  unpushed: Commit[]
  base: string | null
  ahead: number
}

/** A log scope: HEAD only, the local work, or every ref. */
export type LogScope = "current" | "local" | "all"

// ---------------------------------------------------------------------------
// GUI-local shapes.
//
// The host's @opencode/plugin type declarations ship with the published
// package; this project loads its GUI folder without node_modules (the desktop
// app strips types and never type-checks), so the few ambient shapes the GUI
// references are declared here. They are annotations only — runtime behaviour
// comes from the host.
// ---------------------------------------------------------------------------

/** Any node tree the ui.* builders return. */
export type UiNode = unknown

/** A literal color, as ui.hex accepts; semantic tokens are plain strings. */
export type Color = string

/** The panel view: memoised frames and lifecycle-bound handlers. */
export interface View {
  Memo(key: string, version: string, build: () => UiNode): UiNode
  Handler<T>(handler: T): T
}

/** A native diff document, built by the Diff service's FromPatch. */
export interface DiffDocument {
  Close(): void
}

/** The canvas shapes the graph draws (subset of the host's CanvasOp). */
export type CanvasOp =
  | { kind: "line"; from: [number, number]; to: [number, number]; color: string; width: number }
  | { kind: "circle"; center: [number, number]; radius: number; fill: string }

/** What the host passes to the panel's render callback. */
export interface PanelProps {
  sessionId?: string
  directory?: string
}

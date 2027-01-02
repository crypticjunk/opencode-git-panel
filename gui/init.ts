import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { layout, type GraphRow } from "./graph"
import type {
  Branch,
  CanvasOp,
  Commit,
  CommitDetails,
  FileChange,
  LogScope,
  Overview,
  PanelProps,
  Ref,
  Stash,
  StashPreview,
  Tag,
  UiNode,
  Unpushed,
} from "./types"

// Phase 3: the real GUI — a local, read-only git overview (AGENTS.md §2).
// Four tabs: History (graph + commit details + per-commit diff), Changes
// (working-tree/staged/untracked diffs), Branches (local + remote + tags)
// and Stash (view-only list + preview; management stays out by design).
//
// Every server call goes through Server.RpcAsync with the session's directory
// as cwd (server-rpc capability only). Patterns: view.Memo frames, view.Handler
// for panel-level handlers, one State per session (props.sessionId +
// props.directory), redraw via a signal — all proven in the phase 1/2a spike
// and the audited fork.

// ---------------------------------------------------------------------------
// Constants (RULES.md §8: nothing unnamed that carries meaning).
// ---------------------------------------------------------------------------

/** How many commits one History load shows; the RPC schema caps at 500. */
const COMMIT_LIMIT = 300
/** Patches longer than this fall back to clipped text instead of a native DiffDocument (the fork's bound). */
const DIFF_DOC_MAX_LINES = 1500
/** Lines shown of an over-long text fallback, so the panel stays usable. */
const DIFF_PREVIEW_LINES = 400
/** Re-check on panel focus only when older than this, so rapid focus switches stay cheap. */
const REFRESH_AFTER_MS = 5_000
/** Lane width of the graph canvas, in px. */
const GRAPH_LANE_WIDTH = 14
/** Height of one graph canvas row, in px. */
const GRAPH_ROW_HEIGHT = 30
/** Estimated height of a collapsed commit row, for virtualList. */
const COMMIT_ROW_HEIGHT = 52
/** Estimated height of a branch row, for virtualList. */
const BRANCH_ROW_HEIGHT = 44
/** Estimated height of a file row, for virtualList. */
const FILE_ROW_HEIGHT = 32
/** Estimated height of a stash row, for virtualList. */
const STASH_ROW_HEIGHT = 36
/** Corner radius used on rows and panes. */
const ROW_RADIUS = 6
/** Initial height of the list pane in a resizable list/diff split, in logical points.
 *  `ui.splitPane` (contract 1.15) sizes its first pane from `size`; the host persists a
 *  user-dragged height per pane key for the window's lifetime. splitResizeHandler
 *  mirrors dragged heights into the settings store and paneSizeOf seeds `size` from
 *  it, so the heights survive app restarts too. */
const SPLIT_LIST_SIZE = 320
/** Smallest the list pane may be shrunk to while dragging the split divider. */
const SPLIT_LIST_MIN_SIZE = 120
/** One blank line of vertical space in the Help tab, in logical points — roughly the
 *  line height of size-14 body text. The user asked for blank-line spacing (2026-12-31):
 *  one after the title, two after the intro, one between the sections. */
const HELP_BLANK_LINE = 20
/** Lane colours for the graph, cycled by lane index (the fork's palette). */
const LANE_COLORS = [
  "#4f8cff",
  "#f59e0b",
  "#10b981",
  "#ef4444",
  "#a855f7",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#f97316",
  "#14b8a6",
  "#eab308",
  "#8b5cf6",
]

type Tab = "history" | "changes" | "branches" | "stash" | "help"
type DiffMode = "unified" | "split"

/** Persisted per-repository settings (the "settings" store), keyed by the
 *  session's directory. All fields are optional: absent means "default". */
type PanelSettings = {
  diffMode?: DiffMode
  scope?: LogScope
  branchFilter?: string
  expandedHash?: string
  /** Driven split-pane heights, by pane key, in logical points. */
  paneSizes?: Record<string, number>
}

const TABS: { id: Tab; labelKey: string }[] = [
  { id: "history", labelKey: "tab.history" },
  { id: "changes", labelKey: "tab.changes" },
  { id: "branches", labelKey: "tab.branches" },
  { id: "stash", labelKey: "tab.stash" },
  { id: "help", labelKey: "tab.help" },
]

const SCOPES: { id: LogScope; labelKey: string }[] = [
  { id: "current", labelKey: "scope.head" },
  { id: "local", labelKey: "scope.local" },
  { id: "all", labelKey: "scope.all" },
]

// Help tab sections: [heading key, body key] pairs into the locale catalog
// (gui/locales/en.json, the host's I18n format). A new language means a new
// catalog file, not a code change — the builders stay untouched.
const HELP_SECTIONS = [
  ["help.header.title", "help.header.body"],
  ["help.history.title", "help.history.body"],
  ["help.changes.title", "help.changes.body"],
  ["help.branches.title", "help.branches.body"],
  ["help.stash.title", "help.stash.body"],
  ["help.panes.title", "help.panes.body"],
  ["help.privacy.title", "help.privacy.body"],
  ["help.limits.title", "help.limits.body"],
  ["help.about.title", "help.about.body"],
]

/** A changes-tab file, sectioned the way the fork sections it. */
type Section = "conflict" | "untracked" | "staged" | "unstaged"

interface FileEntry {
  key: string
  file: FileChange
  staged: boolean
  section: Section
}

interface State {
  sessionId: string
  directory: string
  /** The repository root once overview succeeded; the RPCs run there. */
  cwd?: string
  started: boolean
  loading: boolean
  refreshing: boolean
  loadedAt: number
  version: number
  tab: Tab
  scope: LogScope
  diffMode: DiffMode
  error?: string
  overview?: Overview | null
  commits: Commit[]
  graph: { rows: GraphRow[]; lanes: number }
  unpushed?: Unpushed | null
  expandedHash?: string
  details?: CommitDetails | null
  detailsLoading: boolean
  detailsError?: string
  commitDiffText?: string
  commitDiffDoc?: unknown
  /** Path selected in the expanded commit's file list; the patch pane shows that
   *  file's diff instead of the whole-commit patch. Undefined = whole patch. */
  selectedCommitFile?: string
  commitFileDiffText?: string
  commitFileDiffDoc?: unknown
  commitFileDiffLoading: boolean
  commitFileDiffError?: string
  branches: Branch[]
  /** Fully-qualified ref selected in the Branches tab; filters the History graph. */
  selectedBranch?: string
  tags: Tag[]
  stashes: Stash[]
  selectedFile?: string
  fileDiffText?: string
  fileDiffDoc?: unknown
  fileDiffLoading: boolean
  fileDiffError?: string
  selectedStash?: string
  stashPreview?: StashPreview | null
  stashPreviewLoading: boolean
  stashPreviewError?: string
  stashDiffDoc?: unknown
  stashDiffText?: string
}

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  // The I18n service resolves message keys from locales/<id>.json in the
  // interface language (en.json fallback, key itself last). The Help tab is
  // its first user; migrating the remaining labels is a follow-up.
  const I18n = ctx.GetService("I18n")
  // The Store service persists panel settings (diff layout, branch filter)
  // for every window and session, keyed by repository directory — they
  // survive app restarts. The value is plain data; a Set lands on disk
  // within 250 ms. Changes made in one window are not applied live to
  // another open panel; they are restored when a session's state is
  // (re)created.
  const Store = ctx.GetService("Store")
  const settings = Store.Value("settings", {} as Record<string, PanelSettings>)

  /** The stored settings for a directory; an empty object when none are
   *  stored or the value was hand-edited into a non-object. */
  function storedSettings(directory: string): PanelSettings {
    const all = settings.Get()
    const record = all && typeof all === "object" ? all : {}
    return record[directory] ?? {}
  }

  /** Write a whole entry for one directory, keeping every other directory's. */
  function writeSettings(directory: string, entry: PanelSettings) {
    const all = settings.Get()
    const record = all && typeof all === "object" ? all : {}
    const next: Record<string, PanelSettings> = {}
    const paths = Object.keys(record)
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i]
      if (path !== directory) next[path] = record[path]
    }
    next[directory] = entry
    settings.Set(next)
  }

  /** Persist the state's settings fields (layout, scope, filter, expanded
   *  commit). Called after each user-facing change and when a refresh clears
   *  a stale selection. Pane heights are owned by persistPaneSize and carried
   *  over from the stored entry. */
  function persistSettings(state: State) {
    const current = storedSettings(state.directory)
    const entry: PanelSettings = { diffMode: state.diffMode, scope: state.scope }
    if (state.selectedBranch) entry.branchFilter = state.selectedBranch
    if (state.expandedHash) entry.expandedHash = state.expandedHash
    if (current.paneSizes) entry.paneSizes = current.paneSizes
    writeSettings(state.directory, entry)
  }

  /** Mirror one dragged split-pane height into the store, keeping the rest of
   *  the entry. The host only keeps its own per-window copy, so without this
   *  the heights would reset on app restart. */
  function persistPaneSize(state: State, paneKey: string, size: number) {
    const current = storedSettings(state.directory)
    const sizes: Record<string, number> = {}
    const stored = current.paneSizes
    if (stored && typeof stored === "object") {
      const keys = Object.keys(stored)
      for (let i = 0; i < keys.length; i++) sizes[keys[i]] = stored[keys[i]]
    }
    sizes[paneKey] = size
    writeSettings(state.directory, {
      diffMode: current.diffMode,
      scope: current.scope,
      branchFilter: current.branchFilter,
      expandedHash: current.expandedHash,
      paneSizes: sizes,
    })
  }

  /** The stored height for a split pane, or the default seed. */
  function paneSizeOf(state: State, paneKey: string): number {
    const sizes = storedSettings(state.directory).paneSizes
    const size = sizes ? sizes[paneKey] : undefined
    return typeof size === "number" && size > 0 ? size : SPLIT_LIST_SIZE
  }
  // The Diff service backs ui.diffView. Look it up lazily and defensively: if
  // this host build lacks it, the panel keeps working through the text
  // fallback instead of failing the whole half at setup. Untyped on purpose —
  // an inline method-signature type is outside the transformer's proven grammar.
  let diffService = null
  let diffLookupDone = false
  function diffOf() {
    if (!diffLookupDone) {
      diffLookupDone = true
      try {
        diffService = ctx.GetService("Diff")
      } catch {
        diffService = null
      }
    }
    return diffService
  }
  const redraw = ctx.CreateSignal()

  const states = new Map<string, State>()

  // -----------------------------------------------------------------------
  // State per session: a new (sessionId, directory) pair gets a fresh state.
  // -----------------------------------------------------------------------

  function createState(sessionId: string, directory: string): State {
    // Restore this repository's persisted settings; a stored value that is
    // not a valid literal falls back to the default.
    const stored = storedSettings(directory)
    return {
      sessionId,
      directory,
      started: false,
      loading: false,
      refreshing: false,
      loadedAt: 0,
      version: 0,
      tab: "history",
      diffMode: stored.diffMode === "split" ? "split" : "unified",
      scope: stored.scope === "current" || stored.scope === "all" ? stored.scope : "local",
      selectedBranch: typeof stored.branchFilter === "string" ? stored.branchFilter : undefined,
      expandedHash: typeof stored.expandedHash === "string" ? stored.expandedHash : undefined,
      commits: [],
      graph: { rows: [], lanes: 1 },
      branches: [],
      tags: [],
      stashes: [],
      detailsLoading: false,
      commitFileDiffLoading: false,
      fileDiffLoading: false,
      stashPreviewLoading: false,
    }
  }

  function stateFor(props: PanelProps): State {
    const sessionId = props.sessionId ?? "__default__"
    const directory = props.directory ?? ""
    const existing = states.get(sessionId)
    if (existing && existing.directory === directory) return existing
    const created = createState(sessionId, directory)
    states.set(sessionId, created)
    return created
  }

  function ensureStarted(state: State) {
    if (state.started) return
    state.started = true
    // The fork's pattern: async work starts via task.spawn, never as a
    // floating promise from the synchronous render callback.
    task.spawn(async () => {
      await refresh(state)
    })
  }

  function bump(state: State) {
    state.version++
    redraw.Fire()
  }

  // -----------------------------------------------------------------------
  // Server RPCs. Every method takes cwd; the session directory also goes as
  // the RpcAsync option (the fork passes both).
  // -----------------------------------------------------------------------

  async function call<T>(state: State, method: string, input: unknown): Promise<T> {
    const response = await Server.RpcAsync<T>("git-panel", method, input, {
      directory: state.directory,
      timeout: 60,
    })
    if (!response.ok) {
      // The server maps git failures onto its declared `failed` error; dig the
      // message out of the body so git's own words reach the panel.
      const body = response.json as
        | { message?: unknown; error?: unknown; data?: { message?: unknown } }
        | undefined
      const fromBody = body && typeof body === "object" ? (body.message ?? body.data?.message ?? body.error) : undefined
      const detail =
        typeof fromBody === "string" && fromBody.trim()
          ? fromBody
          : response.error || `RPC ${method} failed (HTTP ${response.status ?? "?"})`
      throw new Error(detail)
    }
    // The HTTP RPC endpoint wraps the method result in { "output": ... }.
    const raw = response.json as { output?: T } | T | undefined
    if (raw !== null && typeof raw === "object" && "output" in raw) {
      return (raw as { output: T }).output
    }
    return raw as T
  }

  const cwdOf = (state: State) => state.cwd || state.directory

  async function refresh(state: State) {
    if (state.refreshing) return
    state.refreshing = true
    state.loading = true
    bump(state)
    try {
      const overview = await call<Overview | null>(state, "overview", { cwd: state.directory })
      state.overview = overview
      if (!overview) {
        // Not a repository: nothing else to load.
        state.cwd = undefined
        state.commits = []
        state.graph = { rows: [], lanes: 1 }
        state.branches = []
        state.tags = []
        state.stashes = []
        state.unpushed = null
      } else {
        state.cwd = overview.root
        // Branches load first: the persisted branch filter must be checked
        // against the branches that still exist before the log call uses it —
        // git log on a deleted ref fails, which would fail the whole load.
        const branches = await call<Branch[]>(state, "branches", { cwd: overview.root })
        if (state.selectedBranch && !branches.some((branch) => branchRefOf(branch) === state.selectedBranch)) {
          state.selectedBranch = undefined
          persistSettings(state)
        }
        const [commits, tags, stashes, unpushed] = await Promise.all([
          call<Commit[]>(state, "log", { cwd: overview.root, scope: state.scope, limit: COMMIT_LIMIT, branch: state.selectedBranch }),
          call<Tag[]>(state, "tags", { cwd: overview.root }),
          call<Stash[]>(state, "stashList", { cwd: overview.root }),
          call<Unpushed>(state, "unpushed", { cwd: overview.root }),
        ])
        state.commits = commits
        rebuildGraph(state)
        state.branches = branches
        state.tags = tags
        state.stashes = stashes
        state.unpushed = unpushed
      }
      // Reconcile the open selections with the fresh data: a file that left the
      // changeset (committed, stashed or deleted), a stash that no longer exists
      // and a commit that fell out of the log (rebase, amend) must not keep their
      // panes open. The file selection key is `${section}:${path}`; the section
      // may have moved, so match on the path alone.
      const files = overview?.files ?? []
      if (state.selectedFile) {
        const selectedPath = state.selectedFile.slice(state.selectedFile.indexOf(":") + 1)
        if (!files.some((file) => file.path === selectedPath)) {
          state.selectedFile = undefined
          state.fileDiffText = undefined
          setDiffDoc(state, "fileDiffDoc", undefined)
        }
      }
      if (state.selectedStash && !state.stashes.some((stash) => stash.selector === state.selectedStash)) {
        state.selectedStash = undefined
        state.stashPreview = null
        setDiffDoc(state, "stashDiffDoc", undefined)
      }
      if (state.expandedHash && !state.commits.some((commit) => commit.hash === state.expandedHash)) {
        state.expandedHash = undefined
        state.details = null
        setDiffDoc(state, "commitDiffDoc", undefined)
        state.commitDiffText = undefined
        clearCommitFileDiff(state)
        persistSettings(state)
      }
      // A commit restored from the persisted settings may be in the fresh log
      // but its details and patch are not loaded yet; fetch them now (the
      // reconciliation above already dropped a hash that fell out of the log).
      if (state.expandedHash && !state.details && !state.detailsLoading) {
        void expandCommit(state, state.expandedHash)
      }
      state.error = undefined
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error)
    } finally {
      state.refreshing = false
      state.loading = false
      state.loadedAt = Date.now()
      bump(state)
    }
  }

  function rebuildGraph(state: State) {
    const rows = layout(
      state.commits.map((commit) => ({ hash: commit.hash, parents: commit.parents })),
    )
    let lanes = 1
    for (const row of rows) lanes = Math.max(lanes, row.width)
    state.graph = { rows, lanes }
  }

  async function reloadCommits(state: State) {
    if (state.refreshing || !state.overview) return
    state.refreshing = true
    bump(state)
    try {
      const commits = await call<Commit[]>(state, "log", {
        cwd: cwdOf(state),
        scope: state.scope,
        limit: COMMIT_LIMIT,
        branch: state.selectedBranch,
      })
      state.commits = commits
      rebuildGraph(state)
      // The expanded commit may not exist in the new scope; drop the expansion.
      if (state.expandedHash && !commits.some((item) => item.hash === state.expandedHash)) {
        state.expandedHash = undefined
        state.details = null
        setDiffDoc(state, "commitDiffDoc", undefined)
        state.commitDiffText = undefined
        clearCommitFileDiff(state)
      }
      state.error = undefined
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error)
    } finally {
      state.refreshing = false
      bump(state)
    }
  }

  /** Branches-tab click: select or deselect a branch. The selection filters
   *  the History graph (the log RPC gets the branch ref) and shows the details
   *  pane; the commit list reloads right away so History is ready when opened. */
  function toggleBranchFilter(state: State, ref: string) {
    state.selectedBranch = state.selectedBranch === ref ? undefined : ref
    persistSettings(state)
    bump(state)
    void reloadCommits(state)
  }

  // -----------------------------------------------------------------------
  // Commit details + per-commit diff (History tab; the patch pane renders below the list).
  // -----------------------------------------------------------------------

  function setDiffDoc(state: State, key: "commitDiffDoc" | "commitFileDiffDoc" | "fileDiffDoc" | "stashDiffDoc", text: string | undefined) {
    const existing = state[key]
    if (existing) existing.Close()
    state[key] = null
    if (!text || !text.trim()) return
    // Over-long patches fall back to clipped text; a native DiffDocument that
    // large is slow to build (the fork's bound).
    if (text.split(/\r?\n/).length > DIFF_DOC_MAX_LINES) return
    const service = diffOf()
    if (!service) return
    try {
      state[key] = service.FromPatch(text)
    } catch {
      state[key] = null
    }
  }

  /** Rebuild every cached diff document from its stored patch text. The
   *  DiffDocument's internal state (rows, the cached opposite-mode layout and
   *  the visible-row cursor) is what rune's switch_mode remaps, and reusing one
   *  document across a unified/split switch is what trips the stale-row bounds
   *  on runtimes without the bounds-check. Rebuilding gives the new widget a
   *  pristine state, so the mount-time mode switch has nothing stale to remap. */
  function rebuildDiffDocs(state: State) {
    if (state.commitDiffDoc && state.commitDiffText) setDiffDoc(state, "commitDiffDoc", state.commitDiffText)
    if (state.commitFileDiffDoc && state.commitFileDiffText) setDiffDoc(state, "commitFileDiffDoc", state.commitFileDiffText)
    if (state.fileDiffDoc && state.fileDiffText) setDiffDoc(state, "fileDiffDoc", state.fileDiffText)
    if (state.stashDiffDoc && state.stashDiffText) setDiffDoc(state, "stashDiffDoc", state.stashDiffText)
  }

  async function toggleCommit(state: State, hash: string) {
    if (state.expandedHash === hash) {
      state.expandedHash = undefined
      persistSettings(state)
      setDiffDoc(state, "commitDiffDoc", undefined)
      state.commitDiffText = undefined
      clearCommitFileDiff(state)
      bump(state)
      return
    }
    await expandCommit(state, hash)
  }

  /** Expand a commit and load its details + patch. Shared by the click handler
   *  and the post-refresh restore path (a persisted expandedHash whose details
   *  are not loaded yet). */
  async function expandCommit(state: State, hash: string) {
    state.expandedHash = hash
    state.details = null
    state.detailsLoading = true
    state.detailsError = undefined
    state.commitDiffText = undefined
    setDiffDoc(state, "commitDiffDoc", undefined)
    clearCommitFileDiff(state)
    persistSettings(state)
    bump(state)
    try {
      const cwd = cwdOf(state)
      const [details, diff] = await Promise.all([
        call<CommitDetails>(state, "show", { cwd, hash }),
        call<{ patch: string }>(state, "commitDiff", { cwd, hash }),
      ])
      // The user may have collapsed or expanded another commit meanwhile.
      if (state.expandedHash !== hash) return
      state.details = details
      state.commitDiffText = diff.patch
      setDiffDoc(state, "commitDiffDoc", diff.patch)
      // Open on the first file's diff: the pane then shows a single file's
      // patch natively instead of the whole-commit patch — a text wall when
      // the commit touches many files. The whole patch stays cached; clicking
      // the highlighted file again returns to it.
      const firstFile = details.files[0]
      if (firstFile) void loadCommitFileDiff(state, hash, firstFile.path)
    } catch (error) {
      if (state.expandedHash !== hash) return
      state.detailsError = error instanceof Error ? error.message : String(error)
    } finally {
      if (state.expandedHash === hash) {
        state.detailsLoading = false
        bump(state)
      }
    }
  }

  /** Forget the expanded commit's per-file selection (collapse, another commit,
   *  or the commit leaving the log): the patch pane falls back to the whole patch. */
  function clearCommitFileDiff(state: State) {
    state.selectedCommitFile = undefined
    state.commitFileDiffText = undefined
    state.commitFileDiffError = undefined
    state.commitFileDiffLoading = false
    setDiffDoc(state, "commitFileDiffDoc", undefined)
  }

  /** Commit-details file click: load that file's patch with one RPC and show it
   *  in the patch pane; tapping the selected file again returns to the
   *  whole-commit patch. Mirrors loadFileDiff (Changes tab) — a multi-file
   *  commit whose combined patch is over the DiffDocument bound still shows
   *  every single file natively. */
  async function loadCommitFileDiff(state: State, hash: string, path: string) {
    if (state.selectedCommitFile === path && !state.commitFileDiffLoading) {
      clearCommitFileDiff(state)
      bump(state)
      return
    }
    state.selectedCommitFile = path
    state.commitFileDiffText = undefined
    state.commitFileDiffError = undefined
    setDiffDoc(state, "commitFileDiffDoc", undefined)
    state.commitFileDiffLoading = true
    bump(state)
    try {
      const res = await call<{ patch: string }>(state, "commitDiff", { cwd: cwdOf(state), hash, file: path })
      // The user may have deselected, picked another file or collapsed meanwhile.
      if (state.selectedCommitFile !== path) return
      state.commitFileDiffText = res.patch
      setDiffDoc(state, "commitFileDiffDoc", res.patch)
    } catch (error) {
      if (state.selectedCommitFile !== path) return
      state.commitFileDiffError = error instanceof Error ? error.message : String(error)
    } finally {
      if (state.selectedCommitFile === path) {
        state.commitFileDiffLoading = false
        bump(state)
      }
    }
  }

  // -----------------------------------------------------------------------
  // File diffs (Changes tab).
  // -----------------------------------------------------------------------

  function fileEntries(state: State): FileEntry[] {
    const overview = state.overview
    if (!overview) return []
    const out: FileEntry[] = []
    for (const file of overview.files) {
      let section: Section
      if (file.conflicted) section = "conflict"
      else if (file.untracked) section = "untracked"
      else if (file.index !== ".") section = "staged"
      else section = "unstaged"
      out.push({ key: `${section}:${file.path}`, file, staged: section === "staged", section })
    }
    const order: Record<Section, number> = { conflict: 0, untracked: 1, staged: 2, unstaged: 3 }
    out.sort((a, b) => order[a.section] - order[b.section])
    return out
  }

  async function loadFileDiff(state: State, entry: FileEntry) {
    if (state.selectedFile === entry.key && !state.fileDiffLoading) {
      // Tapping the selected file again collapses its diff.
      state.selectedFile = undefined
      state.fileDiffText = undefined
      setDiffDoc(state, "fileDiffDoc", undefined)
      bump(state)
      return
    }
    state.selectedFile = entry.key
    state.fileDiffText = undefined
    setDiffDoc(state, "fileDiffDoc", undefined)
    state.fileDiffError = undefined
    state.fileDiffLoading = true
    bump(state)
    try {
      const res = await call<{ patch: string }>(state, "diff", {
        cwd: cwdOf(state),
        path: entry.file.path,
        staged: entry.staged,
        untracked: entry.file.untracked,
      })
      if (state.selectedFile !== entry.key) return
      state.fileDiffText = res.patch
      setDiffDoc(state, "fileDiffDoc", res.patch)
    } catch (error) {
      if (state.selectedFile !== entry.key) return
      state.fileDiffError = error instanceof Error ? error.message : String(error)
    } finally {
      if (state.selectedFile === entry.key) {
        state.fileDiffLoading = false
        bump(state)
      }
    }
  }

  // -----------------------------------------------------------------------
  // Stash preview (Stash tab, view-only).
  // -----------------------------------------------------------------------

  async function loadStashPreview(state: State, selector: string) {
    if (state.selectedStash === selector) {
      state.selectedStash = undefined
      state.stashPreview = null
      setDiffDoc(state, "stashDiffDoc", undefined)
      state.stashDiffText = undefined
      bump(state)
      return
    }
    state.selectedStash = selector
    state.stashPreview = null
    setDiffDoc(state, "stashDiffDoc", undefined)
    state.stashDiffText = undefined
    state.stashPreviewError = undefined
    state.stashPreviewLoading = true
    bump(state)
    try {
      const preview = await call<StashPreview>(state, "stashShow", { cwd: cwdOf(state), selector })
      if (state.selectedStash !== selector) return
      state.stashPreview = preview
      state.stashDiffText = preview.patch
      setDiffDoc(state, "stashDiffDoc", preview.patch)
    } catch (error) {
      if (state.selectedStash !== selector) return
      state.stashPreviewError = error instanceof Error ? error.message : String(error)
    } finally {
      if (state.selectedStash === selector) {
        state.stashPreviewLoading = false
        bump(state)
      }
    }
  }

  // -----------------------------------------------------------------------
  // Small helpers.
  // -----------------------------------------------------------------------

  function laneColor(index: number): string {
    return LANE_COLORS[index % LANE_COLORS.length] ?? "#4f8cff"
  }

  /** One commit's graph cell: lanes, edges and the commit's own dot. */
  function graphCanvas(row: GraphRow, lanes: number): UiNode {
    const width = Math.max(20, lanes * GRAPH_LANE_WIDTH)
    const height = GRAPH_ROW_HEIGHT
    const x = (lane: number) => lane * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2
    const shapes: CanvasOp[] = []
    for (const edge of row.edges) {
      const color = laneColor(edge.color)
      const fx = x(edge.from)
      const tx = x(edge.to)
      if (edge.kind === "pass") {
        if (fx === tx) {
          shapes.push({ kind: "line", from: [fx, 0], to: [fx, height], color, width: 1.5 })
        } else {
          shapes.push({ kind: "line", from: [fx, 0], to: [fx, height / 2], color, width: 1.5 })
          shapes.push({ kind: "line", from: [fx, height / 2], to: [tx, height / 2], color, width: 1.5 })
          shapes.push({ kind: "line", from: [tx, height / 2], to: [tx, height], color, width: 1.5 })
        }
      } else if (edge.kind === "in") {
        shapes.push({ kind: "line", from: [fx, 0], to: [tx, height / 2], color, width: 1.5 })
      } else {
        shapes.push({ kind: "line", from: [fx, height / 2], to: [tx, height], color, width: 1.5 })
      }
    }
    shapes.push({ kind: "circle", center: [x(row.col), height / 2], radius: 4, fill: laneColor(row.color) })
    return ui.canvas({ w: width, h: height, viewBox: [width, height], shapes })
  }

  function refLabel(ref: Ref): string {
    if (ref.kind === "head") return "HEAD"
    if (ref.kind === "tag") return `tag:${ref.name}`
    return ref.name
  }

  // Compact badge label: cap long ref/branch/tag names so a row of badges can never
  // sum wider than the row (the full name stays visible in the Branches tab / the
  // expanded commit). Deterministic bound; complements `shrink: true` on the badges.
  const BADGE_LABEL_MAX = 15
  function capLabel(text: string, max: number): string {
    return text.length > max ? text.slice(0, max - 1) + "…" : text
  }

  function refVariant(ref: Ref): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
    if (ref.kind === "head" || ref.kind === "local") return "accent"
    if (ref.kind === "tag") return "warning"
    return "neutral"
  }

  function fileStatusLetter(file: FileChange, section: Section): string {
    if (section === "conflict") return "U"
    if (section === "staged") return file.index === "." ? "M" : file.index
    if (file.untracked) return "?"
    return file.worktree === "." ? "M" : file.worktree
  }

  function statusVariant(status: string): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
    if (status === "A" || status === "?") return "success"
    if (status === "D") return "danger"
    if (status === "U") return "warning"
    if (status === "R" || status === "C") return "accent"
    return "neutral"
  }

  /** The fully-qualified ref the log RPC expects for a Branches-tab entry. */
  function branchRefOf(branch: Branch) {
    return branch.remote ? `refs/remotes/${branch.name}` : `refs/heads/${branch.name}`
  }

  /** Upstream state of a branch: gone, the ahead/behind counts, or up to date. */
  function trackingSummary(branch: Branch): string {
    if (branch.gone) return I18n.T("branch.upstreamGone")
    if (branch.ahead > 0 || branch.behind > 0) return `↑${branch.ahead} ↓${branch.behind}`
    return I18n.T("branch.upToDate")
  }

  function formatDate(seconds: number): string {
    return new Date(seconds * 1000).toLocaleString()
  }

  function relativeDate(seconds: number): string {
    const diff = Date.now() / 1000 - seconds
    if (diff < 60) return I18n.T("time.justNow")
    const minutes = Math.floor(diff / 60)
    if (minutes < 60) return I18n.T("time.minutesAgo", { count: minutes })
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return I18n.T("time.hoursAgo", { count: hours })
    const days = Math.floor(hours / 24)
    if (days < 30) return I18n.T("time.daysAgo", { count: days })
    const months = Math.floor(days / 30)
    if (months < 12) return I18n.T("time.monthsAgo", { count: months })
    return I18n.T("time.yearsAgo", { count: Math.floor(months / 12) })
  }

  /** Stash and tag entries carry ISO-strict dates (%cI) while commits and
   *  branches carry unix seconds; the lists show every date relative, so the
   *  ISO strings are converted here. An unparseable date falls back to the
   *  raw string instead of a "NaN ago". */
  function relativeIsoDate(iso: string): string {
    const seconds = Date.parse(iso) / 1000
    return Number.isFinite(seconds) ? relativeDate(seconds) : iso
  }

  function clipDiff(text: string): string {
    const lines = text.split(/\r?\n/)
    if (lines.length <= DIFF_PREVIEW_LINES) return text
    return `${lines.slice(0, DIFF_PREVIEW_LINES).join("\n")}\n${I18n.T("diff.clipped", { shown: DIFF_PREVIEW_LINES, total: lines.length })}`
  }

  function messageBox(message: string, extra: UiNode[] = []): UiNode {
    return ui.col({ w: "full", grow: 1, center: true, gap: 8, px: 16, py: 24 }, [
      ui.text(message, { size: 12, color: "text-weak", textAlign: "center" }),
      ...extra,
    ])
  }

  /** A diff pane: native diffView for a built document, clipped text otherwise. */
  function diffPane(key: string, doc: unknown, text: string | undefined, mode: DiffMode): UiNode | null {
    if (doc) {
      // Grow inside the resizable split pane — the divider sets the visible height
      // and the host persists a dragged height per pane key.
      // The mode is part of the widget key on purpose: switching unified<->split
      // changes the diff's row count (split pairs lines into roughly half as many
      // rows), and a memoized virtual list that keeps the stale, larger count
      // indexes past the end of the shrunk rows and panics the host process
      // (rune #12363, "stale-row-bounds" — the bounds-check guard for it is not
      // in desktop 2.6.7). A mode-scoped key forces a fresh widget, which is the
      // caller-side memo invalidation the rune fix recommends: the virtual list
      // rebuilds at the new row count instead of going stale. Trade-off: the
      // diff's scroll position resets when the mode is toggled (scrolling itself
      // is unaffected before and after the toggle).
      return ui.diffView({ key: `${key}:${mode}`, w: "full", grow: 1, diff: doc, mode: mode })
    }
    if (!text) return null
    return ui.box(
      { key: `${key}-text`, w: "full", border: "border-weak", borderWidth: 1, radius: ROW_RADIUS, clip: true },
      [
        ui.text(clipDiff(text), {
          size: 11,
          color: "text-weak",
          mono: true,
          wrap: true,
          selectable: true,
        }),
      ],
    )
  }

  // -----------------------------------------------------------------------
  // Panel builders.
  // -----------------------------------------------------------------------

  /** `ui.splitPane` onResize wiring. The host persists the dragged height per pane
   *  key, but only commits it in coarse ~32 pt buckets *while* a handler is attached
   *  (without one, the size lands only on release) — and only for the window's
   *  lifetime. The handler mirrors the size into the settings store (so the heights
   *  survive app restarts) and bumps: the re-render reads the stored size back, so
   *  the panes follow the divider — and the mid-drag re-render mounts the live height
   *  binding, making later pixels smooth. */
  function splitResizeHandler(view, state, paneKey) {
    return view.Handler((event) => {
      const size = event.size
      if (typeof size === "number" && size > 0) persistPaneSize(state, paneKey, size)
      bump(state)
    })
  }

  function buildHeader(view, state): UiNode {
    const overview = state.overview
    const chips: UiNode[] = []
    if (overview) {
      chips.push(
        ui.text(overview.name, { size: 13, weight: "semibold", grow: 1, truncate: true }),
        ui.badge({ key: "branch", text: overview.branch ?? I18n.T("badge.detached"), variant: overview.branch ? "accent" : "warning", mono: true }),
      )
      if (overview.ahead > 0 || overview.behind > 0) {
        chips.push(
          ui.badge({
            key: "ab",
            text: `↑${overview.ahead} ↓${overview.behind}`,
            variant: overview.behind > 0 ? "warning" : "subtle",
            mono: true,
          }),
        )
      }
      if (overview.operation) {
        chips.push(ui.badge({ key: "operation", text: overview.operation, variant: "danger" }))
      }
      if (overview.stashes > 0) {
        chips.push(ui.badge({ key: "stashes", text: I18n.T("stash.count", { count: overview.stashes }), variant: "subtle" }))
      }
    } else {
      chips.push(ui.text(state.directory || I18n.T("header.noDirectory"), { size: 13, weight: "semibold", grow: 1, truncate: true }))
    }
    return ui.col({ w: "full", gap: 6 }, [
      ui.row({ key: "header", w: "full", px: 12, pt: 10, pb: 6, gap: 8, align: "center" }, [
        ...chips,
        ui.segmented({
          key: "diff-mode",
          items: [
            { id: "unified", label: I18n.T("diff.unified") },
            { id: "split", label: I18n.T("diff.split") },
          ],
          value: state.diffMode,
          showLabels: true,
          help: I18n.T("diff.help"),
          helpSide: "top",
          onChange: view.Handler((event) => {
            const next = event.value as DiffMode | undefined
            if (!next || next === state.diffMode) return
            state.diffMode = next
            // Rebuild the cached diff documents so the new widgets get pristine
            // state (see rebuildDiffDocs) instead of one whose rows/layout the
            // switch already remapped.
            rebuildDiffDocs(state)
            persistSettings(state)
            bump(state)
          }),
        }),
        ui.button({
          key: "refresh",
          text: I18n.T("action.refresh"),
          size: "small",
          disabled: state.refreshing || state.loading,
          onPress: view.Handler(() => {
            void refresh(state)
          }),
        }),
      ]),
      state.error
        ? ui.box({ key: "error", w: "full", ml: 12, mb: 4, px: 10, py: 6, radius: ROW_RADIUS, fill: "status-danger-bg" }, [
            ui.text(state.error, { size: 11, color: "status-danger", wrap: true }),
          ])
        : null,
    ].filter(Boolean) as UiNode[])
  }

  /** The tab badge: the file count on Changes, the stash count on Stash. */
  function tabBadge(tabId: Tab, fileCount: number, stashCount: number): string | undefined {
    if (tabId === "changes" && fileCount > 0) return String(fileCount)
    if (tabId === "stash" && stashCount > 0) return String(stashCount)
    return undefined
  }

  function buildTabs(view, state): UiNode {
    const fileCount = state.overview?.files?.length ?? 0
    const stashCount = state.overview?.stashes ?? 0
    const items = TABS.map((tab) => ({
      id: tab.id,
      label: I18n.T(tab.labelKey),
      badge: tabBadge(tab.id, fileCount, stashCount),
    }))
    return ui.box({ w: "full", px: 8, py: 4, fill: "bg-base" }, [
      ui.tabs({
        key: "tabs",
        w: "full",
        items,
        value: state.tab,
        variant: "underline",
        size: "small",
        onChange: view.Handler((event) => {
          const next = event.value as Tab | undefined
          if (!next || next === state.tab) return
          state.tab = next
          bump(state)
          // Every tab switch reloads all data (user decision 2026-12-31): the
          // bump above paints the new tab immediately, refresh() then updates
          // it in place. refresh() is a no-op while one is already running.
          void refresh(state)
        }),
      }),
    ])
  }

  function buildCommitRow(view, state, index: number): UiNode {
    const commit = state.commits[index]
    if (!commit) return ui.box({})
    const row = state.graph.rows[index]
    const expanded = state.expandedHash === commit.hash
    const isUnpushed = state.unpushed?.unpushed.some((item) => item.hash === commit.hash) ?? false

    const badges: UiNode[] = commit.refs.map((ref) => {
      const full = refLabel(ref)
      return ui.badge({
        key: `${commit.hash}:${ref.kind}:${ref.name}`,
        text: capLabel(full, BADGE_LABEL_MAX),
        variant: refVariant(ref),
        mono: true,
        shrink: false,
        help: full.length > BADGE_LABEL_MAX ? full : undefined,
        helpSide: "top",
      })
    })
    if (isUnpushed) badges.push(ui.badge({ key: `${commit.hash}:unpushed`, text: I18n.T("badge.unpushed"), variant: "warning", shrink: false }))

    const main = ui.row(
      {
        key: `commit:${commit.hash}`,
        w: "full",
        px: 8,
        py: 6,
        gap: 8,
        align: "center",
        radius: ROW_RADIUS,
        fill: expanded ? "surface-selected" : undefined,
        hover: "surface-hover",
        onPress: () => {
          void toggleCommit(state, commit.hash)
        },
      },
      [
        row ? graphCanvas(row, state.graph.lanes) : ui.box({ w: 20, h: GRAPH_ROW_HEIGHT }),
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
          ui.row({ key: `commit-line:${commit.hash}`, w: "full", gap: 6, align: "center" }, [
            ui.text(commit.subject, { size: 12, weight: expanded ? "semibold" : "medium", grow: 1, shrink: true, minW: 0, truncate: true, wrap: false }),
            ...badges,
          ]),
          ui.row({ key: `commit-meta:${commit.hash}`, w: "full", gap: 8 }, [
            ui.text(commit.hash.slice(0, 7), { size: 10, color: "text-weaker", mono: true }),
            ui.text(relativeDate(commit.date), { size: 10, color: "text-weaker" }),
            ui.text(commit.author, { size: 10, color: "text-weaker", truncate: true }),
          ]),
        ]),
      ],
    )

    if (!expanded) return main

    // Expanded: commit details only. The patch renders below the commit list
    // (buildHistory): ui.diffView with a custom DiffDocument needs the plugin's
    // surface render context, which virtual rows do not provide.
    const details = state.details
    const children: UiNode[] = [main]
    const block: UiNode[] = []
    if (state.detailsLoading) {
      block.push(ui.text(I18n.T("history.loadingCommit"), { size: 11, color: "text-weak" }))
    } else if (state.detailsError) {
      block.push(ui.text(state.detailsError, { size: 11, color: "status-danger", wrap: true }))
    } else if (details) {
      block.push(
        ui.text(`${details.author} <${details.email}> · ${formatDate(details.date)}`, { size: 11, color: "text-weak" }),
      )
      if (details.body) block.push(ui.text(details.body, { size: 11, color: "text-weak", wrap: true, selectable: true }))
      if (details.files.length > 0) {
        block.push(
          ui.col({ key: `files:${commit.hash}`, w: "full", gap: 2, mt: 4 }, details.files.map((file) =>
            ui.row(
              {
                key: `${commit.hash}:${file.path}`,
                w: "full",
                px: 6,
                py: 3,
                gap: 6,
                align: "center",
                radius: ROW_RADIUS,
                fill: state.selectedCommitFile === file.path ? "surface-selected" : undefined,
                hover: "surface-hover",
                onPress: () => {
                  void loadCommitFileDiff(state, commit.hash, file.path)
                },
              },
              [
                ui.badge({ key: `${commit.hash}:${file.path}:status`, text: file.status, variant: statusVariant(file.status), mono: true }),
                ui.text(file.path, { size: 11, color: "text-weak", truncate: true }),
              ],
            ),
          )),
        )
      }
    }
    if (block.length > 0) {
      children.push(ui.col({ key: `details:${commit.hash}`, w: "full", px: 10, pb: 8, gap: 6 }, block))
    }
    return ui.col({ key: `commit-block:${commit.hash}`, w: "full", gap: 0 }, children)
  }

  function buildHistory(view, state): UiNode {
    const unpushed = state.unpushed
    const filterRef = state.selectedBranch
    const nodes: UiNode[] = [
      ui.row({ key: "history-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" }, [
        filterRef
          ? ui.row({ key: "branch-filter", gap: 8, align: "center" }, [
              ui.badge({
                key: "branch-filter-badge",
                text: I18n.T("history.filterBadge", { name: filterRef.replace(/^refs\/(heads|remotes)\//, "") }),
                variant: "accent",
                mono: true,
                help: I18n.T("history.filterHelp", { ref: filterRef }),
                helpSide: "top",
              }),
              ui.button({
                key: "branch-filter-clear",
                text: I18n.T("action.clear"),
                size: "small",
                onPress: view.Handler(() => {
                  toggleBranchFilter(state, filterRef)
                }),
              }),
            ])
          : ui.segmented({
              key: "scope",
              items: SCOPES.map((scope) => ({ id: scope.id, label: I18n.T(scope.labelKey) })),
              value: state.scope,
              showLabels: true,
              onChange: view.Handler((event) => {
                const next = event.value as LogScope | undefined
                if (!next || next === state.scope || state.refreshing) return
                state.scope = next
                persistSettings(state)
                void reloadCommits(state)
              }),
            }),
        unpushed
          ? ui.text(
              unpushed.ahead > 0
                ? I18n.T("history.ahead", { count: unpushed.ahead, base: unpushed.base ?? I18n.T("history.theBase") })
                : I18n.T("history.upToDate", { base: unpushed.base ?? I18n.T("history.theBase") }),
              { size: 11, color: unpushed.ahead > 0 ? "status-warning" : "text-weaker", grow: 1, truncate: true },
            )
          : null,
      ].filter(Boolean) as UiNode[]),
    ]
    if (state.overview === null) {
      nodes.push(messageBox(I18n.T("history.notRepo")))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    if (state.loading && state.commits.length === 0) {
      nodes.push(messageBox(I18n.T("history.loading")))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    if (state.commits.length === 0) {
      let emptyMessage: string
      if (filterRef) emptyMessage = I18n.T("history.emptyBranch")
      else if (state.overview?.head) emptyMessage = I18n.T("history.emptyScope")
      else emptyMessage = I18n.T("history.emptyNew")
      nodes.push(messageBox(emptyMessage))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    const list = ui.virtualList({
      key: "commits",
      w: "full",
      grow: 1,
      count: state.commits.length,
      estimatedRowHeight: COMMIT_ROW_HEIGHT,
      version: `${state.version}:${state.commits.length}:${state.scope}:${state.selectedBranch ?? ""}`,
      rowKey: (index) => state.commits[index]?.hash ?? String(index),
      renderRow: (index) => buildCommitRow(view, state, index),
    })
    // Per-commit patch below the list — outside the virtualList, like the Changes
    // tab: a custom DiffDocument only renders inside the plugin's surface render
    // pass (ui.diffView resolves its owning plugin from the render context, which
    // virtual rows do not carry).
    //
    // The split divider is the patch pane's top edge: pointer-drag (or Shift+Arrow)
    // resizes it; onResize only bumps so the re-render reads back the height the
    // host persisted (see splitResizeHandler). Children are positional:
    // [list pane, diff pane] (the docs' { first, second } names the roles).
    // With a file selected in the expanded commit, the pane shows that file's
    // patch (loading/error included); otherwise the whole-commit patch. A
    // multi-file commit whose combined patch is over the DiffDocument bound
    // stays navigable file by file.
    const fileSelected = state.selectedCommitFile !== undefined
    const paneChildren: UiNode[] = []
    if (fileSelected) {
      if (state.commitFileDiffLoading) paneChildren.push(ui.text(I18n.T("changes.loadingDiff"), { size: 11, color: "text-weak" }))
      if (state.commitFileDiffError) paneChildren.push(ui.text(state.commitFileDiffError, { size: 11, color: "status-danger", wrap: true }))
    }
    const diff = fileSelected
      ? diffPane("commit-file-diff", state.commitFileDiffDoc, state.commitFileDiffText, state.diffMode)
      : diffPane("commit-diff", state.commitDiffDoc, state.commitDiffText, state.diffMode)
    if (diff) paneChildren.push(diff)
    if (fileSelected || diff) {
      nodes.push(
        ui.splitPane(
          { key: "history-split", dir: "vertical", size: paneSizeOf(state, "history-split"), minSize: SPLIT_LIST_MIN_SIZE, onResize: splitResizeHandler(view, state, "history-split") },
          [
            list,
            ui.box(
              { key: "commit-diff-wrap", w: "full", grow: 1, ml: 10, mb: 10, border: "border-weak", borderWidth: 1, radius: ROW_RADIUS, clip: true },
              [ui.col({ w: "full", grow: 1, px: 10, py: 8, gap: 6 }, paneChildren)],
            ),
          ],
        ),
      )
    } else {
      nodes.push(list)
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
  }

  function buildFileRow(view, state, index: number): UiNode {
    const entries = fileEntries(state)
    const entry = entries[index]
    if (!entry) return ui.box({})
    const selected = state.selectedFile === entry.key
    const letter = fileStatusLetter(entry.file, entry.section)
    return ui.row(
      {
        key: `file:${entry.key}`,
        w: "full",
        px: 10,
        py: 5,
        gap: 8,
        align: "center",
        radius: ROW_RADIUS,
        fill: selected ? "surface-selected" : undefined,
        hover: "surface-hover",
        onPress: () => {
          void loadFileDiff(state, entry)
        },
      },
      [
        ui.badge({ key: `file-status:${entry.key}`, text: letter, variant: statusVariant(letter), mono: true }),
        ui.text(entry.file.path, { size: 12, grow: 1, truncate: true }),
        entry.file.origPath
          ? ui.text(I18n.T("file.from", { path: entry.file.origPath }), { size: 10, color: "text-weaker", truncate: true })
          : null,
      ].filter(Boolean) as UiNode[],
    )
  }

  function buildChanges(view, state): UiNode {
    const nodes: UiNode[] = []
    if (state.overview === null) {
      nodes.push(messageBox(I18n.T("common.notRepo")))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    const overview = state.overview
    if (overview) {
      const facts: UiNode[] = []
      if (overview.upstream) facts.push(ui.text(I18n.T("changes.tracks", { name: overview.upstream }), { size: 11, color: "text-weak" }))
      if (overview.defaultBranch) facts.push(ui.text(I18n.T("changes.default", { name: overview.defaultBranch }), { size: 11, color: "text-weaker" }))
      nodes.push(
        ui.row({ key: "changes-meta", w: "full", px: 12, pb: 6, gap: 10 }, facts.length > 0 ? facts : [ui.text(I18n.T("changes.cleanCheckout"), { size: 11, color: "text-weaker" })]),
      )
    }
    const entries = fileEntries(state)
    const list: UiNode =
      entries.length === 0
        ? messageBox(state.loading ? I18n.T("changes.loading") : I18n.T("changes.clean"))
        : ui.virtualList({
            key: "files",
            w: "full",
            grow: 1,
            count: entries.length,
            estimatedRowHeight: FILE_ROW_HEIGHT,
            version: `${state.version}:${entries.length}`,
            rowKey: (index) => entries[index]?.key ?? String(index),
            renderRow: (index) => buildFileRow(view, state, index),
          })
    // Diff pane for the selected file, below the list in a resizable split (the
    // divider is its top edge; the host persists a dragged height per pane key).
    const pane: UiNode[] = []
    if (state.fileDiffLoading) pane.push(ui.text(I18n.T("changes.loadingDiff"), { size: 11, color: "text-weak" }))
    if (state.fileDiffError) pane.push(ui.text(state.fileDiffError, { size: 11, color: "status-danger", wrap: true }))
    const diff = diffPane("file-diff", state.fileDiffDoc, state.fileDiffText, state.diffMode)
    if (diff) pane.push(diff)
    if (pane.length > 0) {
      nodes.push(
        ui.splitPane(
          { key: "changes-split", dir: "vertical", size: paneSizeOf(state, "changes-split"), minSize: SPLIT_LIST_MIN_SIZE, onResize: splitResizeHandler(view, state, "changes-split") },
          [
            list,
            ui.box(
              { key: "file-diff-wrap", w: "full", grow: 1, ml: 10, mb: 10, border: "border-weak", borderWidth: 1, radius: ROW_RADIUS, clip: true },
              [ui.col({ w: "full", grow: 1, px: 10, py: 8, gap: 6 }, pane)],
            ),
          ],
        ),
      )
    } else {
      nodes.push(list)
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
  }

  function buildBranchRow(view, state, index: number): UiNode {
    const branch = state.branches[index]
    if (!branch) return ui.box({})
    const selected = state.selectedBranch === branchRefOf(branch)
    const badges: UiNode[] = []
    if (branch.current) badges.push(ui.badge({ key: `branch:${branch.name}:current`, text: I18n.T("badge.current"), variant: "accent", shrink: false }))
    if (branch.gone) badges.push(ui.badge({ key: `branch:${branch.name}:gone`, text: I18n.T("badge.gone"), variant: "warning", shrink: false }))
    if (branch.ahead > 0 || branch.behind > 0) {
      badges.push(
        ui.badge({
          key: `branch:${branch.name}:ab`,
          text: `↑${branch.ahead} ↓${branch.behind}`,
          variant: branch.behind > 0 ? "warning" : "subtle",
          mono: true,
          shrink: false,
        }),
      )
    }
    return ui.row(
      {
        key: `branch-row:${branch.name}`,
        w: "full",
        px: 10,
        py: 6,
        gap: 8,
        align: "center",
        radius: ROW_RADIUS,
        hover: "surface-hover",
        fill: selected ? "surface-selected" : undefined,
        onPress: () => {
          toggleBranchFilter(state, branchRefOf(branch))
        },
      },
      [
        ui.col({ w: "full", grow: 1, gap: 2 }, [
          ui.row({ key: `branch-line:${branch.name}`, w: "full", gap: 6, align: "center" }, [
            ui.text(branch.name, {
              size: 12,
              weight: branch.current ? "semibold" : "medium",
              mono: true,
              grow: 1,
              shrink: true,
              minW: 0,
              truncate: true,
              wrap: false,
              help: branch.name,
              helpSide: "top",
            }),
            ...badges,
            branch.remote
              ? ui.badge({ key: `branch:${branch.name}:remote`, text: I18n.T("badge.remote"), variant: "neutral", shrink: false })
              : null,
          ].filter(Boolean) as UiNode[]),
          ui.row({ key: `branch-meta:${branch.name}`, w: "full", gap: 8 }, [
            ui.text(branch.sha, { size: 10, color: "text-weaker", mono: true }),
            ui.text(relativeDate(branch.date), { size: 10, color: "text-weaker" }),
            ui.text(branch.upstream ? I18n.T("branch.tracks", { name: branch.upstream }) : I18n.T("branch.noUpstream"), { size: 10, color: "text-weaker", truncate: true }),
          ]),
        ]),
      ],
    )
  }

  function buildBranches(view, state): UiNode {
    const nodes: UiNode[] = []
    if (state.overview === null) {
      nodes.push(messageBox(I18n.T("common.notRepo")))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    if (state.branches.length === 0) {
      nodes.push(messageBox(I18n.T("branches.empty")))
    } else {
      nodes.push(
        ui.virtualList({
          key: "branches",
          w: "full",
          grow: 1,
          count: state.branches.length,
          estimatedRowHeight: BRANCH_ROW_HEIGHT,
          version: `${state.version}:${state.branches.length}:${state.selectedBranch ?? ""}`,
          rowKey: (index) => state.branches[index]?.name ?? String(index),
          renderRow: (index) => buildBranchRow(view, state, index),
        }),
      )
    }
    const selectedBranch = state.branches.find((item) => branchRefOf(item) === state.selectedBranch)
    if (selectedBranch) {
      nodes.push(
        ui.box(
          { key: "branch-details", w: "full", border: "border-weak", borderWidth: 1, radius: ROW_RADIUS },
          [
            ui.col({ w: "full", gap: 4, px: 12, py: 8 }, [
              ui.row({ key: "branch-details-head", w: "full", gap: 8, align: "center" }, [
                ui.text(selectedBranch.name, {
                  size: 13,
                  weight: "semibold",
                  mono: true,
                  grow: 1,
                  shrink: true,
                  minW: 0,
                  truncate: true,
                  help: branchRefOf(selectedBranch),
                  helpSide: "top",
                }),
                ui.badge({
                  key: "branch-details-kind",
                  text: selectedBranch.remote ? "remote" : "local",
                  variant: "neutral",
                  shrink: false,
                }),
                selectedBranch.current
                  ? ui.badge({ key: "branch-details-current", text: I18n.T("badge.current"), variant: "accent", shrink: false })
                  : null,
              ].filter(Boolean) as UiNode[]),
              ui.text(`${selectedBranch.sha.slice(0, 7)} ${selectedBranch.subject}`, {
                size: 11,
                color: "text-weak",
                mono: true,
                wrap: true,
              }),
              ui.text(
                [
                  formatDate(selectedBranch.date),
                  selectedBranch.upstream ? I18n.T("branch.upstream", { name: selectedBranch.upstream }) : I18n.T("branch.noUpstream"),
                  trackingSummary(selectedBranch),
                ].join(" · "),
                { size: 11, color: "text-weaker", wrap: true },
              ),
            ]),
          ],
        ),
      )
    }
    if (state.tags.length > 0) {
      nodes.push(
        ui.col(
          { key: "tags", w: "full", gap: 2, px: 12, py: 8 },
          [
            ui.text(I18n.T("branches.tags", { count: state.tags.length }), { size: 11, weight: "semibold", color: "text-weak" }),
            ...state.tags.map((tag) =>
              ui.row({ key: `tag:${tag.name}`, w: "full", gap: 8, align: "center" }, [
                ui.badge({ key: `tag:${tag.name}:badge`, text: tag.name, variant: "warning", mono: true }),
                ui.text(tag.target.slice(0, 7), { size: 10, color: "text-weaker", mono: true }),
                ui.text(relativeIsoDate(tag.date), { size: 10, color: "text-weaker" }),
                ui.text(tag.subject, { size: 10, color: "text-weaker", grow: 1, truncate: true }),
              ]),
            ),
          ],
        ),
      )
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
  }

  function buildStash(view, state): UiNode {
    const nodes: UiNode[] = []
    if (state.overview === null) {
      nodes.push(messageBox(I18n.T("common.notRepo")))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    let list: UiNode
    if (state.stashes.length === 0) {
      list = messageBox(I18n.T("stash.empty"))
    } else {
      list = ui.virtualList({
        key: "stash-list",
        w: "full",
        grow: 1,
        count: state.stashes.length,
        estimatedRowHeight: STASH_ROW_HEIGHT,
        version: `${state.version}:${state.stashes.length}:${state.selectedStash ?? ""}`,
        rowKey: (index) => state.stashes[index]?.selector ?? String(index),
        renderRow: (index) => buildStashRow(view, state, index),
      })
    }
    const pane: UiNode[] = []
    if (state.stashPreviewLoading) pane.push(ui.text(I18n.T("stash.loadingPreview"), { size: 11, color: "text-weak" }))
    if (state.stashPreviewError) pane.push(ui.text(state.stashPreviewError, { size: 11, color: "status-danger", wrap: true }))
    const preview = state.stashPreview
    if (preview) {
      if (preview.stat) pane.push(ui.text(preview.stat, { size: 11, color: "text-weak", mono: true, wrap: true }))
      const diff = diffPane("stash-diff", state.stashDiffDoc, preview.patch, state.diffMode)
      if (diff) pane.push(diff)
    }
    if (pane.length > 0) {
      nodes.push(
        ui.splitPane(
          { key: "stash-split", dir: "vertical", size: paneSizeOf(state, "stash-split"), minSize: SPLIT_LIST_MIN_SIZE, onResize: splitResizeHandler(view, state, "stash-split") },
          [
            list,
            ui.box(
              { key: "stash-preview-wrap", w: "full", grow: 1, ml: 10, mb: 10, border: "border-weak", borderWidth: 1, radius: ROW_RADIUS, clip: true },
              [ui.col({ w: "full", grow: 1, px: 10, py: 8, gap: 6 }, pane)],
            ),
          ],
        ),
      )
    } else {
      nodes.push(list)
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
  }

  function buildStashRow(view, state, index: number): UiNode {
    const stash = state.stashes[index]
    if (!stash) return ui.box({})
    const selected = state.selectedStash === stash.selector
    // Align the selector badges: the font is monospace, so trailing-space-padding
    // every label to the longest selector's width (stash@{length-1}) makes all
    // badges equal and the message column start at the same x on every row.
    // Display-only: the text stays the real git selector (spaces only), so
    // stash.selector (preview/copy) and git's stash@{N} remain exact.
    const padTo = `stash@{${Math.max(0, state.stashes.length - 1)}}`.length
    return ui.row(
      {
        key: `stash:${stash.selector}`,
        w: "full",
        px: 8,
        py: 6,
        gap: 8,
        align: "center",
        radius: ROW_RADIUS,
        fill: selected ? "surface-selected" : undefined,
        hover: "surface-hover",
        onPress: () => {
          void loadStashPreview(state, stash.selector)
        },
      },
      [
        ui.badge({ key: `stash:${stash.selector}:badge`, text: stash.selector.padEnd(padTo), variant: "subtle", mono: true }),
        ui.text(stash.message, { size: 12, grow: 1, truncate: true }),
        ui.text(relativeIsoDate(stash.date), { size: 10, color: "text-weaker" }),
      ],
    )
  }

  function buildHelp(view, state): UiNode {
    // Spacing per the user's spec: a blank line after the title, two after the
    // intro, one between sections. Margins instead of a uniform column gap, so a
    // heading and its body stay tightly paired.
    const nodes: UiNode[] = [
      ui.text(I18n.T("help.title"), { size: 18, weight: "semibold", mb: HELP_BLANK_LINE }),
      ui.text(I18n.T("help.intro"), { size: 14, color: "text-weak", wrap: true, mb: HELP_BLANK_LINE * 2 }),
    ]
    for (const section of HELP_SECTIONS) {
      nodes.push(
        ui.text(I18n.T(section[0]), { size: 15, weight: "semibold" }),
        ui.text(I18n.T(section[1]), { size: 14, color: "text-weak", wrap: true, mb: HELP_BLANK_LINE }),
      )
    }
    // The help content outgrows small windows; scrollY lets the column
    // scroll the overflow (the data tabs scroll through ui.virtualList instead).
    // The scroll viewport must be a ui.col: ui.box builds a bare el (nodes.rs
    // maps BOX to el, COL to col), not a flex column container — v1 kept the
    // box and scrolling did not work (user-tested). This mirrors the media
    // plugin's proven "media-list" viewport (col + grow + minH: 0 + scrollY).
    // minH: 0 on every flex level: a flex item's min-height defaults to auto =
    // content height, which would grow the viewport past the panel (the host's
    // panel-body clips at min_h(0) + soft clip) instead of overflowing inside
    // itself — the same escape the badge rows use with minW: 0, and what the
    // desktop's own scroll views do (connect-screen pairs scroll with
    // min_h(0)).
    return ui.col({ w: "full", grow: 1, gap: 0, minH: 0 }, [
      ui.col({ key: "help-scroll", w: "full", grow: 1, scrollY: true, minH: 0 }, [
        ui.col({ w: "full", px: 12, py: 10, gap: 0 }, nodes),
      ]),
    ])
  }

  function buildPanel(view, state): UiNode {
    let body: UiNode
    if (state.tab === "history") body = buildHistory(view, state)
    else if (state.tab === "changes") body = buildChanges(view, state)
    else if (state.tab === "branches") body = buildBranches(view, state)
    else if (state.tab === "stash") body = buildStash(view, state)
    else body = buildHelp(view, state)
    // minH: 0 — this root column is a flex item of the host's panel-body;
    // without it the min-height:auto floor (= content height) would grow the
    // body past the panel instead of handing the remainder to the scroll
    // chain below. Data tabs are unaffected: their bodies are definite-sized
    // widgets (virtualList / splitPane), not content-height columns.
    return ui.col({ w: "full", grow: 1, gap: 0, minH: 0 }, [
      buildHeader(view, state),
      buildTabs(view, state),
      body,
    ])
  }

  // -----------------------------------------------------------------------
  // Registration.
  // -----------------------------------------------------------------------

  ctx.AddCommand({
    id: "toggle",
    title: I18n.T("command.toggle"),
    run: () => Layout.TogglePanel("main"),
  })

  ctx.AddPanel({
    id: "main",
    title: I18n.T("app.title"),
    description: I18n.T("app.description"),
    wide: true,
    onFocus: (props: PanelProps) => {
      const state = stateFor(props)
      if (!state.started) {
        ensureStarted(state)
        return
      }
      // Cheap re-check when the panel is focused again after a while.
      if (!state.refreshing && Date.now() - state.loadedAt > REFRESH_AFTER_MS) {
        void refresh(state)
      }
    },
    render: (view, props: PanelProps) => {
      const state = stateFor(props)
      ensureStarted(state)
      return view.Memo("git-panel", `${state.version}`, () => buildPanel(view, state))
    },
  })
})
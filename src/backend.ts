// Every read-only git operation, in one place. SAFETY MODEL (AGENTS.md §3):
// all git access goes through spawn(command, args[]) below — argument arrays,
// never a shell string, never shell: true. There is no write path here at
// all: no method mutates the repository, and the environment forbids prompts
// and optional index locks.
//
// Adapted from the audited fork tsjworldcode/opencode-github-panel@0.8.3
// (MIT): its backend minus the GitHub surface, the write/mutate queues and
// the worktree support.

import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { basename, delimiter, isAbsolute, join } from "node:path"
import type { Branch, Commit, CommitDetails, CommitFile, LogScope, Overview, Stash, StashPreview, Tag, Unpushed } from "./types"
import { BRANCH_FORMAT, FIELD, LOG_FORMAT, TAG_FORMAT, parseBranches, parseLog, parseStashes, parseStatus, parseTags } from "./git"

/** Read-only local git is fast; a minute still bounds a pathological repository. (The fork used 5 minutes, but only because its network commands needed it.) */
const TIMEOUT = 60_000
/** Output cap per command, from the fork's audited backend. */
const MAX_OUTPUT = 64 * 1024 * 1024
/** Upper bound for one `log` call; the RPC schema caps at the same value. */
const LOG_LIMIT_MAX = 500
/** How many unpushed commits to list, from the fork's outgoing method. */
const UNPUSHED_LIMIT = 50
/** Untracked-file diffs shown per request, from the fork's diff method. */
const UNTRACKED_DIFF_LIMIT = 20

export interface Backend {
  /** The repository header; null when `cwd` is not a git repository. */
  overview(cwd: string, signal?: AbortSignal): Promise<Overview | null>
  log(cwd: string, scope: LogScope, limit: number, branch?: string, signal?: AbortSignal): Promise<Commit[]>
  branches(cwd: string, signal?: AbortSignal): Promise<Branch[]>
  tags(cwd: string, signal?: AbortSignal): Promise<Tag[]>
  show(cwd: string, hash: string, signal?: AbortSignal): Promise<CommitDetails>
  /** The working-tree, staged or untracked diff of one path, as a unified patch. */
  diff(cwd: string, path: string, staged: boolean, untracked: boolean, signal?: AbortSignal): Promise<string>
  /** One commit's patch; a merge shows the diff against its first parent. With
   *  `file`, the patch is limited to that one path (the History tab's per-file view). */
  commitDiff(cwd: string, hash: string, file?: string, signal?: AbortSignal): Promise<string>
  unpushed(cwd: string, signal?: AbortSignal): Promise<Unpushed>
  stashList(cwd: string, signal?: AbortSignal): Promise<Stash[]>
  stashShow(cwd: string, selector: string, signal?: AbortSignal): Promise<StashPreview>
}

export function createBackend(): Backend {
  const env = environment()

  const run = (
    command: string,
    args: readonly string[],
    cwd: string,
    options: { signal?: AbortSignal; ok?: (code: number) => boolean; quiet?: boolean } = {},
  ) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        // Its own session on POSIX: with no controlling terminal, a subprocess fails instead of waiting for an
        // answer on the server's terminal, and the whole process group can be stopped at once.
        detached: process.platform !== "win32",
      })
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      const state = { size: 0, stopped: "", settled: false }
      const stop = (reason: string) => {
        if (state.stopped) return
        state.stopped = reason
        kill(child)
      }
      const signal = options.signal
      const timer = setTimeout(() => stop(`\`${command} ${args[0]}\` did not finish within ${TIMEOUT / 1000} seconds.`), TIMEOUT)
      const abort = () => stop("Cancelled.")
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      const collect = (into: Buffer[]) => (chunk: Buffer) => {
        state.size += chunk.length
        if (state.size > MAX_OUTPUT) return stop(`\`${command} ${args[0]}\` printed more than ${MAX_OUTPUT / 1024 / 1024} MB.`)
        into.push(chunk)
      }
      child.stdout?.on("data", collect(stdout))
      child.stderr?.on("data", collect(stderr))
      const finish = (code: number | null, error?: NodeJS.ErrnoException) => {
        if (state.settled) return
        state.settled = true
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        const out = Buffer.concat(stdout).toString("utf8")
        if (!error && !state.stopped && code !== null && (options.ok ?? ((value) => value === 0))(code)) return resolve(out)
        const output = Buffer.concat(stderr).toString("utf8").trim() || out.trim()
        const message =
          state.stopped ||
          (error ? spawnError(command, cwd, error) : "") ||
          (output.length > 4000 ? `${output.slice(0, 4000)}\n…` : output) ||
          `\`${command} ${args[0]}\` failed with exit code ${code}.`
        if (!signal?.aborted && !options.quiet) console.warn("[git-panel] command failed", { command, args, cwd, message })
        reject(new Error(message))
      }
      child.on("error", (error) => finish(null, error))
      child.on("close", (code) => finish(code))
    })

  const git = (cwd: string, args: readonly string[], signal?: AbortSignal) => run("git", args, cwd, { signal })
  /** A question whose failure is an answer, such as a ref that does not exist: empty output, and nothing logged. */
  const probe = (cwd: string, args: readonly string[], signal?: AbortSignal) =>
    run("git", args, cwd, { signal, quiet: true }).catch(() => "")

  interface Folders {
    root: string
    gitDir: string
    common: string
  }

  /** The checkout's folders, or null when `cwd` is not a git repository. */
  const foldersOf = async (cwd: string, signal?: AbortSignal): Promise<Folders | null> => {
    const top = (await probe(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], signal))
      .trim()
      .split(/\r?\n/)
    const [root, gitDir, common] = top
    if (!root || !gitDir) return null
    return { root, gitDir, common: !common ? gitDir : isAbsolute(common) ? common : join(cwd, common) }
  }

  /** The configured remote to compare with: origin when present, else the first. */
  const remoteName = async (cwd: string, signal?: AbortSignal): Promise<string | null> => {
    const names = (await probe(cwd, ["remote"], signal)).split("\n").filter(Boolean)
    return names.find((name) => name === "origin") ?? names[0] ?? null
  }

  /** The default branch: the remote's HEAD when that is set locally, else a local main or master. No network. */
  const defaultBranch = async (cwd: string, remote: string | null, signal?: AbortSignal): Promise<string | null> => {
    if (remote) {
      const symbolic = (await probe(cwd, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], signal)).trim()
      if (symbolic) return symbolic.slice(remote.length + 1)
    }
    const local = (await probe(cwd, ["branch", "--list", "main", "master", "--format=%(refname:short)"], signal))
      .split("\n")
      .filter(Boolean)
    return local.includes("main") ? "main" : (local[0] ?? null)
  }

  /** The default branch as a ref to compare with: the remote's copy when there is one, which a fetch keeps current. */
  const baseRef = async (cwd: string, signal?: AbortSignal): Promise<{ name: string; ref: string } | null> => {
    const remote = (await remoteName(cwd, signal)) ?? "origin"
    const name = await defaultBranch(cwd, remote, signal)
    if (!name) return null
    const tracked = (await probe(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${name}`], signal)).trim()
    return { name, ref: tracked ? `${remote}/${name}` : name }
  }

  /** An in-progress operation from the git dir's state files; `git am` also uses rebase-apply, so check `applying` first. */
  function operation(gitDir: string): Overview["operation"] {
    if (existsSync(join(gitDir, "rebase-apply", "applying"))) return "am"
    if (existsSync(join(gitDir, "rebase-merge")) || existsSync(join(gitDir, "rebase-apply"))) return "rebase"
    if (existsSync(join(gitDir, "MERGE_HEAD"))) return "merge"
    if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick"
    if (existsSync(join(gitDir, "REVERT_HEAD"))) return "revert"
    return null
  }

  return {
    overview: async (cwd, signal) => {
      const folders = await foldersOf(cwd, signal)
      // Not a git repository: the RPC returns null and the GUI shows its "no repository" state.
      if (!folders) return null
      const [status, stashes, remote] = await Promise.all([
        git(cwd, ["status", "--porcelain=v2", "--branch", "-z"], signal),
        // The stash reflog has a line per stash, so no git process; a worktree shares its repository's.
        readFile(join(folders.common, "logs", "refs", "stash"), "utf8").then(
          (text) => text.split("\n").filter(Boolean).length,
          () => 0,
        ),
        remoteName(cwd, signal),
      ])
      const parsed = parseStatus(status)
      return {
        root: folders.root,
        name: basename(folders.root),
        branch: parsed.branch.branch,
        head: parsed.branch.head,
        upstream: parsed.branch.upstream,
        ahead: parsed.branch.ahead,
        behind: parsed.branch.behind,
        operation: operation(folders.gitDir),
        defaultBranch: await defaultBranch(cwd, remote, signal),
        stashes,
        files: parsed.files,
      }
    },

    log: async (cwd, scope, limit, branch, signal) => {
      const count = Math.min(LOG_LIMIT_MAX, Math.max(1, Math.floor(limit) || 1))
      // An explicit branch filter (the Branches-tab selection) wins over the
      // scope selector: git log <ref> lists the commits reachable from it.
      const ref = branch ? branchRef(branch) : null
      const args = ["log", "--topo-order", "--decorate=full", "--no-show-signature", `--format=${LOG_FORMAT}`, `-n${count}`]
      const refs = async () => {
        if (ref) return [ref]
        if (scope === "current") return ["HEAD"]
        if (scope === "all") return ["--branches", "--remotes", "--tags", "HEAD"]
        // Local branches and their upstreams: the user's own work, without every remote branch of a busy repository.
        const upstreams = (await probe(cwd, ["for-each-ref", "--format=%(upstream)", "refs/heads"], signal))
          .split("\n")
          .filter((ref, index, all) => ref.startsWith("refs/remotes/") && all.indexOf(ref) === index)
        return ["--branches", "--tags", "HEAD", ...upstreams]
      }
      // `--` keeps a file named like a ref, such as HEAD, from making the arguments ambiguous. A repository without
      // commits fails `git log`; an empty list is the answer there.
      return parseLog(await git(cwd, [...args, ...(await refs()), "--"], signal).catch(() => ""))
    },

    branches: async (cwd, signal) =>
      parseBranches(
        await git(cwd, ["for-each-ref", "--sort=-committerdate", `--format=${BRANCH_FORMAT}`, "refs/heads", "refs/remotes"], signal),
      ),

    tags: async (cwd, signal) =>
      parseTags(await git(cwd, ["for-each-ref", "--sort=-creatordate", `--format=${TAG_FORMAT}`, "refs/tags"], signal)),

    show: async (cwd, hash, signal) => {
      const sha = commitHash(hash)
      const [meta, files] = await Promise.all([
        git(cwd, ["show", "-s", "--no-show-signature", "--format=%H%x1f%an%x1f%ae%x1f%at%x1f%B", sha, "--"], signal),
        // A merge shows what it brought into its first parent, as GitHub does; diff-tree shows nothing for merges.
        git(
          cwd,
          ["show", "--format=", "--no-show-signature", "--no-color", "--no-ext-diff", "--name-status", "-z", "-M", "-m", "--first-parent", sha, "--"],
          signal,
        ),
      ])
      const [full, author, email, date, ...body] = meta.split(FIELD)
      const tokens = files.split("\0").filter(Boolean)
      const changed: CommitFile[] = []
      for (let i = 0; i < tokens.length; i++) {
        const status = tokens[i] ?? ""
        const renamed = status.startsWith("R") || status.startsWith("C")
        const path = renamed ? tokens[i + 2] : tokens[i + 1]
        i += renamed ? 2 : 1
        if (path) changed.push({ status: status[0] ?? "M", path })
      }
      return {
        hash: full ?? sha,
        author: author ?? "",
        email: email ?? "",
        date: Number(date ?? 0),
        body: body.join(FIELD).trim(),
        files: changed,
      }
    },

    diff: async (cwd, path, staged, untracked, signal) => {
      if (untracked) {
        // An untracked folder is listed as one entry; show the diffs of the files inside it.
        const files = path.endsWith("/")
          ? (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", pathspec(path)], signal)).split("\0").filter(Boolean)
          : [path]
        const diffs = await Promise.all(
          files.slice(0, UNTRACKED_DIFF_LIMIT).map((file) =>
            // `--no-index` exits 1 when the files differ, which they always do here; its stdout is the diff.
            run("git", ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-index", "--", "/dev/null", file], cwd, {
              signal,
              ok: (value) => value <= 1,
            }).catch(() => ""),
          ),
        )
        return diffs.join("") + (files.length > UNTRACKED_DIFF_LIMIT ? `\n… ${files.length - UNTRACKED_DIFF_LIMIT} more files\n` : "")
      }
      return git(
        cwd,
        ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", ...(staged ? ["--cached"] : []), "--", pathspec(path)],
        signal,
      )
    },

    commitDiff: async (cwd, hash, file, signal) => {
      const sha = commitHash(hash)
      // Same first-parent view as `show`: a merge's patch is the diff against its first parent.
      // A `file` limits the patch to that one path — the same literal top-anchored
      // pathspec the `diff` method uses, so a path can never become a git option.
      return git(
        cwd,
        [
          "-c", "core.quotePath=false", "show", "--format=", "--no-show-signature", "--no-color", "--no-ext-diff",
          "--patch", "-M", "-m", "--first-parent", sha, "--", ...(file ? [pathspec(file)] : []),
        ],
        signal,
      )
    },

    unpushed: async (cwd, signal) => {
      const [remotes, base] = await Promise.all([
        probe(cwd, ["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes"], signal),
        baseRef(cwd, signal),
      ])
      // Without remote branches every commit would count as unpushed.
      const unpushed = remotes.trim()
        ? parseLog(
            await probe(
              cwd,
              ["log", "--decorate=full", "--no-show-signature", `--format=${LOG_FORMAT}`, `-n${UNPUSHED_LIMIT}`, "HEAD", "--not", "--remotes", "--"],
              signal,
            ),
          )
        : []
      const ahead = base ? Number((await probe(cwd, ["rev-list", "--count", `${base.ref}..HEAD`, "--"], signal)).trim()) || 0 : 0
      return { unpushed, base: base?.name ?? null, ahead }
    },

    stashList: async (cwd, signal) => parseStashes(await git(cwd, ["stash", "list", "--format=%gd%x1f%cI%x1f%gs"], signal)),

    stashShow: async (cwd, selector, signal) => {
      const sel = stashSelector(selector)
      // Newer git supports --include-untracked on stash show; older versions fail and fall back to the plain form.
      const show = async (args: readonly string[]) => {
        try {
          return await git(cwd, ["stash", "show", "--include-untracked", ...args, sel], signal)
        } catch {
          return await git(cwd, ["stash", "show", ...args, sel], signal)
        }
      }
      const [stat, patch] = await Promise.all([show(["--stat"]), show(["-p"])])
      return { selector: sel, stat, patch }
    },
  }
}

/** A commit hash from the GUI: full or abbreviated hex, never an option or another ref. */
function commitHash(value: string) {
  if (!/^[0-9a-f]{4,40}$/i.test(value)) throw new Error(`"${value}" is not a commit hash.`)
  return value
}

/** A stash selector as `git stash` takes it: only `stash@{N}`, never an option or another ref. */
function stashSelector(selector: string) {
  if (!/^stash@\{\d+\}$/.test(selector)) throw new Error(`"${selector}" is not a stash.`)
  return selector
}

function branchRef(value: string) {
  // Only fully-qualified refs, as the Branches tab builds them. The character
  // class keeps out leading dashes, rev syntax (~ ^ : ? *) and whitespace; a
  // ref can never become a git option because it starts with "refs/". The RPC
  // validator's pattern checks are disabled by default, so this is the gate.
  const match = /^refs\/(heads|remotes)\/(.+)$/.exec(value)
  const rest = match ? match[2] : null
  if (!rest || rest.includes("..") || /(^|\/)\./.test(rest) || rest.endsWith("/") || /[^A-Za-z0-9._\/-]/.test(rest)) {
    throw new Error(`"${value}" is not a branch ref.`)
  }
  return value
}

/** A path from `git status` as a pathspec: relative to the top of the work tree, with `*` and `[` taken literally. */
function pathspec(path: string) {
  return `:(top,literal)${path}`
}

function kill(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill())
    return
  }
  // The child leads its own process group; stop what it started too. A group that already exited throws ESRCH.
  try {
    process.kill(-child.pid, "SIGTERM")
  } catch {
    child.kill("SIGTERM")
  }
}

function spawnError(command: string, cwd: string, error: NodeJS.ErrnoException) {
  // A missing working directory fails with the same ENOENT as a missing command.
  if (error.code === "ENOENT" && !existsSync(cwd)) return `The directory ${cwd} does not exist.`
  if (error.code === "ENOENT") return `${command} is not installed or not on PATH.`
  return error.message
}

/** The desktop app loads the login shell's environment; GUI launches can still miss common bin directories. */
function environment(): NodeJS.ProcessEnv {
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
  const path = [...(process.env.PATH ?? "").split(delimiter), ...extra].filter(
    (item, index, all) => item && all.indexOf(item) === index,
  )
  return {
    ...process.env,
    PATH: path.join(delimiter),
    // Nothing here may prompt or write: no credential asks, no editor, no optional index locks.
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    NO_COLOR: "1",
    LANG: "C",
    LC_ALL: "C",
  }
}

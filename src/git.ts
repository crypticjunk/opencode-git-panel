// Pure parsers for git's machine-readable outputs — no I/O, no processes.
//
// Adapted from the audited fork tsjworldcode/opencode-github-panel@0.8.3
// (MIT): the read-only local-git subset. The GitHub parsers (pull requests,
// issues, GraphQL items) and the worktree parsers are out of scope and were
// not adapted.
//
// NOTE — the two separator escapes below are NOT a typo, do not "unify" them:
// `git log --format` expands the hex escape `%x1f` to 0x1f but prints `%1f`
// literally, while `git for-each-ref --format` does the reverse (`%1f` gives
// 0x1f, `%x1f` prints literally). Verified on git 2.x in this container on
// 2026-12-30; the fork uses the same split.

import type { Branch, Commit, FileChange, Ref, Stash, Tag } from "./types"

/** Unit separator between the fields of one git --format record. */
export const FIELD = "\x1f"
/** Record separator between git log records. */
export const RECORD = "\x1e"

/** For `git log --format` (and `git stash list --format`): hex escapes work there. */
export const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%s", "%D"].join("%x1f") + "%x1e"

/** For `git for-each-ref --format`: the short escape works there, not the hex one. */
export const BRANCH_FORMAT = [
  "%(refname)",
  "%(objectname:short)",
  "%(upstream:short)",
  "%(upstream:track,nobracket)",
  "%(committerdate:unix)",
  "%(contents:subject)",
  "%(HEAD)",
].join("%1f")

export const TAG_FORMAT = ["%(refname:short)", "%(objectname)", "%(*objectname)", "%(creatordate:iso-strict)", "%(subject)"].join("%1f")

export interface StatusBranch {
  head: string | null
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
}

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseStatus(output: string) {
  const tokens = output.split("\0")
  const branch: StatusBranch = { head: null, branch: null, upstream: null, ahead: 0, behind: 0 }
  const files: FileChange[] = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.startsWith("# ")) {
      const [key, ...rest] = token.slice(2).split(" ")
      const value = rest.join(" ")
      if (key === "branch.oid") branch.head = value === "(initial)" ? null : value
      if (key === "branch.head") branch.branch = value === "(detached)" ? null : value
      if (key === "branch.upstream") branch.upstream = value
      if (key === "branch.ab") {
        const match = /^\+(\d+) -(\d+)$/.exec(value)
        branch.ahead = Number(match?.[1] ?? 0)
        branch.behind = Number(match?.[2] ?? 0)
      }
      continue
    }
    const kind = token[0]
    if (kind === "?") {
      files.push(change(token.slice(2), null, ".", "?", false, true))
      continue
    }
    if (kind === "1") {
      const parts = token.split(" ")
      const xy = parts[1] ?? ".."
      files.push(change(parts.slice(8).join(" "), null, xy[0] ?? ".", xy[1] ?? ".", false, false))
      continue
    }
    if (kind === "2") {
      const parts = token.split(" ")
      const xy = parts[1] ?? ".."
      const orig = tokens[i + 1] ?? null
      i++
      files.push(change(parts.slice(9).join(" "), orig, xy[0] ?? ".", xy[1] ?? ".", false, false))
      continue
    }
    if (kind === "u") {
      const parts = token.split(" ")
      const xy = parts[1] ?? "UU"
      files.push(change(parts.slice(10).join(" "), null, xy[0] ?? "U", xy[1] ?? "U", true, false))
    }
  }

  return { branch, files }
}

function change(
  path: string,
  origPath: string | null,
  index: string,
  worktree: string,
  conflicted: boolean,
  untracked: boolean,
): FileChange {
  return { path, origPath, index, worktree, conflicted, untracked }
}

/** Parses `git log --decorate=full --format=LOG_FORMAT`. */
export function parseLog(output: string): Commit[] {
  return output
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record.length > 0)
    .flatMap((record) => {
      const [hash, parents, author, email, date, subject, decorations] = record.split(FIELD)
      if (!hash) return []
      return [
        {
          hash,
          parents: parents ? parents.split(" ").filter(Boolean) : [],
          author: author ?? "",
          email: email ?? "",
          date: Number(date ?? 0),
          subject: subject ?? "",
          refs: parseDecorations(decorations ?? ""),
        },
      ]
    })
}

/** Parses `%D` with `--decorate=full`: "HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1". */
export function parseDecorations(value: string): Ref[] {
  return value
    .split(", ")
    .map((item) => item.trim())
    .filter(Boolean)
    .flatMap((item): Ref[] => {
      if (item === "HEAD") return [{ name: "HEAD", kind: "head" }]
      if (item.startsWith("HEAD -> ")) {
        const name = item.slice("HEAD -> ".length)
        return [{ name: "HEAD", kind: "head" }, ...parseDecorations(name)]
      }
      if (item.startsWith("tag: ")) return [{ name: item.slice(5).replace(/^refs\/tags\//, ""), kind: "tag" }]
      if (item.startsWith("refs/heads/")) return [{ name: item.slice(11), kind: "local" }]
      if (item.startsWith("refs/remotes/")) {
        const name = item.slice(13)
        if (name.endsWith("/HEAD")) return []
        return [{ name, kind: "remote" }]
      }
      // refs/stash, refs/pull/*, refs/notes and the like, and "grafted" in shallow clones: not branches to show.
      return []
    })
}

/** Parses `git for-each-ref --format=BRANCH_FORMAT refs/heads refs/remotes`. */
export function parseBranches(output: string): Branch[] {
  return output
    .split("\n")
    .filter(Boolean)
    .flatMap((line): Branch[] => {
      const [ref, sha, upstream, track, date, subject, head] = line.split(FIELD)
      if (!ref) return []
      const remote = ref.startsWith("refs/remotes/")
      const name = ref.replace(/^refs\/(heads|remotes)\//, "")
      if (remote && (name.endsWith("/HEAD") || !name.includes("/"))) return []
      return [
        {
          name,
          remote,
          current: head === "*",
          upstream: upstream || null,
          ahead: Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0),
          behind: Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0),
          gone: track === "gone",
          sha: sha ?? "",
          date: Number(date ?? 0),
          subject: subject ?? "",
        },
      ]
    })
}

/** Parses `git for-each-ref --format=$TAG_FORMAT refs/tags`: annotated tags point at their peeled commit. */
export function parseTags(output: string): Tag[] {
  return output
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const [name = "", object = "", peeled = "", date = "", subject = ""] = line.split(FIELD)
      return { name, target: peeled || object, date, subject }
    })
}

/** Parses `git stash list --format=%gd%x1f%cI%x1f%gs`, one stash per line. */
export function parseStashes(output: string): Stash[] {
  return output
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const [selector = "", date = "", message = ""] = line.split(FIELD)
      return { selector: selector.trim(), message, date }
    })
}

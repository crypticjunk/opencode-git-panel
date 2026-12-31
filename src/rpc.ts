import { Rpc } from "@opencode/plugin/rpc"

// The read-only git RPC surface (phase 2b). Every method takes a `cwd`, so
// the GUI can scope each call to the session's repository; every method only
// reads (AGENTS.md §2-§3).
//
// The JSON schemas mirror src/types.ts by hand — plain JSON Schema cannot
// infer types — so keep both in sync when a shape changes. Adapted from the
// audited fork tsjworldcode/opencode-github-panel@0.8.3 (MIT): its
// serverMethods minus the GitHub surface.

/** The error every method declares: a failed git command, carrying git's own message. */
const failed = { type: "object", additionalProperties: true }

const cwd = { type: "string", minLength: 1 }
// No `pattern` keywords: the RPC validator disables them by default ("Patterns
// may block validation and are disabled"). The backend validates hashes and
// stash selectors before any git call — that is the authoritative check.
const commitHash = { type: "string", minLength: 4, maxLength: 40 }
const stashSelector = { type: "string", minLength: 9, maxLength: 24 }
const repoPath = { type: "string", minLength: 1 }

const input = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})

const refSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    kind: { type: "string", enum: ["head", "local", "remote", "tag"] },
  },
  required: ["name", "kind"],
  additionalProperties: false,
}

const commitSchema = {
  type: "object",
  properties: {
    hash: { type: "string" },
    parents: { type: "array", items: { type: "string" } },
    author: { type: "string" },
    email: { type: "string" },
    date: { type: "number" },
    subject: { type: "string" },
    refs: { type: "array", items: refSchema },
  },
  required: ["hash", "parents", "author", "email", "date", "subject", "refs"],
  additionalProperties: false,
}

const branchSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    remote: { type: "boolean" },
    current: { type: "boolean" },
    upstream: { type: ["string", "null"] },
    ahead: { type: "number" },
    behind: { type: "number" },
    gone: { type: "boolean" },
    sha: { type: "string" },
    date: { type: "number" },
    subject: { type: "string" },
  },
  required: ["name", "remote", "current", "upstream", "ahead", "behind", "gone", "sha", "date", "subject"],
  additionalProperties: false,
}

const tagSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    target: { type: "string" },
    date: { type: "string" },
    subject: { type: "string" },
  },
  required: ["name", "target", "date", "subject"],
  additionalProperties: false,
}

const fileChangeSchema = {
  type: "object",
  properties: {
    path: { type: "string" },
    origPath: { type: ["string", "null"] },
    index: { type: "string" },
    worktree: { type: "string" },
    conflicted: { type: "boolean" },
    untracked: { type: "boolean" },
  },
  required: ["path", "origPath", "index", "worktree", "conflicted", "untracked"],
  additionalProperties: false,
}

const overviewSchema = {
  type: "object",
  properties: {
    root: { type: "string" },
    name: { type: "string" },
    branch: { type: ["string", "null"] },
    head: { type: ["string", "null"] },
    upstream: { type: ["string", "null"] },
    ahead: { type: "number" },
    behind: { type: "number" },
    operation: { enum: ["merge", "rebase", "cherry-pick", "revert", "am", null] },
    defaultBranch: { type: ["string", "null"] },
    stashes: { type: "number" },
    files: { type: "array", items: fileChangeSchema },
  },
  required: ["root", "name", "branch", "head", "upstream", "ahead", "behind", "operation", "defaultBranch", "stashes", "files"],
  additionalProperties: false,
}

const commitDetailsSchema = {
  type: "object",
  properties: {
    hash: { type: "string" },
    author: { type: "string" },
    email: { type: "string" },
    date: { type: "number" },
    body: { type: "string" },
    files: {
      type: "array",
      items: {
        type: "object",
        properties: { status: { type: "string" }, path: { type: "string" } },
        required: ["status", "path"],
        additionalProperties: false,
      },
    },
  },
  required: ["hash", "author", "email", "date", "body", "files"],
  additionalProperties: false,
}

const stashSchema = {
  type: "object",
  properties: {
    selector: { type: "string" },
    message: { type: "string" },
    date: { type: "string" },
  },
  required: ["selector", "message", "date"],
  additionalProperties: false,
}

const stashPreviewSchema = {
  type: "object",
  properties: {
    selector: { type: "string" },
    stat: { type: "string" },
    patch: { type: "string" },
  },
  required: ["selector", "stat", "patch"],
  additionalProperties: false,
}

const unpushedSchema = {
  type: "object",
  properties: {
    unpushed: { type: "array", items: commitSchema },
    base: { type: ["string", "null"] },
    ahead: { type: "number" },
  },
  required: ["unpushed", "base", "ahead"],
  additionalProperties: false,
}

const patchSchema = {
  type: "object",
  properties: { patch: { type: "string" } },
  required: ["patch"],
  additionalProperties: false,
}

export const GitPanel = Rpc.define({
  id: "git-panel",
  methods: {
    // Kept from phase 2a: a cheap way to check the plugin is live.
    ping: {
      input: input({}, []),
      output: {
        type: "object",
        properties: {
          message: { type: "string" },
          serverTime: { type: "string" },
        },
        required: ["message", "serverTime"],
        additionalProperties: false,
      },
    },
    overview: {
      input: input({ cwd }, ["cwd"]),
      output: { anyOf: [overviewSchema, { type: "null" }] },
      errors: { failed },
    },
    log: {
      input: input(
        {
          cwd,
          scope: { type: "string", enum: ["current", "local", "all"] },
          limit: { type: "integer", minimum: 1, maximum: 500 },
          branch: { type: "string" },
        },
        ["cwd", "scope", "limit"],
      ),
      output: { type: "array", items: commitSchema },
      errors: { failed },
    },
    branches: {
      input: input({ cwd }, ["cwd"]),
      output: { type: "array", items: branchSchema },
      errors: { failed },
    },
    tags: {
      input: input({ cwd }, ["cwd"]),
      output: { type: "array", items: tagSchema },
      errors: { failed },
    },
    show: {
      input: input({ cwd, hash: commitHash }, ["cwd", "hash"]),
      output: commitDetailsSchema,
      errors: { failed },
    },
    diff: {
      input: input({ cwd, path: repoPath, staged: { type: "boolean" }, untracked: { type: "boolean" } }, [
        "cwd",
        "path",
        "staged",
        "untracked",
      ]),
      output: patchSchema,
      errors: { failed },
    },
    commitDiff: {
      // `file` is optional: without it the whole commit's patch, with it the
      // patch limited to that one path (the History tab's per-file view).
      input: input({ cwd, hash: commitHash, file: repoPath }, ["cwd", "hash"]),
      output: patchSchema,
      errors: { failed },
    },
    unpushed: {
      input: input({ cwd }, ["cwd"]),
      output: unpushedSchema,
      errors: { failed },
    },
    stashList: {
      input: input({ cwd }, ["cwd"]),
      output: { type: "array", items: stashSchema },
      errors: { failed },
    },
    stashShow: {
      input: input({ cwd, selector: stashSelector }, ["cwd", "selector"]),
      output: stashPreviewSchema,
      errors: { failed },
    },
  },
  // The events map is required; this RPC has no events yet.
  events: {},
})

import { Plugin } from "@opencode/plugin"
import { GitPanel } from "./rpc"
import { createBackend } from "./backend"

/** The RPC call context the handlers use: cancellation and the declared-error factory. */
interface RpcCallContext {
  signal: AbortSignal
  error: (type: "failed", message: string, data: object) => unknown
}

// Phase 2b: the server part registers the read-only git RPCs. Every handler
// decodes its input, delegates to the backend, and maps any failure onto the
// declared `failed` error, so git's own message reaches the window instead of
// a generic one.
export default Plugin.define({
  id: "git-panel",
  async setup(ctx) {
    const backend = createBackend()

    const guard = async (context: RpcCallContext, run: () => Promise<unknown>): Promise<unknown> => {
      try {
        return await run()
      } catch (error) {
        return context.error("failed", error instanceof Error ? error.message : String(error), {})
      }
    }

    const handlers = {
      ping: async () => ({
        message: "pong — git-panel server part is live",
        serverTime: new Date().toISOString(),
      }),
      overview: async (input: unknown, context: RpcCallContext) =>
        guard(context, () => backend.overview((input as { cwd: string }).cwd, context.signal)),
      log: async (input: unknown, context: RpcCallContext) => {
        const { cwd, scope, limit, branch } = input as { cwd: string; scope: "current" | "local" | "all"; limit: number; branch?: string }
        return guard(context, () => backend.log(cwd, scope, limit, branch, context.signal))
      },
      branches: async (input: unknown, context: RpcCallContext) =>
        guard(context, () => backend.branches((input as { cwd: string }).cwd, context.signal)),
      tags: async (input: unknown, context: RpcCallContext) =>
        guard(context, () => backend.tags((input as { cwd: string }).cwd, context.signal)),
      show: async (input: unknown, context: RpcCallContext) => {
        const { cwd, hash } = input as { cwd: string; hash: string }
        return guard(context, () => backend.show(cwd, hash, context.signal))
      },
      diff: async (input: unknown, context: RpcCallContext) => {
        const { cwd, path, staged, untracked } = input as { cwd: string; path: string; staged: boolean; untracked: boolean }
        return guard(context, async () => ({ patch: await backend.diff(cwd, path, staged, untracked, context.signal) }))
      },
      commitDiff: async (input: unknown, context: RpcCallContext) => {
        const { cwd, hash, file } = input as { cwd: string; hash: string; file?: string }
        return guard(context, async () => ({ patch: await backend.commitDiff(cwd, hash, file, context.signal) }))
      },
      unpushed: async (input: unknown, context: RpcCallContext) =>
        guard(context, () => backend.unpushed((input as { cwd: string }).cwd, context.signal)),
      stashList: async (input: unknown, context: RpcCallContext) =>
        guard(context, () => backend.stashList((input as { cwd: string }).cwd, context.signal)),
      stashShow: async (input: unknown, context: RpcCallContext) => {
        const { cwd, selector } = input as { cwd: string; selector: string }
        return guard(context, () => backend.stashShow(cwd, selector, context.signal))
      },
    }

    // SAFETY: one handler per method of GitPanel; each handler decodes its input
    // with the contract's schemas and only reads — the backend has no write path.
    await ctx.rpc.register(GitPanel, handlers as never)
  },
})

import { Plugin } from "@opencode/plugin"
import { GitPanel } from "./rpc"

// Phase 2a: the server part registers the `git-panel` RPC so the GUI can call
// it through Server.RpcAsync. The ping method validates the data path; the
// real read-only git RPCs (overview, log, branches, diff, unpushed, stash)
// follow in phase 2b.
export default Plugin.define({
  id: "git-panel",
  async setup(ctx) {
    await ctx.rpc.register(GitPanel, {
      ping: async () => ({
        message: "pong — git-panel server part is live",
        serverTime: new Date().toISOString(),
      }),
    })
  },
})

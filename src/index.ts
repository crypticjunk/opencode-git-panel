import { Plugin } from "@opencode/plugin"

// SPIKE (phase 1): minimal server part so the package layout (both exports) is
// exercised end to end. The real read-only git RPCs (overview, log, branches,
// diff, unpushed, stash) come in phase 2.
export default Plugin.define({
  id: "git-panel",
  async setup() {},
})

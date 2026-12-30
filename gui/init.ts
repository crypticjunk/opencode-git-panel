import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// SPIKE (phase 1): minimal Psychoscript GUI plugin.
// Validates that plugin.toml (contract 1.22) loads, this ESM/TS entry runs with
// type stripping, AddPanel renders in the session side region, and the
// capability prompt (server-rpc) appears. No git access yet — that is phase 2.
export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")

  ctx.AddCommand({
    id: "toggle",
    title: "Git Panel: Toggle panel",
    run: () => Layout.TogglePanel("main"),
  })

  ctx.AddPanel({
    id: "main",
    title: "Git Panel",
    render: (_view, _props) =>
      ui.col({ w: "full", pad: 16, gap: 12 }, [
        ui.text("Git Panel spike", { size: 16, weight: "semibold" }),
        ui.text(
          "If this panel is visible, the Psychoscript GUI format, contract 1.22 and local-directory loading all work.",
          { color: "text-weak" },
        ),
        ui.text("Phase 2 adds the read-only git RPCs (graph, branches, diffs, stash).", {
          color: "text-weak",
        }),
      ]),
  })
})

import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

// SPIKE (phase 1) + phase 2a: minimal Psychoscript GUI plugin with an RPC
// round trip. Phase 1 validated plugin.toml (contract 1.22), the type-stripped
// ESM entry and AddPanel/AddCommand. Phase 2a validates the GUI <-> server
// data path: the button calls the server part's `ping` method through
// Server.RpcAsync (server-rpc capability). The real git UI comes in phase 3.
export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const changed = ctx.CreateSignal()

  type PingState =
    | { tag: "idle" }
    | { tag: "loading" }
    | { tag: "ok"; text: string }
    | { tag: "error"; text: string }
  let ping: PingState = { tag: "idle" }

  async function runPing() {
    ping = { tag: "loading" }
    changed.Fire()
    const res = await Server.RpcAsync("git-panel", "ping", {})
    if (res.ok) {
      // The RPC endpoint wraps the method result in { "output": ... }; unwrap
      // defensively (the fork does the same).
      const body = res.json as { output?: { message?: string; serverTime?: string } } | undefined
      const out = body && typeof body === "object" && "output" in body ? body.output : undefined
      ping = out?.message
        ? { tag: "ok", text: `${out.message} (${out.serverTime ?? "no timestamp"})` }
        : { tag: "ok", text: "ok (empty output)" }
    } else {
      ping = { tag: "error", text: res.error ?? `RPC ping failed (HTTP ${res.status ?? "?"})` }
    }
    changed.Fire()
  }

  function pingText(): string {
    switch (ping.tag) {
      case "idle":
        return "RPC not tested yet — press the button."
      case "loading":
        return "Pinging server…"
      case "ok":
        return `Server says: ${ping.text}`
      case "error":
        return `Error: ${ping.text}`
    }
  }

  ctx.AddCommand({
    id: "toggle",
    title: "Git Panel: Toggle panel",
    run: () => Layout.TogglePanel("main"),
  })

  ctx.AddPanel({
    id: "main",
    title: "Git Panel",
    render: (view, _props) =>
      view.Memo("panel", `${changed.Version()}`, () =>
        ui.col({ w: "full", pad: 16, gap: 12 }, [
          ui.text("Git Panel spike", { size: 16, weight: "semibold" }),
          ui.text("Phase 1 validated the Psychoscript GUI format. This button now validates the RPC data path.", {
            color: "text-weak",
          }),
          ui.button({
            text: "Ping server",
            size: "small",
            onPress: view.Handler(() => {
              void runPing()
            }),
          }),
          ui.text(pingText(), {
            color:
              ping.tag === "error" ? "status-danger" : ping.tag === "ok" ? "status-success" : "text-weak",
          }),
        ]),
      ),
  })
})

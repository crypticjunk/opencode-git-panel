import { Rpc } from "@opencode/plugin/rpc"

// Phase 2a: minimal RPC contract. The `ping` method validates the GUI <->
// server data path end to end: server-rpc capability, schema decode, handler
// execution and response unwrap. The real read-only git methods (overview,
// log, branches, diff, unpushed, stash) follow in phase 2b.
//
// Plain JSON Schema (no validator dependency) — the RPC contract accepts it
// directly; the fork's effect-based schemas are only needed there because
// effect is already part of that package.
export const GitPanel = Rpc.define({
  id: "git-panel",
  methods: {
    ping: {
      input: { type: "object", additionalProperties: false },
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
  },
  // The events map is required; this RPC has no events yet.
  events: {},
})

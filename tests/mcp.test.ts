import { afterEach, expect, test } from "bun:test"
import { join } from "node:path"
import * as mcp from "../src/lib/mcp.ts"
import { useTmp, write } from "./helpers.ts"

const tmp = useTmp()
const saved = process.env.XDG_CONFIG_HOME

afterEach(() => {
  if (saved === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = saved
})

test("servers from OpenCode V2's mcp.servers and V1's mcp, project and global", () => {
  process.env.XDG_CONFIG_HOME = join(tmp.dir, "config")
  const root = join(tmp.dir, "ops")
  write(
    join(root, "opencode.json"),
    JSON.stringify({ mcp: { tracker: { type: "remote", url: "https://t.example.com" } } }),
  )
  write(
    join(tmp.dir, "config", "opencode", "opencode.jsonc"),
    `{
      // V2: servers under mcp.servers
      "mcp": { "servers": { "browse": { "type": "local", "command": ["browse", "mcp"] },
                            "off": { "type": "local", "command": ["x"], "enabled": false } } }
    }`,
  )
  const found = mcp.servers(root).map((s) => `${s.name}:${s.enabled}`)
  expect(found).toEqual(["tracker:true", "browse:true", "off:false"])
  expect(mcp.names(root).has("servers")).toBe(false)
})

test("a V1 server that happens to be named servers is still one server", () => {
  process.env.XDG_CONFIG_HOME = join(tmp.dir, "config")
  const root = join(tmp.dir, "ops")
  write(join(root, "opencode.json"), JSON.stringify({ mcp: { servers: { type: "local", command: ["s"] } } }))
  expect(mcp.servers(root).map((s) => s.name)).toEqual(["servers"])
})

test("Codex project servers respect enabled and expose only metadata", () => {
  const root = join(tmp.dir, "ops")
  const where = join(root, ".codex", "config.toml")
  write(where, '[mcp_servers.local]\ncommand="example"\nenabled=false\n')
  expect(mcp.servers(root).filter((s) => s.harness === "codex")).toEqual([
    { name: "local", where, harness: "codex", enabled: false },
  ])
})

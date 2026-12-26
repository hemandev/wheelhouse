// Which MCP servers the harnesses here are configured with: OpenCode (project and global; V2's mcp.servers and
// V1's mcp) Claude Code (project .mcp.json) and Codex (project and user config.toml). Read only; never prints a value, only server names.

import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface McpServer {
  name: string
  harness: "opencode" | "claude-code" | "codex"
  where: string
  enabled: boolean
}

function readJsonc(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null
  try {
    const v = Bun.JSONC.parse(readFileSync(path, "utf-8"))
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function opencodeConfigFiles(root: string): string[] {
  const global = process.env.XDG_CONFIG_HOME
    ? join(process.env.XDG_CONFIG_HOME, "opencode")
    : join(homedir(), ".config", "opencode")
  return [
    join(root, "opencode.json"),
    join(root, "opencode.jsonc"),
    join(root, ".opencode", "opencode.json"),
    join(root, ".opencode", "opencode.jsonc"),
    join(global, "opencode.json"),
    join(global, "opencode.jsonc"),
  ]
}

export function servers(root: string): McpServer[] {
  const out: McpServer[] = []
  for (const f of opencodeConfigFiles(root)) {
    const cfg = readJsonc(f)
    const mcp = cfg?.mcp
    if (!mcp || typeof mcp !== "object") continue
    // OpenCode V2 lists servers under mcp.servers; V1 put them straight under mcp. A V1 server named "servers"
    // has a type, command or url of its own.
    const { servers: nested, ...specs } = mcp as Record<string, unknown>
    if (nested && typeof nested === "object") {
      if (["type", "command", "url"].some((k) => k in nested)) specs.servers = nested
      else Object.assign(specs, nested)
    }
    for (const [name, spec] of Object.entries(specs)) {
      if (!spec || typeof spec !== "object") continue
      const enabled = (spec as { enabled?: boolean }).enabled !== false
      out.push({ name, harness: "opencode", where: f, enabled })
    }
  }
  const claude = readJsonc(join(root, ".mcp.json"))
  const cs = claude?.mcpServers
  if (cs && typeof cs === "object")
    for (const name of Object.keys(cs))
      out.push({ name, harness: "claude-code", where: join(root, ".mcp.json"), enabled: true })
  for (const where of new Set([
    join(root, ".codex", "config.toml"),
    join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"),
  ])) {
    if (!existsSync(where)) continue
    try {
      const specs = (Bun.TOML.parse(readFileSync(where, "utf-8")) as Record<string, unknown>).mcp_servers
      if (specs && typeof specs === "object")
        for (const [name, spec] of Object.entries(specs))
          if (spec && typeof spec === "object")
            out.push({
              name,
              harness: "codex",
              where,
              enabled: (spec as { enabled?: boolean }).enabled !== false,
            })
    } catch {
      // Ignore invalid configuration without logging its contents.
    }
  }
  return out
}

export function names(root: string): Set<string> {
  return new Set(
    servers(root)
      .filter((s) => s.enabled)
      .map((s) => s.name.toLowerCase()),
  )
}

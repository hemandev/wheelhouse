// Loads the OpenCode plugin from a fresh ops repo with a mocked plugin context: the brief reaches the system
// prompt, the guard rails reach permission decisions, and an approved ask becomes a signal.

import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { makeOps, useTmp } from "./helpers.ts"

const tmp = useTmp()

test("OpenCode plugin", async () => {
  const root = await makeOps(tmp.dir)
  const hooks: Record<string, (e: any) => any> = {}
  const ctx = {
    session: {
      hook: async (name: string, fn: (e: any) => any) => (hooks[`session.${name}`] = fn),
      get: async () => ({ location: { directory: root } }),
    },
    tool: { hook: async (name: string, fn: (e: any) => any) => (hooks[`tool.${name}`] = fn) },
    permission: { hook: async (name: string, fn: (e: any) => any) => (hooks[`permission.${name}`] = fn) },
    event: {
      subscribe: ({ signal }: { signal: AbortSignal }) => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise((resolve) => {
              signal.addEventListener("abort", () => resolve({ done: true, value: undefined }))
            }),
        }),
      }),
    },
  }
  const plugin = (
    await import(pathToFileURL(join(root, ".opencode", "plugins", "wheelhouse", "index.ts")).href)
  ).default
  const cleanup = await plugin.setup(ctx)

  await hooks["session.prompt"]?.({ sessionID: "s1", prompt: { text: "hello" } })
  const system: { text: string }[] = []
  await hooks["session.context"]?.({ sessionID: "s1", system })
  expect(system.some((s) => s.text.includes("wheelhouse brief"))).toBe(true)

  const decide = async (id: string, command: string) => {
    await hooks["tool.execute.before"]?.({ id, tool: "bash", input: { command } })
    const event = {
      sessionID: "s1",
      source: { id },
      effect: "allow",
      action: "bash",
      resources: [] as string[],
      message: "",
    }
    await hooks["permission.evaluate"]?.(event)
    return event
  }
  const deny = await decide("c1", "git push --force origin main")
  expect(deny.effect).toBe("deny")
  expect(deny.message).toContain("no-force-push")
  expect((await decide("c2", "git push origin main")).effect).toBe("ask")
  await hooks["tool.execute.after"]?.({
    id: "c2",
    sessionID: "s1",
    tool: "bash",
    input: { command: "git push origin main" },
    result: { metadata: { exit: 0 } },
  })
  expect((await decide("c3", "git status")).effect).toBe("allow")

  const pending = join(root, ".cache", "signals", "pending.jsonl")
  expect(existsSync(pending)).toBe(true)
  const lines = readFileSync(pending, "utf-8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
  expect(lines.map((s) => `${s.target}:${s.verdict}`).toSorted()).toEqual([
    "rule:git-push:approved",
    "rule:git-push:ask",
    "rule:no-force-push:deny",
  ])
  expect(lines.every((s) => s.harness === "opencode")).toBe(true)
  cleanup?.()
})

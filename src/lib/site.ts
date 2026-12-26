// The bridge to site/ (decision 0013): the static site of shared records and the report builder live in their
// own package with their own dependencies, like ui/. `wh site` and `wh report` run `bun site/src/cli.ts ...`,
// installing site/'s dependencies from its lockfile first when they are missing or stale (no question: they are
// the kernel's own, pinned).

import { existsSync } from "node:fs"
import { join } from "node:path"
import { bunPath } from "./paths.ts"
import * as uiDeps from "./ui.ts"

export class SiteError extends Error {
  override name = "SiteError"
}

export const SITE = "site"

/** Install site/'s dependencies when needed. Progress goes to stderr, so stdout stays the command's own. */
export async function ensureDeps(root: string): Promise<void> {
  const state = uiDeps.depsState(root, SITE)
  if (state === "no-ui") throw new SiteError("this ops repo has no site/ folder: `wh ops upgrade` brings it")
  if (state === "ok") return
  const bun = bunPath()
  if (!bun) throw new SiteError("bun is not on PATH")
  process.stderr.write(
    `installing site/ dependencies (${state === "missing" ? "first use" : "bun.lock changed"})…\n`,
  )
  const proc = Bun.spawn([bun, "install", "--frozen-lockfile"], {
    cwd: join(root, SITE),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "inherit",
  })
  if ((await proc.exited) !== 0) throw new SiteError("bun install in site/ failed (see above)")
  uiDeps.markInstalled(root, SITE)
}

/** Run `bun site/src/cli.ts <args>` with the terminal; returns its exit code. */
export async function run(root: string, args: string[]): Promise<number> {
  await ensureDeps(root)
  const bun = bunPath()
  const cli = join(root, SITE, "src", "cli.ts")
  if (!bun || !existsSync(cli)) throw new SiteError("site/src/cli.ts is missing: `wh ops upgrade` brings it")
  const proc = Bun.spawn([bun, cli, ...args], {
    cwd: join(root, SITE),
    env: { ...process.env, WHEELHOUSE_ROOT: root },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  })
  // Stopping `wh site serve` stops the server it started; without this a killed kernel left it on the port.
  const forward = (signal: NodeJS.Signals) => () => proc.kill(signal)
  const handlers = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((sig) => [sig, forward(sig)] as const)
  for (const [sig, h] of handlers) process.on(sig, h)
  try {
    return await proc.exited
  } finally {
    for (const [sig, h] of handlers) process.off(sig, h)
  }
}

/**
 * Which of these report folders do not build (`report check`, fast: no diagrams drawn): folder → why. Null when
 * the check could not run at all (no bun, site/ dependencies would not install), so a caller can say so instead
 * of holding everything back.
 */
export async function checkReports(
  root: string,
  dirs: string[],
): Promise<{ failed: Map<string, string> } | { skipped: string }> {
  if (!dirs.length) return { failed: new Map() }
  try {
    await ensureDeps(root)
  } catch (error) {
    return { skipped: (error as Error).message }
  }
  const bun = bunPath()
  const cli = join(root, SITE, "src", "cli.ts")
  if (!bun || !existsSync(cli)) return { skipped: "site/src/cli.ts is missing" }
  const proc = Bun.spawn([bun, cli, "report", "check", "--json", "--root", root, ...dirs], {
    cwd: join(root, SITE),
    env: { ...process.env, WHEELHOUSE_ROOT: root },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => proc.kill(), 120_000)
  const out = await new Response(proc.stdout).text()
  await proc.exited
  clearTimeout(timer)
  try {
    const results = JSON.parse(out) as { dir: string; ok: boolean; error?: string }[]
    const failed = new Map<string, string>()
    for (const r of results) if (!r.ok) failed.set(r.dir, (r.error ?? "does not build").split("\n")[0] ?? "")
    return { failed }
  } catch {
    return { skipped: "report check printed no result" }
  }
}

import { afterEach, beforeEach } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import * as git from "../src/lib/git.ts"
import * as ops from "../src/lib/ops.ts"

export const TEMPLATE = resolve(import.meta.dir, "..")

// A git config of its own, so handles and identities never depend on the machine running the tests.
const gitConfig = join(mkdtempSync(join(tmpdir(), "wh-gitconfig-")), "config")
writeFileSync(
  gitConfig,
  "[user]\n\tname = test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n",
)

Object.assign(process.env, {
  CODEX_HOME: join(gitConfig, "..", "codex"),
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  WHEELHOUSE_NO_SYNC: "1",
  // Tests never rewrite or install the `wh` command in the real home folder; the shim tests unset it.
  WHEELHOUSE_NO_SHIM: "1",
})
for (const k of [
  "WHEELHOUSE_UNATTENDED",
  "WHEELHOUSE_SIGNALS",
  "WHEELHOUSE_ROOT",
  "OPENCODE",
  "OPENCODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "CLAUDECODE",
  "CLAUDE_SESSION_ID",
])
  delete process.env[k]

/** A fresh temporary folder per test, removed afterwards. */
export function useTmp(): { readonly dir: string } {
  const state = { dir: "" }
  beforeEach(() => {
    state.dir = realpathSync(mkdtempSync(join(tmpdir(), "wh-test-")))
    process.env.WHEELHOUSE_STATE_DIR = join(state.dir, "state")
  })
  afterEach(() => {
    // Windows can hold a file a moment after git exits; retry, and never fail a test over cleanup.
    try {
      rmSync(state.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch {
      // the OS temp folder is cleaned eventually
    }
  })
  return state
}

export function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

export async function makeOps(
  tmp: string,
  opts: { name?: string; repos?: string; mode?: "solo" | "team" } = {},
) {
  const root = join(tmp, opts.name ?? "ops")
  await ops.create(TEMPLATE, root, { mode: opts.mode ?? "solo" })
  if (opts.repos !== undefined) writeFileSync(join(root, "repos.yaml"), opts.repos)
  return root
}

export async function makeRepo(tmp: string, name: string, files: Record<string, string> = {}) {
  const d = join(tmp, name)
  mkdirSync(d, { recursive: true })
  await git.run(["init", "-q", "-b", "main"], d)
  for (const [rel, text] of Object.entries(files)) write(join(d, rel), text)
  return d
}

export async function commitAll(repo: string, message = "commit") {
  await git.run(["add", "-A"], repo)
  await git.run(["commit", "-q", "--no-verify", "-m", message], repo)
}

/** repos.yaml with one path repo, quoted for YAML. */
export function reposYaml(name: string, path: string, about: string, protect?: string[]) {
  return `repos:\n  ${name}:\n    path: '${path.replaceAll("\\", "/")}'\n    about: ${about}\n${protect ? `    protect: [${protect.join(", ")}]\n` : ""}`
}

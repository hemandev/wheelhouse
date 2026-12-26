// Checks that everything wheelhouse needs is in place: this machine, this ops repo, the session hooks, every
// skill wherever it lives, MCP servers, browse, the tools MANUAL.md lists, the repos, records and signals, and
// your own checks from config.yaml. Each finding says how to fix itself; some can be fixed with --fix.
//
// Offline and fast by default. --online also asks upstream: a newer kernel, newer registry skills, browse status.
// Results are cached in .cache/doctor.json for the brief and the UI.

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ConfigError, Ops } from "./config.ts"
import type { LocalCheck } from "./config.ts"
import * as follow from "./follow.ts"
import * as git from "./git.ts"
import * as githooks from "./githooks.ts"
import * as manual from "./manual.ts"
import * as mcp from "./mcp.ts"
import * as migrations from "./migrations.ts"
import * as ops from "./ops.ts"
import { cacheDir, expand, short, which } from "./paths.ts"
import { PolicyError, loadRules, runCases } from "./policy.ts"
import * as recipes from "./recipes.ts"
import * as records from "./records.ts"
import * as sandboxMode from "./sandbox.ts"
import * as sharing from "./sharing.ts"
import * as shim from "./shim.ts"
import * as signals from "./signals.ts"
import * as skills from "./skills.ts"
import * as skillindex from "./skillindex.ts"
import * as worktrees from "./worktrees.ts"
import * as uiDeps from "./ui.ts"
import { compareVersions, latestRelease, readNotes } from "./upgrade.ts"

export type State = "ok" | "info" | "warn" | "fail"

export interface Check {
  id: string
  section: string
  state: State
  message: string
  fix?: string
  /** What --fix would do, when it can do it. */
  auto?: string
}

export interface Report {
  at: string
  online: boolean
  counts: Record<State, number>
  checks: Check[]
  fixed: string[]
}

export const MIN_BUN = "1.3.14"
const GITIGNORE_NEEDS = [
  ".cache/",
  "config.local.yaml",
  "repos.local.yaml",
  "policy/personal.yaml",
  "scratch/",
  "node_modules/",
]

/** Tool names (lowercase words) mapped to MCP server names or CLIs that usually connect them. */
const CONNECT_HINTS: Record<string, { mcp: string[]; bin: string[] }> = {
  jira: { mcp: ["atlassian", "jira"], bin: ["acli", "jira"] },
  confluence: { mcp: ["atlassian", "confluence"], bin: ["acli"] },
  slack: { mcp: ["slack"], bin: ["slack", "slackcli"] },
  teams: { mcp: ["microsoft", "m365", "graph", "teams"], bin: ["m365"] },
  sharepoint: { mcp: ["microsoft", "m365", "graph", "sharepoint"], bin: ["m365"] },
  outlook: { mcp: ["microsoft", "m365", "graph", "outlook"], bin: ["m365"] },
  azure: { mcp: ["azure", "azure-devops", "ado"], bin: ["az"] },
  github: { mcp: ["github"], bin: ["gh"] },
  gitlab: { mcp: ["gitlab"], bin: ["glab"] },
  linear: { mcp: ["linear"], bin: ["linear"] },
  notion: { mcp: ["notion"], bin: [] },
  grafana: { mcp: ["grafana"], bin: ["gcx", "grafana"] },
  datadog: { mcp: ["datadog"], bin: ["pup", "datadog"] },
  sentry: { mcp: ["sentry"], bin: ["sentry-cli"] },
  kusto: { mcp: ["kusto", "azure-data-explorer"], bin: ["kusto"] },
  discord: { mcp: ["discord"], bin: [] },
  "home assistant": { mcp: ["home-assistant", "homeassistant", "hass"], bin: ["hass-cli"] },
  obsidian: { mcp: ["obsidian"], bin: ["obsidian"] },
  google: { mcp: ["google", "gdrive", "gmail"], bin: ["gog", "gcloud"] },
  pagerduty: { mcp: ["pagerduty"], bin: ["pd"] },
  prometheus: { mcp: ["prometheus"], bin: ["promtool"] },
  loki: { mcp: ["loki", "grafana"], bin: ["logcli"] },
}

function readJson<T>(p: string): T | null {
  try {
    return JSON.parse(readFileSync(p, "utf-8")) as T
  } catch {
    return null
  }
}

export function heartbeatFile(root: string) {
  return join(cacheDir(root), "heartbeat.json")
}

export type Heartbeat = Record<string, { event: string; at: string }>

export function syncFile(root: string) {
  return join(cacheDir(root), "sync.json")
}

export interface TemplateLatest {
  /** The latest release's commit, or HEAD's when the template has no release tags. */
  latest?: string
  /** The latest release's version, when the template has release tags. */
  version?: string
  error?: string
}

/** `wh sync` asks other hosts (the template, skill sources, pull requests) at most this often. */
export const DAILY_CHECKS_MS = 86_400_000

export interface SyncState {
  at: string
  /** When `wh sync` last asked other hosts (its once-a-day checks). */
  checked?: string
  /** Set while a background `wh sync` started by session start runs. */
  running?: boolean
  template?: { current?: string } & TemplateLatest
  skills?: { name: string; detail: string }[]
  /** What `wh sync` did to url: repos' mirrors and standing worktrees. */
  worktrees?: string[]
  /** Records closed (records.auto_close: on) or archived (records.archive_after_days) by `wh sync`. */
  records?: { closed: string[]; archived: string[] }
  /** The skill index `wh sync` refreshed: repos and skills in it, and repos it could not read. */
  skillIndex?: { repos: number; skills: number; failed: string[] }
}

/** The Claude Code sandbox (or any seatbelt runtime): keychain and network tools fail inside it, and a failure
 * there says nothing about the machine. `SANDBOX_RUNTIME` names some runtimes; the rest are betrayed by the
 * sandbox's own temp folder. */
function sandboxed(): boolean {
  if (process.env.SANDBOX_RUNTIME) return true
  return /claude/i.test(process.env.TMPDIR ?? process.env.TEMP ?? "")
}

const SANDBOX_SIGNATURE =
  /operation not permitted|keychain|keyring|sandbox|EPERM|denied|connection refused|could not resolve|dns error|failed to lookup|error connecting|tcp connect error/i

async function runCheck(cmd: string, cwd: string): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await skills.runCommand(cmd, cwd, 10_000)
    return { ok: r.code === 0, out: (r.err || r.out).trim().split("\n")[0]?.slice(0, 160) ?? "" }
  } catch (error) {
    return { ok: false, out: (error as Error).message }
  }
}

/** browse's own view of its pairing (`browse status --json`): connected, or why not. */
export async function browseStatus(cwd: string): Promise<{ connected: boolean; why: string }> {
  try {
    const r = await skills.runCommand("browse status --json", cwd, 10_000)
    if (r.code !== 0)
      return { connected: false, why: (r.err || r.out).trim().split("\n")[0]?.slice(0, 160) ?? "" }
    const s = JSON.parse(r.out) as { connected?: boolean; nextStep?: string | null; pairingState?: string }
    return { connected: s.connected === true, why: s.nextStep || s.pairingState || "no browser paired" }
  } catch (error) {
    return { connected: false, why: (error as Error).message.slice(0, 160) }
  }
}

/** The template source's latest release (highest vX.Y.Z tag), or its HEAD when it has none. */
export async function templateLatest(source: string, root: string): Promise<TemplateLatest> {
  const r = await git
    .remote(["ls-remote", source, "HEAD", "refs/tags/v*"], root, source, { check: false, timeoutMs: 20_000 })
    .catch((error) => ({
      code: 1,
      stdout: "",
      stderr: String(error.message),
    }))
  if (r.code !== 0)
    return {
      error: git.needsAuth(r.stderr) ? git.authHint(source) : r.stderr.trim().slice(0, 160) || "unreachable",
    }
  let head: string | undefined
  const tags = new Map<string, string>()
  for (const line of r.stdout.split(/\r?\n/)) {
    const [sha, ref] = line.split("\t")
    if (!sha || !ref) continue
    if (ref === "HEAD") head = sha
    else if (ref.startsWith("refs/tags/")) {
      const peeled = ref.endsWith("^{}")
      const name = ref.slice("refs/tags/".length).replace(/\^\{\}$/, "")
      if (peeled || !tags.has(name)) tags.set(name, sha)
    }
  }
  const release = latestRelease([...tags.keys()])
  if (release) return { latest: tags.get(release.tag), version: release.version }
  return head ? { latest: head } : { error: "no HEAD or release tags" }
}

/** The skill index lacks a repo, holds a removed one, or is behind a mirror or too old. */
const indexDue = (f: skillindex.Freshness) =>
  f.missing.length + f.extra.length + f.behind.length + f.old.length > 0

export async function run(root: string, opts: { online?: boolean; fix?: boolean } = {}): Promise<Report> {
  const checks: Check[] = []
  const fixed: string[] = []
  const add = (section: string, id: string, state: State, message: string, fix?: string, auto?: string) =>
    checks.push({ section, id, state, message, ...(fix ? { fix } : {}), ...(auto ? { auto } : {}) })

  // machine -------------------------------------------------------------------------------------------------
  if (Bun.semver.satisfies(Bun.version, `>=${MIN_BUN}`)) add("machine", "bun", "ok", `Bun ${Bun.version}`)
  else
    add(
      "machine",
      "bun",
      "warn",
      `Bun ${Bun.version} is older than ${MIN_BUN} (the UI needs it)`,
      "bun upgrade",
    )
  if (!git.available()) {
    add("machine", "git", "fail", "git is not on PATH", "Install git and reopen the terminal.")
    return finish(root, checks, fixed, opts)
  }
  add("machine", "git", "ok", "git is on PATH")
  if (which("lazygit")) add("machine", "lazygit", "ok", "lazygit is on PATH (wh ui opens it)")
  else
    add(
      "machine",
      "lazygit",
      "info",
      "lazygit is not installed; wh ui opens a shell instead",
      "Install lazygit to browse changes from wh ui.",
    )
  let uiEditor = ""
  let editorMode = ""
  try {
    const c = new Ops(root)
    uiEditor = String(c.get("ui.editor") ?? "").trim()
    editorMode = String(c.get("ui.editor_mode") ?? "").trim()
  } catch {
    // a config that does not load is reported under ops
  }
  const editor = uiEditor || process.env.VISUAL || process.env.EDITOR
  if (editor) add("machine", "editor", "ok", `editor: ${editor}${uiEditor ? " (ui.editor)" : ""}`)
  else
    add(
      "machine",
      "editor",
      "info",
      "no ui.editor, $VISUAL or $EDITOR; files open with the system default app",
      "Set ui.editor in config.local.yaml, or EDITOR in your shell profile.",
    )
  if (editorMode && !["terminal", "gui", "auto"].includes(editorMode))
    add(
      "machine",
      "editor",
      "warn",
      `ui.editor_mode is ${editorMode}, not terminal, gui or auto: wh ui guesses by the editor's name (auto)`,
      "Set ui.editor_mode to terminal, gui or auto in config.local.yaml.",
    )
  let wh = shim.onPath()
  if (opts.fix && !sandboxMode.on() && (wh.kind === "old-shim" || wh.kind === "none")) {
    const r = shim.refresh(root, { install: true })
    if (r.action === "updated" || r.action === "installed")
      fixed.push(`${r.action} the wh command (${short(r.path ?? "")})`)
    wh = shim.onPath()
  }
  if (wh.kind === "shim")
    add(
      "machine",
      "wh-command",
      "ok",
      `wh is on PATH (${short(wh.path ?? "")}), following the ops repo you are in`,
    )
  else if (wh.kind === "old-shim")
    add(
      "machine",
      "wh-command",
      "info",
      `wh on PATH (${short(wh.path ?? "")}) is an older wheelhouse shim; the next session start updates it`,
      "Nothing to do; it is rewritten with the same fallback",
      "rewrite it now",
    )
  else if (wh.kind === "none")
    add(
      "machine",
      "wh-command",
      sandboxMode.on() ? "info" : "warn",
      `no wh command on PATH: agents fall back to bun src/cli.ts (session start installs it into ${short(shim.defaultDir())} once that folder is on PATH)`,
      `Add ${short(shim.defaultDir())} to PATH in your shell profile, or wh setup shim --dir <a folder on PATH>`,
    )
  else
    add(
      "machine",
      "wh-command",
      "warn",
      `wh on PATH (${short(wh.path ?? "")}) is another program, not wheelhouse`,
      "wh setup shim --dir <a folder earlier on PATH>, or use bun src/cli.ts",
    )

  // ops repo ------------------------------------------------------------------------------------------------
  let cfg: Ops | null = null
  try {
    cfg = new Ops(root)
    add("ops", "config", "ok", "ops.yaml, config.yaml and repos.yaml load")
    // The loader already ignored these; saying so keeps a gitignored override from silently doing nothing.
    for (const k of cfg.dropped.local)
      add(
        "ops",
        "config",
        "warn",
        `config.local.yaml sets team-only key ${k}: ignored`,
        "Team-only keys are the team's to set. Take it up with them, or drop the line.",
      )
    for (const k of cfg.dropped.team)
      add(
        "ops",
        "config",
        "info",
        `config.yaml sets local-only key ${k}: ignored`,
        "Per-person keys (me, local_only) belong in config.local.yaml.",
      )
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    add("ops", "config", "fail", error.message, "Fix the file named above, then run wh doctor again.")
  }
  try {
    add("ops", "policy", "ok", `${loadRules(root).length} guard-rail rules load`)
    const results = runCases(root)
    const failed = results.filter((r) => !r.ok)
    if (failed.length)
      add(
        "ops",
        "policy-tests",
        "warn",
        `${failed.length} of ${results.length} guard-rail case(s) in policy/tests.yaml decide differently than expected: ${failed
          .slice(0, 3)
          .map((r) => `${r.case.command ?? r.case.code ?? r.case.path ?? r.case.tool} → ${r.got.decision}`)
          .join("; ")}`,
        "wh policy test shows each; fix the rule in policy/local.yaml (or the case, if the rule is right).",
      )
    else if (results.length) add("ops", "policy-tests", "ok", `${results.length} guard-rail case(s) pass`)
  } catch (error) {
    if (!(error instanceof PolicyError)) throw error
    add(
      "ops",
      "policy",
      "fail",
      error.message,
      "Fix policy/local.yaml, policy/personal.yaml or policy/tests.yaml.",
    )
  }
  try {
    cfg?.checks()
  } catch (error) {
    add("ops", "checks", "fail", (error as Error).message, "Fix the checks list in config.yaml.")
  }
  // One-time steps run before the rest is checked: one may move records/ or rewrite config.
  if (cfg) await migrationFindings(root, cfg, opts, add, fixed)
  const isOps = cfg?.isOpsRepo ?? existsSync(join(root, "ops.yaml"))
  if (!isOps) {
    add(
      "ops",
      "ops-repo",
      "info",
      "this is the wheelhouse template checkout, not an ops repo",
      "Run the init skill, or `wh ops new <folder>`.",
    )
  } else {
    if (!(await git.isRepo(root)))
      add("ops", "git-repo", "fail", "the ops repo is not a git repository", "`git init` here.")
    const ignore = join(root, ".gitignore")
    const text = existsSync(ignore) ? readFileSync(ignore, "utf-8") : ""
    const needs = [
      ...GITIGNORE_NEEDS,
      ...(sharing.branchLayout(cfg) ? ["/records/"] : []),
      ...(cfg?.repos.some((r) => r.kind === "url") ? ["/wt/"] : []),
    ]
    const missing = needs.filter((n) => !text.split(/\r?\n/).includes(n))
    if (!missing.length) add("ops", "gitignore", "ok", ".gitignore covers machine state")
    else if (opts.fix) {
      writeFileSync(ignore, `${text.replace(/\n*$/, "\n")}${missing.join("\n")}\n`)
      fixed.push(`added ${missing.join(", ")} to .gitignore`)
    } else
      add(
        "ops",
        "gitignore",
        "warn",
        `.gitignore lacks ${missing.join(", ")}`,
        "Add them so machine state is never committed.",
        "add the lines",
      )
    try {
      const states = ops.drift(root)
      const gone = states.filter((s) => s.state === "missing").map((s) => s.path)
      const edited = states.filter((s) => s.state === "modified").map((s) => s.path)
      if (gone.length)
        add(
          "ops",
          "kernel",
          "fail",
          `${gone.length} kernel files missing: ${gone.slice(0, 3).join(", ")}`,
          "Restore them: wh ops upgrade restores missing files.",
        )
      else if (edited.length)
        add(
          "ops",
          "kernel",
          "info",
          `${edited.length} kernel files edited here: ${edited.slice(0, 3).join(", ")}`,
          "Fine if intended; upgrades merge them. Prefer config, policy/local.yaml or your own skill.",
        )
      else add("ops", "kernel", "ok", `kernel ${cfg?.version ?? ""} files match ops.lock`)
    } catch (error) {
      add("ops", "kernel", "fail", (error as Error).message, "Recreate the ops repo with wh ops new.")
    }
    // Team mode needs this: a teammate's merged work reaches this machine only by pulling.
    if (opts.online && (await git.isRepo(root)) && (await git.remoteUrl(root))) {
      const want = await follow.followBranch(root, cfg)
      const on = await follow.currentBranch(root)
      const error = await follow.fetchFollow(root, want)
      const { ahead, behind } = error ? { ahead: 0, behind: 0 } : await follow.counts(root, want)
      const target = `origin/${want}`
      if (error)
        add(
          "ops",
          "fresh",
          "info",
          `could not check the ops repo against ${target}: ${error}`,
          `Check ops.follow (now ${want}) names a branch origin has.`,
        )
      else if (on !== want)
        add(
          "ops",
          "fresh",
          "info",
          `the ops repo is on ${on || "a detached HEAD"}, ops.follow is ${want}${behind ? ` (${behind} commit(s) of ${target} not here)` : ""}: session start does not pull it`,
          `Switch back to ${want} when done, or set ops.follow: ${on || "<branch>"} in config.local.yaml to follow this branch.`,
        )
      else if (behind > 0)
        add(
          "ops",
          "fresh",
          "warn",
          `the ops repo is ${behind} commit(s) behind ${target}${ahead ? ` and ${ahead} ahead (diverged)` : ""}: teammates' merged work has not reached this machine`,
          ahead
            ? `Rebase the local commits onto ${target} (git rebase ${target}) or drop them if they landed another way; ops.follow picks the branch followed.`
            : `wh ops pull (session start does it when tracked files are unchanged); ops.follow picks the branch followed.`,
        )
      else add("ops", "fresh", "ok", `the ops repo is up to date with ${target} (ops.follow)`)
    }
    const sync = readJson<SyncState>(syncFile(root))
    let tpl = sync?.template
    if (opts.online && cfg?.template.source)
      tpl = {
        current: String(cfg.template.commit ?? ""),
        ...(await templateLatest(String(cfg.template.source), root)),
      }
    const releaseCmp = tpl?.version && cfg ? compareVersions(tpl.version, cfg.version) : null
    if (tpl?.error) add("ops", "upstream", "info", `could not check for a newer wheelhouse: ${tpl.error}`)
    else if (releaseCmp !== null)
      add(
        "ops",
        "upstream",
        releaseCmp > 0 ? "warn" : "ok",
        releaseCmp > 0
          ? `a newer wheelhouse is available (${cfg?.version} → ${tpl?.version})`
          : `wheelhouse is up to date (latest release ${tpl?.version})`,
        releaseCmp > 0 ? 'Say "upgrade" (the upgrade skill), or wh ops upgrade --dry-run.' : undefined,
      )
    else if (tpl?.latest && cfg?.template.commit && tpl.latest !== cfg.template.commit)
      add(
        "ops",
        "upstream",
        "warn",
        `a newer wheelhouse is available (${String(cfg.template.commit).slice(0, 8)} → ${tpl.latest.slice(0, 8)})`,
        'Say "upgrade" (the upgrade skill), or wh ops upgrade --dry-run.',
      )
    else if (tpl?.latest) add("ops", "upstream", "ok", "wheelhouse is up to date")
    if (!existsSync(join(root, ".claude", "skills"))) {
      if (opts.fix && ops.linkClaudeSkills(root)) fixed.push("linked .claude/skills to .agents/skills")
      else if (process.platform === "win32")
        add(
          "ops",
          "claude-skills",
          "info",
          "Claude Code reads .claude/skills, which is not linked on Windows",
          "If you use Claude Code here, copy the skills you need into .claude/skills (OpenCode reads .agents/skills).",
        )
      else
        add(
          "ops",
          "claude-skills",
          "info",
          ".claude/skills is not linked to .agents/skills (Claude Code will not see the skills)",
          "wh doctor --fix links it.",
          "link it",
        )
    }

    // records branch
    if (sharing.branchLayout(cfg)) {
      const branchName = records.branchName(cfg)
      let state = await sharing.mountState(root)
      // A rebase of the records branch that stopped halfway: --fix clears it, keeping every commit and file.
      if (state === "interrupted" && opts.fix) {
        try {
          const healed = await sharing.recover(root, { force: true })
          if (healed) fixed.push(healed)
        } catch (error) {
          add(
            "records",
            "mount",
            "fail",
            (error as Error).message,
            "Follow the message, then wh doctor --fix again.",
          )
        }
        state = await sharing.mountState(root)
      }
      if (state === "mounted") add("records", "mount", "ok", "records/ is mounted on the records branch")
      else if (state === "interrupted")
        add(
          "records",
          "mount",
          "fail",
          `records/ is stuck in a rebase of ${branchName} that stopped halfway: nothing publishes until it is cleared`,
          "wh doctor --fix clears it (your uncommitted files are saved to .cache/records-rescue/ first).",
          "clear it",
        )
      else if (opts.fix && state !== "wrong-branch") {
        try {
          fixed.push(await sharing.mount(root))
        } catch (error) {
          add(
            "records",
            "mount",
            "fail",
            (error as Error).message,
            "Follow the message, then wh doctor --fix again.",
          )
        }
      } else
        add(
          "records",
          "mount",
          "fail",
          state === "wrong-branch"
            ? "records/ is checked out on another branch"
            : "records/ is not mounted: records live on the records branch",
          state === "wrong-branch"
            ? `git -C records switch ${branchName}`
            : "wh doctor --fix mounts it (or wh record mount).",
          state === "wrong-branch" ? undefined : "mount it",
        )
      if (state === "mounted") {
        const rec = records.recordsDir(root)
        const doing = await git.inProgress(rec)
        if (doing)
          add(
            "records",
            "rebase",
            "warn",
            `a ${doing} is in progress in records/: autosave and publishing wait for it`,
            `Finish it (git -C records ${doing} --continue) or abort it (git -C records ${doing} --abort).`,
          )
        const pushState = sharing.readPushState(root)
        if (pushState?.conflict?.length)
          add(
            "records",
            "publish",
            "warn",
            `publishing records stopped on a conflict in ${pushState.conflict.slice(0, 2).join(", ")}`,
            `git -C records rebase origin/${branchName}, resolve, git -C records rebase --continue, then wh record push.`,
          )
        else if (pushState?.error)
          add(
            "records",
            "publish",
            "info",
            `the last records push failed: ${pushState.error}`,
            "wh record push",
          )
        if (!(await sharing.hasRemote(root)))
          add(
            "records",
            "remote",
            "info",
            "no remote: records stay on this machine",
            "Add one (git remote add origin <url>) to back them up and share them.",
          )
      }
      // Mounted or not: the warning has to show even when what broke is the mount itself.
      const stale = await sharing.staleness(root)
      if (stale)
        add(
          "records",
          "stale",
          "fail",
          `records have not published since ${stale.since.slice(0, 16).replace("T", " ")} UTC: ${stale.reason}`,
          "wh record push shows why; wh doctor --fix clears a stuck rebase.",
        )
      if (cfg?.mode === "team" && !cfg.get("me.handle"))
        add(
          "records",
          "handle",
          "info",
          `your handle in records is "${await records.me(root, cfg)}" (from git user.name)`,
          "Set me.handle in config.local.yaml to choose it.",
        )
    } else
      add(
        "records",
        "layout",
        "info",
        "records live on the default branch (wheelhouse 0.3 and before)",
        "wh record migrate moves them to their own branch with their history; sharing and the site need it.",
      )

    // site
    const host = String(cfg?.get("site.host") ?? "none")
    if (host === "github-pages" && sharing.branchLayout(cfg)) {
      const wf = join(records.recordsDir(root), ".github", "workflows", "wheelhouse-site.yml")
      if (!existsSync(wf))
        add(
          "site",
          "workflow",
          "warn",
          "site.host is github-pages but the records branch has no deploy workflow",
          "wh site setup --host github-pages",
        )
      else add("site", "workflow", "ok", "the site deploys to GitHub Pages when shared records are published")
    } else if (host !== "none" && host !== "github-pages" && host !== "static")
      add("site", "host", "warn", `site.host is ${host}`, "Use none, github-pages or static in config.yaml.")
    if (host !== "none" && uiDeps.depsState(root, "site") === "stale")
      add(
        "site",
        "deps",
        "info",
        "site/ dependencies are older than site/bun.lock",
        "The next wh site or wh report command reinstalls them.",
      )

    // manual
    const m = manual.read(root)
    if (!m.exists)
      add(
        "ops",
        "manual",
        "warn",
        "no MANUAL.md: the agent knows nothing about how this setup runs",
        "Ask for the init skill's manual step.",
      )
    else if (m.placeholder)
      add(
        "ops",
        "manual",
        "warn",
        'MANUAL.md\'s "In short" is still a placeholder',
        "Fill it in (a few lines); it goes into every brief.",
      )
    else add("ops", "manual", "ok", `MANUAL.md: ${Object.keys(m.tools).length} tools listed`)

    if (uiDeps.depsState(root) === "stale")
      add(
        "ops",
        "ui-deps",
        "warn",
        "the UI's dependencies do not match ui/bun.lock (installed before an upgrade?)",
        "wh ui reinstalls them when it starts.",
      )
  }

  // hooks ---------------------------------------------------------------------------------------------------
  if (existsSync(join(root, ".codex", "hooks.json")))
    add("hooks", "codex", "ok", "Codex hook file present (check trust in /hooks)")
  else add("hooks", "codex", "warn", "Codex hook file missing", "Restore .codex/hooks.json (wh ops upgrade).")
  if (existsSync(join(root, ".opencode", "plugins", "wheelhouse", "index.ts")))
    add("hooks", "opencode", "ok", "OpenCode plugin present")
  else
    add(
      "hooks",
      "opencode",
      "warn",
      "OpenCode plugin missing",
      "Restore .opencode/plugins/wheelhouse/ (wh ops upgrade).",
    )
  if (isOps && (await git.isRepo(root))) {
    let hs = await githooks.state(root)
    if (opts.fix && (hs.state === "unset" || hs.state === "moved")) {
      const done = await githooks.ensure(root)
      if (done) fixed.push(done)
      hs = await githooks.state(root)
    }
    if (hs.state === "ok") add("hooks", "git", "ok", "git hooks scan commits and pushes (core.hooksPath)")
    else if (hs.state === "missing")
      add("hooks", "git", "warn", "the git hooks are missing (.githooks/)", "Restore them: wh ops upgrade.")
    else if (hs.state === "other")
      add(
        "hooks",
        "git",
        "warn",
        `core.hooksPath is ${hs.current}, so wheelhouse's git hooks do not run: commits and pushes are not scanned`,
        `To keep yours too, call them from .githooks/ or move them to .git/hooks/ (the wheelhouse hooks run those after their scan), then: git config core.hooksPath ${hs.expected}`,
      )
    else
      add(
        "hooks",
        "git",
        "warn",
        hs.state !== "moved"
          ? "the git hooks are not enabled: commits and pushes are not scanned"
          : existsSync(expand(hs.current, root))
            ? `core.hooksPath points at another worktree's hooks (${hs.current}): commits are not scanned once it is removed`
            : `core.hooksPath points at a moved copy (${hs.current}): commits and pushes are not scanned`,
        "wh doctor --fix",
        "enable them",
      )
  }
  if (isOps) {
    const beat = readJson<Heartbeat>(heartbeatFile(root))
    const entries = Object.entries(beat ?? {})
    if (!entries.length)
      add(
        "hooks",
        "heartbeat",
        "warn",
        "the session hooks have not run here yet",
        "Start your agent in this folder; the brief at the start of a session shows they run.",
      )
    else
      for (const [harness, b] of entries) {
        const days = (Date.now() - new Date(b.at).getTime()) / 86_400_000
        add(
          "hooks",
          `heartbeat.${harness}`,
          days > 14 ? "info" : "ok",
          `${harness} hooks last ran ${days < 1 ? "today" : `${Math.round(days)} days ago`} (${b.event})`,
        )
      }
  }

  // skills --------------------------------------------------------------------------------------------------
  let all: skills.Skill[] = []
  try {
    all = skills.discover(root, cfg)
    add(
      "skills",
      "count",
      "ok",
      `${all.length} skills: ${["kernel", "registry", "local", "repo", "user"].map((s) => `${all.filter((x) => x.source === s).length} ${s}`).join(", ")}`,
    )
  } catch (error) {
    add("skills", "discover", "warn", `could not list skills: ${(error as Error).message}`)
  }
  for (const s of all) {
    if (s.problems.length)
      add(
        "skills",
        `skill.${s.name}`,
        s.source === "user" ? "info" : "warn",
        `${s.name} (${s.scope}): ${s.problems.join("; ")}`,
        "Fix its SKILL.md front matter: name (same as the folder) and description.",
      )
  }
  for (const d of skills.duplicates(all)) {
    const extra = d.userDirs.length < d.scopes.length ? d.userDirs : d.userDirs.slice(1)
    if (d.identical)
      add(
        "skills",
        `duplicate.${d.name}`,
        "info",
        `${d.name} exists more than once with the same content: ${d.scopes.map((x) => short(x)).join(" · ")}`,
        extra.length
          ? `Nothing differs, so the copy here is enough: remove ${extra.map((x) => short(x)).join(" and ")}.`
          : "Keep one copy.",
      )
    else
      add(
        "skills",
        `duplicate.${d.name}`,
        "warn",
        `${d.name} exists more than once, with different content: ${d.scopes.map((x) => short(x)).join(" · ")}`,
        "Keep one copy: remove the user-level one, or drop it from skills.yaml.",
      )
  }
  const checked = await Promise.all(
    all
      .filter((s) => s.scope !== "user" && (s.meta.requires.length || s.meta.check))
      .map(async (s) => {
        const missing = skills
          .checkRequirements(root, s.meta.requires, cfg)
          .filter((r) => !r.ok)
          .map((r) => r.req)
        const check = s.meta.check ? await runCheck(s.meta.check, root) : null
        return { s, missing, check }
      }),
  )
  for (const { s, missing, check } of checked) {
    if (missing.length)
      add(
        "skills",
        `requires.${s.name}`,
        "warn",
        `${s.name} needs ${missing.join(", ")}`,
        "Install or configure what is missing; the skill's SKILL.md says how.",
      )
    else if (check && !check.ok)
      add(
        "skills",
        `check.${s.name}`,
        sandboxed() && SANDBOX_SIGNATURE.test(check.out) ? "info" : "warn",
        sandboxed() && SANDBOX_SIGNATURE.test(check.out)
          ? `${s.name}: \`${s.meta.check}\` failed: ${check.out} → inconclusive under the sandbox; re-run with dangerouslyDisableSandbox: true`
          : `${s.name}: \`${s.meta.check}\` failed: ${check.out}`,
        "Follow the skill's setup steps.",
      )
    else add("skills", `ready.${s.name}`, "ok", `${s.name} has what it needs`)
  }
  if (isOps) {
    try {
      const reg = skills.registryStatus(root)
      const toSync = reg.filter((r) => r.state === "missing" || r.state === "changed")
      if (toSync.length && opts.fix) {
        for (const r of await skills.sync(root, { names: toSync.map((x) => x.name) }))
          fixed.push(`skill ${r.name}: ${r.action} ${r.detail}`.trim())
      } else
        for (const r of reg) {
          if (r.state === "ok") continue
          const state: State =
            r.state === "edited" || (r.state === "skipped" && r.entry.optional) ? "info" : "warn"
          add(
            "skills",
            `registry.${r.name}`,
            state,
            `${r.name}: ${r.detail}`,
            r.state === "skipped" ? undefined : "wh skills sync",
            r.state === "missing" || r.state === "changed" ? "sync it" : undefined,
          )
        }
    } catch (error) {
      add("skills", "registry", "fail", (error as Error).message, "Fix skills.yaml.")
    }
    const notes = readNotes(root)
    const registered = skills.readRegistrySafe(root)
    const declined = new Set(skills.readDeclined(root))
    const elsewhere = new Set(all.map((s) => s.name))
    const lacking = Object.keys(notes?.newSkills ?? {}).filter(
      (n) => !(n in registered) && !declined.has(n) && !elsewhere.has(n),
    )
    if (lacking.length)
      add(
        "skills",
        "new-defaults",
        "info",
        `wheelhouse ${notes?.to.version} added default skills your skills.yaml lacks: ${lacking.join(", ")}`,
        `To install them, copy their entries from \`newSkills\` in .cache/upgrade.json (or the template's seed/skills.yaml) into skills.yaml, then wh skills sync. Not wanted: list them under \`declined:\` in skills.yaml (declined: [${lacking.join(", ")}]).`,
      )
    let latest = readJson<SyncState>(syncFile(root))?.skills ?? []
    if (opts.online) latest = await skills.outdated(root)
    for (const o of latest)
      add(
        "skills",
        `update.${o.name}`,
        "info",
        `${o.name} has an update: ${o.detail}`,
        `wh skills update ${o.name}`,
      )
    const seenFile = join(cacheDir(root), "skills-seen.json")
    const seen = new Set(readJson<string[]>(seenFile))
    const fresh = all.filter((s) => s.scope !== "user" && !seen.has(`${s.scope}:${s.name}`))
    if (seen.size)
      for (const s of fresh)
        add(
          "skills",
          `new.${s.name}`,
          "info",
          `new skill ${s.name} (${s.scope})${s.meta.requires.length || s.meta.check ? "" : ": declares no requirements"}`,
          s.meta.requires.length || s.meta.check
            ? undefined
            : "If it needs a CLI, MCP server or setting, add metadata.wheelhouse (requires, check) so doctor can track it.",
        )
    writeFileSync(
      seenFile,
      JSON.stringify(
        all
          .filter((s) => s.scope !== "user")
          .map((s) => `${s.scope}:${s.name}`)
          .toSorted(),
      ),
    )
  }

  // The skill index (the prompt hook's "Likely skills"): there, and up to date with the map and the mirrors?
  if (cfg?.isOpsRepo && cfg.repos.length && !sandboxMode.on()) {
    let fresh = await skillindex.freshness(root, cfg)
    let have = skillindex.load(root)
    if (opts.fix && (!have || indexDue(fresh))) {
      try {
        // Local reads (folders, mirrors) always; the on-request repos' small fetch only with --online.
        const r = await skillindex.refresh(root, cfg, { fetch: opts.online === true })
        fixed.push(`refreshed the skill index: ${r.skills} skills in ${r.repos} repos`)
        fresh = await skillindex.freshness(root, cfg)
        have = skillindex.load(root)
      } catch (error) {
        add(
          "skills",
          "index-refresh",
          "info",
          `could not refresh the skill index: ${(error as Error).message}`,
        )
      }
    }
    if (!have)
      add(
        "skills",
        "index",
        "info",
        "no skill index yet: the prompt hook cannot suggest your repos' skills",
        "wh skills index --fetch (or wh doctor --fix --online)",
        "build it",
      )
    else {
      const count = skillindex.allSkills(have).length
      const lagging = [...fresh.behind, ...fresh.old].toSorted()
      if (fresh.missing.length)
        add(
          "skills",
          "index",
          "info",
          `the skill index has not read ${fresh.missing.join(", ")} yet (${count} skills indexed)`,
          `wh skills index ${fresh.missing.join(" ")} --fetch (or wh doctor --fix --online)`,
          "read them",
        )
      if (lagging.length)
        add(
          "skills",
          "index-fresh",
          "info",
          `the skill index is behind for ${lagging.join(", ")}: their skills may have changed since it read them`,
          "wh skills index (wh sync refreshes it every sync.every; on-request repos once a day)",
          "refresh it",
        )
      if (fresh.failed.length)
        add(
          "skills",
          "index-failed",
          "info",
          `the skill index could not read ${fresh.failed.join(", ")} last time (their earlier skills are kept)`,
          `wh skills index ${fresh.failed.join(" ")} --fetch`,
        )
      if (!fresh.missing.length && !lagging.length)
        add(
          "skills",
          "index",
          "ok",
          `skill index up to date: ${count} skills in ${Object.keys(have.repos).length} repos`,
        )
    }
  }

  // mcp and browse ------------------------------------------------------------------------------------------
  const servers = mcp.servers(root).filter((s) => s.enabled)
  add(
    "mcp",
    "servers",
    servers.length ? "ok" : "info",
    servers.length
      ? `${servers.length} MCP servers configured: ${[...new Set(servers.map((s) => s.name))].join(", ")}`
      : "no MCP servers configured for this ops repo or globally",
  )
  const wantsBrowse = isOps && Boolean(skills.readRegistrySafe(root).browse)
  if (wantsBrowse || which("browse")) {
    if (!which("browse"))
      add(
        "browse",
        "installed",
        "info",
        "browse is not installed: the agent cannot use your logged-in browser",
        "Install browse, then run `browse install` to pair your browser and configure your agents (its MCP server brings the browse skill).",
      )
    else {
      add("browse", "installed", "ok", "browse is installed")
      if (!servers.some((s) => s.name.toLowerCase().includes("browse")))
        add(
          "browse",
          "mcp",
          "info",
          "no browse MCP server found in the OpenCode config (here or global) or .mcp.json",
          "If the agent has no browse tools, run `browse install` and choose OpenCode.",
        )
      if (opts.online) {
        // `browse status --json` (browse 0.4 dropped `browse doctor`): connected, or the next step it names.
        const s = await browseStatus(root)
        add(
          "browse",
          "status",
          s.connected ? "ok" : "warn",
          s.connected ? "browse is connected to your browser" : `browse is not connected: ${s.why}`,
          s.connected ? undefined : "Run `browse status` and follow it (`browse install` pairs the browser).",
        )
      }
    }
  }

  // context -------------------------------------------------------------------------------------------------
  if (isOps) {
    const m = manual.read(root)
    const tools = Object.entries(m.tools)
    if (tools.length) {
      const serverNames = servers.map((s) => s.name.toLowerCase())
      const provided = new Set(all.flatMap((s) => s.meta.provides))
      const notYet: string[] = []
      for (const [cap, tool] of tools) {
        const words = tool.toLowerCase()
        const hints = Object.entries(CONNECT_HINTS).filter(([k]) => words.includes(k))
        const connected =
          provided.has(cap) ||
          hints.some(
            ([, h]) =>
              h.mcp.some((n) => serverNames.some((s) => s.includes(n))) || h.bin.some((b) => which(b)),
          ) ||
          serverNames.some((s) => s.includes(cap))
        if (!connected) notYet.push(`${cap} (${tool})`)
      }
      if (notYet.length)
        add(
          "context",
          "tools",
          "info",
          `${tools.length - notYet.length} of ${tools.length} tools in MANUAL.md are connected; not yet: ${notYet.join(", ")}`,
          "Ask for the wheelhouse skill's context audit: it suggests an MCP server, CLI, folder or browse for each.",
        )
      else add("context", "tools", "ok", `all ${tools.length} tools in MANUAL.md are connected`)
    }
  }

  // repos ---------------------------------------------------------------------------------------------------
  const managed = cfg?.repos.some((r) => r.kind === "url")
    ? await worktrees.list(root, cfg).catch(() => [])
    : []
  for (const r of cfg?.repos ?? []) {
    if (r.kind === "url") {
      const mirrored = existsSync(join(worktrees.mirrorDir(r), "HEAD"))
      if (!mirrored && r.clone === "on-request")
        add(
          "repos",
          r.name,
          "info",
          `${r.name} is cloned only on request${r.sizeHint ? ` (${r.sizeHint})` : ""}, and is not yet`,
          `When it is needed: wh repos sync ${r.name}`,
        )
      else if (!mirrored && opts.fix) {
        try {
          fixed.push(
            r.standing
              ? await worktrees.standing(root, cfg as Ops, r)
              : `${r.name}: mirrored ${await worktrees.ensureMirror(r)}`,
          )
        } catch (error) {
          add(
            "repos",
            r.name,
            "warn",
            `${r.name}: cannot mirror ${r.url}: ${(error as Error).message.split("\n")[0]}`,
            "Check the URL and your access to it.",
          )
        }
      } else if (!mirrored)
        add(
          "repos",
          r.name,
          "info",
          `${r.name} is not mirrored yet (${r.url})`,
          `wh repos sync ${r.name}`,
          "clone it",
        )
      else if (r.standing && !managed.some((w) => w.repo === r.name && w.standing))
        add("repos", r.name, "info", `${r.name} has no standing worktree`, `wh repos sync ${r.name}`)
      else
        add(
          "repos",
          r.name,
          "ok",
          `${r.name}: wt/${r.name}/ (${managed.filter((w) => w.repo === r.name).length} worktree(s))`,
        )
      if (opts.online && mirrored) {
        const reach = await git.run(["ls-remote", "--heads", "origin"], worktrees.mirrorDir(r), {
          check: false,
          timeoutMs: 20_000,
        })
        if (reach.code !== 0)
          add(
            "repos",
            `${r.name}.reach`,
            "warn",
            `${r.name}: the remote does not answer: ${reach.stderr.trim().split("\n")[0]}`,
            "Check your access (VPN, credentials) to the remote.",
          )
      }
    } else if (!r.path) continue
    else if (!existsSync(r.path))
      add("repos", r.name, "fail", `${short(r.path)} does not exist`, "Fix its path in repos.yaml.")
    else if (!(await git.isRepo(r.path)))
      add(
        "repos",
        r.name,
        "warn",
        `${short(r.path)} is not a git repo: changes there cannot be reviewed or undone`,
        "`git init` it, or accept the risk.",
      )
    else add("repos", r.name, "ok", short(r.path))
    if (!r.about)
      add(
        "repos",
        `${r.name}.about`,
        "warn",
        `${r.name} has no about line, so requests cannot be routed to it`,
        "Add about: in repos.yaml.",
      )
  }
  if (isOps && cfg && !cfg.repos.length)
    add("repos", "none", "info", "no repos in repos.yaml yet", "The init skill adds them.")
  if (isOps && managed.length) {
    // Finished worktrees: with cleanup on, wh sync moves them to the trash; otherwise doctor names them.
    if (cfg && worktrees.cleanupMode(cfg) !== "auto")
      for (const f of await worktrees.finished(root, cfg).catch(() => []))
        add(
          "repos",
          `wt.${f.id}`,
          "info",
          `${f.id} looks finished: ${f.why}`,
          "wh wt gc (to the trash, 30 days)",
        )
    const closed = new Set(
      records
        .allRecords(root)
        .filter((r) => r.status === "done" || r.status === "archived")
        .map((r) => r.rel(root)),
    )
    for (const w of managed)
      if (w.standing && w.changes)
        add(
          "repos",
          `wt.${w.id}`,
          "warn",
          `${w.id} (${w.repo}'s standing worktree) has local changes, so wh sync no longer refreshes it`,
          `Move the changes to a worktree (wh wt new ${w.repo}/<slug> --branch <name>, then carry them over) or discard them in wt/${w.id} (git status shows what)`,
        )
      else if (!w.standing && w.unpushed && w.records.length && w.records.every((r) => closed.has(r)))
        add(
          "repos",
          `wt.${w.id}`,
          "warn",
          `${w.id}: its records are closed, but ${w.unpushed} commit(s) are on no remote branch`,
          `Push them (wh wt push ${w.id}), or wh wt rm ${w.id} --force to keep them only in the trash`,
        )
    const t = worktrees.trash(root)
    if (t.length)
      add(
        "repos",
        "trash",
        "info",
        `${t.length} removed worktree(s) in the trash (kept 30 days)`,
        "wh wt trash lists them; wh wt restore <entry> brings one back.",
      )
  }

  // records and signals -------------------------------------------------------------------------------------
  if (isOps) {
    const recs = records.allRecords(root)
    let problems = 0
    for (const r of recs) {
      if (r.status === "done" || r.status === "archived") continue
      for (const p of records.lint(r)) {
        if (++problems <= 5)
          add(
            "records",
            `record.${r.slug}`,
            "warn",
            `${r.rel(root)}/${p.file}: ${p.message}`,
            "Fix the record's files.",
          )
      }
    }
    if (problems > 5) add("records", "more", "warn", `${problems - 5} more record problems`, "wh record lint")
    const dormant = records.tidy(root, cfg?.num("records.dormant_after_days", 14) ?? 14)
    if (dormant.length)
      add(
        "records",
        "dormant",
        "info",
        `${dormant.length} records went quiet`,
        'Say "tidy my records" (wh record tidy).',
      )
    if (!problems) add("records", "lint", "ok", `${recs.length} records, none with problems`)
    const ready = signals.readyCount(root)
    if (ready)
      add(
        "signals",
        "ready",
        "info",
        `${ready} signal clusters are ready to triage`,
        'Say "improve" (the improve skill).',
      )
  }

  // recipes --------------------------------------------------------------------------------------------------
  if (isOps && cfg) {
    try {
      const scheduled = recipes.scheduledOk(root, cfg)
      if (scheduled.length) {
        const installed = await recipes.timerInstalled(root)
        if (!installed)
          add(
            "recipes",
            "timer",
            "warn",
            `${scheduled.length} scheduled recipe(s) but no timer: they only fire when something else runs \`wh recipe due\``,
            "wh recipe install (once per machine; --print from a sandboxed session)",
          )
        else
          add(
            "recipes",
            "timer",
            "ok",
            `${scheduled.length} scheduled recipe(s), timer every ${recipes.TIMER_MINUTES} minutes`,
          )
        for (const h of recipes.health(root, cfg))
          if (h.problem && h.problem !== "not scheduled (manual)")
            add("recipes", `recipe.${h.slug}`, "warn", `${h.slug}: ${h.problem}`, `wh recipe test ${h.slug}`)
      }
    } catch {
      // a broken recipes list never breaks doctor
    }
  }

  // your checks ---------------------------------------------------------------------------------------------
  let local: LocalCheck[] = []
  try {
    local = cfg?.checks() ?? []
  } catch {
    local = []
  }
  // A check that reaches the network or another machine runs only when asked for, so a plane or a flaky
  // link never reddens an offline doctor.
  const results = await Promise.all(
    local.filter((c) => opts.online || !c.online).map(async (c) => ({ c, r: await runCheck(c.run, root) })),
  )
  const offline = local.filter((c) => c.online && !opts.online).length
  if (offline)
    add(
      "local",
      "online",
      "info",
      `${offline} online check(s) skipped`,
      "Run `wh doctor --online` to include them.",
    )
  for (const { c, r } of results) {
    const state = r.ok
      ? "ok"
      : c.optional
        ? "info"
        : sandboxed() && SANDBOX_SIGNATURE.test(r.out)
          ? "info"
          : "warn"
    const message = r.ok ? `${c.id}: ok` : `${c.id}: \`${c.run}\` failed${r.out ? `: ${r.out}` : ""}`
    add(
      "local",
      c.id,
      state,
      state === "info" && !r.ok && !c.optional
        ? `${message} → inconclusive under the sandbox; re-run with dangerouslyDisableSandbox: true`
        : message,
      r.ok ? undefined : c.fix || undefined,
    )
  }

  return finish(root, checks, fixed, opts)
}

/** `migrations:` in config.yaml: a malformed list fails, a pending step warns, a failed one fails; --fix runs
 * them as `wh migrate` does. */
async function migrationFindings(
  root: string,
  cfg: Ops,
  opts: { fix?: boolean },
  add: (section: string, id: string, state: State, message: string, fix?: string, auto?: string) => void,
  fixed: string[],
) {
  let todo
  try {
    todo = migrations.pending(root, cfg)
  } catch (error) {
    add("ops", "migrations", "fail", (error as Error).message, "Fix the migrations list in config.yaml.")
    return
  }
  if (todo.length && opts.fix) {
    const r = await migrations.run(root, cfg)
    for (const s of r.steps.filter((x) => x.ok)) fixed.push(`ran the one-time step ${s.id}`)
    todo = migrations.pending(root, cfg)
  }
  const state = migrations.readState(root)
  for (const m of todo) {
    const s = state[m.id]
    if (s?.failed_at)
      add(
        "ops",
        `migration.${m.id}`,
        "fail",
        `${m.id} failed: ${s.output?.[0] ?? "no output"}`,
        "wh migrate shows why and runs it again",
        "runs it again",
      )
    else add("ops", `migration.${m.id}`, "warn", `${m.id} pending: ${m.why}`, "wh migrate", "runs it")
  }
  if (!todo.length && cfg.migrations().length)
    add("ops", "migrations", "ok", `${cfg.migrations().length} one-time step(s) done here`)
}

function finish(root: string, checks: Check[], fixed: string[], opts: { online?: boolean }): Report {
  const counts: Record<State, number> = { ok: 0, info: 0, warn: 0, fail: 0 }
  for (const c of checks) counts[c.state]++
  const report: Report = { at: new Date().toISOString(), online: Boolean(opts.online), counts, checks, fixed }
  try {
    writeFileSync(join(cacheDir(root), "doctor.json"), JSON.stringify(report, null, 1))
  } catch {
    // a read-only checkout still gets its report printed
  }
  return report
}

export function cached(root: string): Report | null {
  return readJson<Report>(join(cacheDir(root), "doctor.json"))
}

/** One line for the brief, from the cached report. Empty when all is well or nothing is cached. */
export function healthLine(root: string): string {
  const r = cached(root)
  if (!r) return ""
  const bad = r.checks.filter((c) => c.state === "fail" || c.state === "warn")
  if (!bad.length) return ""
  const fails = bad.filter((c) => c.state === "fail").length
  const top = bad.slice(0, 3).map((c) => c.message)
  return `Health: ${fails ? `${fails} failing, ` : ""}${bad.length - fails} warnings (wh doctor). ${top.join(" · ")}`
}

#!/usr/bin/env bun
// wheelhouse command line: `bun src/cli.ts <command>`, or `wh <command>` once `wh setup shim` has run.
// Exit codes: 0 ok · 1 failed · 2 usage · 3 problems found or refused.

import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import * as checkouts from "./lib/checkouts.ts"
import * as clones from "./lib/clones.ts"
import { ConfigError, Ops, tryOps } from "./lib/config.ts"
import * as creds from "./lib/creds.ts"
import { isMap } from "./lib/yaml.ts"
import * as dashboard from "./lib/dashboard.ts"
import * as doctor from "./lib/doctor.ts"
import * as follow from "./lib/follow.ts"
import * as git from "./lib/git.ts"
import { GitError } from "./lib/git.ts"
import * as githooks from "./lib/githooks.ts"
import * as hook from "./lib/hook.ts"
import * as lifecycle from "./lib/lifecycle.ts"
import * as migrations from "./lib/migrations.ts"
import * as ops from "./lib/ops.ts"
import * as paths from "./lib/paths.ts"
import * as policy from "./lib/policy.ts"
import * as recipes from "./lib/recipes.ts"
import * as records from "./lib/records.ts"
import * as sandbox from "./lib/sandbox.ts"
import * as scan from "./lib/scan.ts"
import * as sharing from "./lib/sharing.ts"
import * as shim from "./lib/shim.ts"
import * as signals from "./lib/signals.ts"
import * as site from "./lib/site.ts"
import * as skills from "./lib/skills.ts"
import * as skillindex from "./lib/skillindex.ts"
import * as uiDeps from "./lib/ui.ts"
import { skillsSnippet as upgradeSkillsSnippet, upgrade } from "./lib/upgrade.ts"
import * as worktrees from "./lib/worktrees.ts"

export const VERSION = "0.11.1"

class UsageError extends Error {
  override name = "UsageError"
}

type Flags = Record<string, string | boolean | string[] | undefined>
type Handler = (args: string[], flags: Flags) => Promise<number> | number

interface Command {
  usage: string
  summary: string
  options?: Record<string, { type: "string" | "boolean"; short?: string; multiple?: boolean }>
  run: Handler
}

const root = () => paths.root()
/** Every scalar leaf of a nested map, as [dotted path, text]. */
function flatten(data: Record<string, unknown>, prefix = ""): [string, string][] {
  const out: [string, string][] = []
  for (const [k, v] of Object.entries(data)) {
    const p = prefix ? `${prefix}.${k}` : k
    if (isMap(v) && !Array.isArray(v)) out.push(...flatten(v, p))
    else out.push([p, Array.isArray(v) ? v.join(", ") : String(v)])
  }
  return out
}
/** A config value as JSON: a plain map, a plain array, or a scalar. */
function yamlValue(v: unknown): unknown {
  if (Array.isArray(v)) return v
  if (isMap(v)) return Object.fromEntries(flatten(v))
  return v
}
const json = (data: unknown) => console.log(JSON.stringify(data, null, 2))
const str = (v: unknown) => (typeof v === "string" ? v : undefined)

/** --path (repeated, or comma-separated) and the history window, for a sandbox's fast clones. */
function fastOpts(f: Flags): {
  paths?: string[]
  history?: { since?: string; commits?: number; all?: boolean }
} {
  const raw = Array.isArray(f.path) ? f.path.map(String) : f.path ? [String(f.path)] : []
  const list = raw
    .flatMap((p) => p.split(","))
    .map((p) => p.trim())
    .filter(Boolean)
  const commits = str(f.commits)
  if (commits !== undefined && !/^\d+$/.test(commits)) throw new UsageError("--commits takes a whole number")
  const history =
    f.since || commits || f["all-history"]
      ? {
          since: str(f.since),
          commits: commits === undefined ? undefined : Number(commits),
          all: Boolean(f["all-history"]),
        }
      : undefined
  return { paths: list.length ? list : undefined, history }
}

function table(rows: string[][]): string {
  const widths: number[] = []
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)))
  return rows
    .map((r) =>
      r
        .map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
        .join("  ")
        .trimEnd(),
    )
    .join("\n")
}

function need(args: string[], n: number, usage: string) {
  if (args.length < n) throw new UsageError(`usage: wh ${usage}`)
}

const MARK: Record<doctor.State, string> = { ok: "ok  ", info: "info", warn: "warn", fail: "FAIL" }

/** The clipboard's text, on each platform. */
async function fromClipboard(): Promise<string> {
  const commands: [string[], string[]][] = [
    [["pbpaste"], ["powershell", "-NoProfile", "-Command", "Get-Clipboard"]],
    [["wl-paste"], ["xclip", "-o", "-selection", "clipboard"]],
  ]
  const [first, second] = commands[process.platform === "win32" ? 1 : 0] as [string[], string[]]
  for (const argv of [first, second]) {
    try {
      const p = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
      const out = await new Response(p.stdout).text()
      if ((await p.exited) === 0) return out
    } catch {
      // try the next
    }
  }
  throw new UsageError("no clipboard tool found (pbpaste, wl-paste, xclip or Get-Clipboard); use --stdin")
}

/** A value typed with the echo off, through the shell (Bun has no raw-mode stdin). */
async function hiddenPrompt(name: string): Promise<string> {
  console.error(`value for ${name}: `)
  const p = Bun.spawn(["sh", "-c", 'IFS= read -r -s v; printf "%s" "$v"'], {
    stdin: "inherit",
    stdout: "pipe",
    stderr: "ignore",
  })
  const out = await new Response(p.stdout).text()
  await p.exited
  console.error("")
  return out
}

async function readLine(): Promise<string> {
  const lines = console[Symbol.asyncIterator]()
  const { value } = await lines.next()
  return String(value ?? "")
}

/**
 * After a background push: a conflict becomes a note for the next prompt at once; failures are counted, and the
 * third in a row becomes a note (one failure is usually the network). Success resets the count.
 */
function autoPushOutcome(opsRoot: string, conflict: string[] | null, failed: string | null) {
  const f = join(paths.cacheDir(opsRoot), "autopush-failures")
  let count = 0
  try {
    count = Number(readFileSync(f, "utf-8").trim()) || 0
  } catch {
    count = 0
  }
  if (conflict)
    hook.addNote(
      opsRoot,
      `Publishing records stopped on a conflict with what others published, in ${conflict.join(", ")}: \`wh record push\` shows how to resolve it.`,
    )
  count = failed ? count + 1 : 0
  if (failed && count === 3)
    hook.addNote(
      opsRoot,
      `Publishing records failed three times in a row (${failed}): \`wh record push\` shows why.`,
    )
  try {
    writeFileSync(f, String(count))
  } catch {
    // counted again next time
  }
}

/** `wh ui --web`: serve the dashboard on 127.0.0.1 until Ctrl+C. Needs no UI dependencies (OpenTUI is not loaded). */
async function uiWeb(portFlag: string | undefined): Promise<number> {
  const r0 = root()
  if (portFlag !== undefined) {
    const n = Number(portFlag)
    if (!Number.isInteger(n) || n < 0 || n > 65_535) throw new UsageError("--port takes a port number")
  }
  let refresh = 3
  try {
    refresh = new Ops(r0).num("ui.refresh_seconds", 3)
  } catch {
    refresh = 3
  }
  const bun = hook.bunPath()
  if (!bun) throw new Error("bun is not on PATH")
  const proc = Bun.spawn([bun, join(r0, "ui", "src", "web", "server.ts")], {
    // Not ui/: its bunfig preloads OpenTUI, which the web UI does not need installed.
    cwd: r0,
    env: {
      ...process.env,
      WHEELHOUSE_ROOT: r0,
      WHEELHOUSE_BUN: bun,
      WHEELHOUSE_REFRESH_SECONDS: String(refresh),
      ...(portFlag === undefined ? {} : { WHEELHOUSE_WEB_PORT: portFlag }),
    },
    stdio: ["inherit", "inherit", "inherit"],
  })
  // Ctrl+C reaches the server too (same process group): it stops cleanly, and this waits for it instead of dying.
  process.on("SIGINT", () => proc.kill("SIGINT"))
  process.once("SIGTERM", () => proc.kill("SIGTERM"))
  return await proc.exited
}

/** A worktree's install or codegen state, in a word or two. */
function stepText(s: worktrees.InstallState | null): string {
  if (!s) return ""
  if (s.done) return s.code === 0 ? "ok" : `failed (${s.code})`
  return s.died ? "stopped (never finished)" : "running"
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return ""
  return await new Response(Bun.stdin.stream()).text()
}

/** A recipe's last gate skip, for `wh recipe list` and `health`. */
const skipLine = (s: recipes.Skip) => `last skipped: ${s.reason} at ${s.at.slice(0, 16).replace("T", " ")}`

/** A one-time step's state, for `wh migrate --list`. */
const minute = (iso?: string) => (iso ?? "").slice(0, 16).replace("T", " ")

function migrationState(state: migrations.StepState | null): string {
  if (!state) return "pending"
  if (state.ok) return `done ${minute(state.done_at)}`
  const tries = `${state.tries ?? 1} ${state.tries === 1 || !state.tries ? "try" : "tries"}`
  if (state.failed_at)
    return `failed ${minute(state.failed_at)} (${tries}): ${state.output?.[0] ?? ""}`.trimEnd()
  return `pending (stopped at a hook's time limit ${minute(state.stopped_at)})`
}

const COMMANDS: Record<string, Command> = {
  secret: {
    usage: "secret store <name> [--stdin | --from-clipboard] | list",
    summary: "a credential this user stores once, outside the repo, for a skill's tools",
    options: {
      stdin: { type: "boolean" },
      "from-clipboard": { type: "boolean" },
    },
    async run(args, f) {
      const [action, name] = args
      if (action === "list") {
        const list = creds.names()
        if (!list.length) console.log("no secrets stored (wh secret store <name>)")
        else for (const s of list) console.log(`${s.name}\t${s.at}`)
        return 0
      }
      if (action !== "store" || !name)
        throw new UsageError("usage: wh secret store <name> [--stdin|--from-clipboard]")
      // The value never comes from an argument: it would sit in the shell history and the process list.
      let value = ""
      if (f["from-clipboard"]) value = await fromClipboard()
      else if (!f.stdin && process.stdin.isTTY && process.platform !== "win32")
        value = await hiddenPrompt(name)
      else value = await new Response(Bun.stdin.stream()).text()
      creds.store(name, value)
      console.log(`${name} stored (mode 600, outside every repo); wh doctor checks it as secret:${name}`)
      return 0
    },
  },
  config: {
    usage: "config get <dotted> | has <dotted> | keys <dotted> | dump [--json]",
    summary: "read this ops repo's config the way the kernel does, for scripts",
    options: { json: { type: "boolean" } },
    run(args, f) {
      const [action, path = ""] = args
      const cfg = new Ops(root())
      if (action === "dump") {
        const flat = flatten(cfg.config)
        if (f.json) json(Object.fromEntries(flat))
        else for (const [k, v] of flat) console.log(`${k}\t${v}`)
        return 0
      }
      if (action === "has") return cfg.get(path) === undefined ? 1 : 0
      if (action === "get" || action === "keys") {
        const v = cfg.get(path)
        if (v === undefined) {
          console.error(`wh: no setting ${path}`)
          return 3
        }
        if (action === "get") {
          if (f.json) json(yamlValue(v))
          else if (isMap(v)) for (const [k, val] of flatten(v)) console.log(`${k}\t${val}`)
          else console.log(String(v))
          return 0
        }
        if (!isMap(v) || Array.isArray(v)) {
          console.error(`wh: ${path} is not a mapping`)
          return 3
        }
        if (f.json) json(Object.keys(v))
        else for (const k of Object.keys(v)) console.log(k)
        return 0
      }
      throw new UsageError("usage: wh config get|has|keys|dump")
    },
  },
  doctor: {
    usage: "doctor [--online] [--fix] [--json] [--all]",
    summary: "check this machine and this ops repo, with a fix for each problem",
    options: {
      online: { type: "boolean" },
      fix: { type: "boolean" },
      json: { type: "boolean" },
      all: { type: "boolean" },
    },
    async run(_a, f) {
      const r = await doctor.run(root(), { online: Boolean(f.online), fix: Boolean(f.fix) })
      if (f.json) json(r)
      else {
        let section = ""
        for (const c of r.checks) {
          if (!f.all && c.state === "ok") continue
          if (c.section !== section) {
            section = c.section
            console.log(`\n${section}`)
          }
          console.log(`  [${MARK[c.state]}] ${c.message}`)
          if (c.state !== "ok" && c.fix)
            console.log(`         fix: ${c.fix}${c.auto ? "  (wh doctor --fix can)" : ""}`)
        }
        for (const x of r.fixed) console.log(`  [fixed] ${x}`)
        const { ok, info, warn, fail } = r.counts
        console.log(
          `\n${ok} ok, ${info} info, ${warn} warnings, ${fail} failing${f.all ? "" : " (--all shows the ok ones)"}`,
        )
      }
      return r.counts.fail ? 3 : 0
    },
  },
  migrate: {
    usage: "migrate [--list] [--json]",
    summary: "run the ops repo's pending one-time steps (migrations: in config.yaml) on this checkout",
    options: { list: { type: "boolean" }, json: { type: "boolean" } },
    async run(args, f) {
      if (args.length) throw new UsageError(`usage: wh ${COMMANDS.migrate?.usage}`)
      const r0 = root()
      const cfg = new Ops(r0)
      if (f.list) {
        const all = migrations.list(r0, cfg)
        if (f.json) json(all.map(({ step, state }) => ({ ...step, state })))
        else if (!all.length) console.log("no one-time steps (migrations: in config.yaml)")
        else
          console.log(
            table([
              ["STEP", "STATE", "WHY"],
              ...all.map(({ step, state }) => [step.id, migrationState(state), step.why]),
            ]),
          )
        return 0
      }
      const todo = migrations.pending(r0, cfg)
      if (!todo.length) {
        if (f.json) json({ busy: false, steps: [], pending: [] })
        else console.log("nothing to do: every one-time step is done here")
        return 0
      }
      if (!f.json) for (const m of todo) console.log(`${m.id}: ${m.why}`)
      const r = await migrations.run(r0, cfg)
      if (f.json) json(r)
      else if (r.busy) console.log("another session is running them now; try again in a minute")
      else
        for (const s of r.steps) {
          if (s.ok) console.log(`${s.id}: done${s.output.length ? ` — ${s.output.at(-1)}` : ""}`)
          else {
            console.log(`${s.id}: failed (${s.timedOut ? "timed out" : `exit ${s.exit}`})`)
            for (const line of s.output) console.log(`  ${line}`)
          }
        }
      if (!f.json && !r.busy && r.pending.length)
        console.log(`still pending: ${r.pending.join(", ")} (fix the failure, then wh migrate again)`)
      return r.pending.length ? 1 : 0
    },
  },
  brief: {
    usage: "brief",
    summary: "print the session brief",
    async run() {
      console.log(await hook.brief(root()))
      return 0
    },
  },
  status: {
    usage: "status [--dirty] [--json]",
    summary: "every checkout (ops repo, repos, their worktrees) with changes, ahead/behind, branch",
    options: { dirty: { type: "boolean" }, json: { type: "boolean" } },
    async run(_a, f) {
      let list = await checkouts.list(root())
      if (f.dirty) list = list.filter((c) => c.changes > 0 || c.ahead > 0 || c.state)
      if (f.json) {
        json(list.map((c) => ({ ...c, age: checkouts.age(c.lastCommit) })))
        return 0
      }
      const rows = [["CHG", "↑↓", "CHECKOUT", "BRANCH", "STATE", "AGE", "PATH"]]
      for (const c of list)
        rows.push([
          c.isGit ? String(c.changes) : "-",
          [c.ahead ? `↑${c.ahead}` : "", c.behind ? `↓${c.behind}` : ""].join(""),
          c.label,
          c.isGit
            ? (c.branch ?? `detached@${(c.oid ?? "").slice(0, 7)}`)
            : c.notCloned
              ? "not cloned"
              : c.exists
                ? "not git"
                : "missing",
          c.state ?? "",
          checkouts.age(c.lastCommit),
          paths.short(c.path),
        ])
      console.log(table(rows))
      return 0
    },
  },
  dashboard: {
    usage: "dashboard --json [--cached | --quick]",
    summary:
      "everything the UI shows, as JSON; --cached prints the last one built (exit 3 when there is none), --quick reuses its git state",
    options: { json: { type: "boolean" }, cached: { type: "boolean" }, quick: { type: "boolean" } },
    async run(_args, f) {
      const r0 = root()
      if (f.cached) {
        const text = dashboard.cachedText(r0)
        if (text === null) return 3
        console.log(text)
        return 0
      }
      json(await dashboard.buildAndCache(r0, { quick: Boolean(f.quick) }))
      return 0
    },
  },
  record: {
    usage:
      "record new|session|list|status|lint|evidence|tidy|health|snooze|share|save|push|pull|pending|migrate|mount ...",
    summary: "investigations, workstreams and reports; sharing them through the records branch",
    options: {
      title: { type: "string" },
      summary: { type: "string" },
      angle: { type: "string" },
      all: { type: "boolean" },
      json: { type: "boolean" },
      auto: { type: "boolean" },
      quiet: { type: "boolean" },
      private: { type: "boolean" },
      share: { type: "boolean" },
      ticket: { type: "string" },
      link: { type: "string", multiple: true },
      note: { type: "string" },
      online: { type: "boolean" },
      fix: { type: "boolean" },
      session: { type: "boolean" },
    },
    async run(args, f) {
      const [action, ...rest] = args
      const r0 = root()
      if (action === "new") {
        need(
          rest,
          2,
          'record new investigation|workstream|recipe <slug> --title "..." [--summary "..."] [--angle "..."] [--share|--private] [--ticket KEY] [--link <record>]...',
        )
        if (!f.title) throw new UsageError('record new needs --title "..."')
        const kind = rest[0] as records.RecordKind
        if (!(kind in records.KINDS)) throw new UsageError("kind must be investigation, workstream or recipe")
        if (kind === "report")
          throw new UsageError('a report is created with `wh report new <slug> --title "..."`')
        const { dir, session } = await records.create(r0, kind, rest[1] as string, String(f.title), {
          summary: str(f.summary),
          angle: str(f.angle),
          share: f.private ? false : f.share ? true : undefined,
          ticket: str(f.ticket),
          links: Array.isArray(f.link) ? f.link.map(String) : f.link ? [String(f.link)] : [],
        })
        const made = records.find(r0, dir)
        console.log(
          `created ${paths.relPosix(dir, r0)} (${made.shared ? "shared" : "private: only on this machine until `wh record share`"})\nsession ${paths.relPosix(session, r0)}`,
        )
      } else if (action === "session") {
        need(rest, 1, 'record session <slug> --angle "..."')
        if (!f.angle) throw new UsageError('record session needs --angle "<what this session looks at>"')
        const s = await records.addSession(r0, records.find(r0, rest[0] as string), String(f.angle))
        console.log(`session ${paths.relPosix(s, r0)}`)
      } else if (action === "list") {
        const recs = records
          .allRecords(r0)
          .filter((r) => f.all || r.status === "open" || r.status === "paused")
          .toSorted((a, b) => (a.lastActivity() < b.lastActivity() ? 1 : -1))
        const data = recs.map((r) => ({
          dir: r.rel(r0),
          kind: r.kind,
          status: r.status,
          title: r.title,
          summary: String(r.meta.summary ?? ""),
          ticket: r.ticket,
          links: r.links,
          last: r.lastActivity(),
          next: r.nextStep(),
          shared: r.shared,
          authors: r.authors(),
        }))
        if (f.json) json(data)
        else
          console.log(
            data.length
              ? table(
                  data.map((d) => [
                    d.status,
                    d.shared ? "" : "private",
                    d.last,
                    d.dir,
                    `${d.ticket ? `${d.ticket} ` : ""}${d.title}${d.authors.length ? ` · ${d.authors.join(", ")}` : ""}`,
                  ]),
                )
              : "no records",
          )
      } else if (action === "status") {
        need(rest, 2, 'record status <slug>... open|paused|done|archived [--summary "..."] [--note "why"]')
        // The last word is the status; every one before it a record.
        const status = rest.at(-1) as string
        for (const slug of rest.slice(0, -1)) {
          const r = records.find(r0, slug as string)
          records.setStatus(r, status, str(f.summary), { note: str(f.note) })
          console.log(`${r.rel(r0)}: status ${status}`)
        }
      } else if (action === "evidence") {
        need(rest, 1, "record evidence <slug> [--session]")
        const r = records.find(r0, rest[0] as string)
        const links = records.evidenceLinks(r, Boolean(f.session))
        console.log(links.length ? links.join("\n") : `${r.rel(r0)} has no evidence yet`)
      } else if (action === "lint") {
        const recs = rest[0] ? [records.find(r0, rest[0])] : records.allRecords(r0)
        if (f.fix)
          for (const r of recs) {
            const fixed = records.fixEvidenceLinks(r)
            if (fixed) console.log(`${r.rel(r0)}: linked ${fixed} evidence file(s) named as code`)
          }
        let n = 0
        for (const r of recs)
          for (const p of records.lint(r)) {
            console.log(`${r.rel(r0)}/${p.file}: ${p.message}`)
            n++
          }
        return n ? 3 : 0
      } else if (action === "health") {
        const cfg = new Ops(r0)
        const health = await lifecycle.refresh(r0, cfg, { online: Boolean(f.online) })
        const rows = Object.entries(health).filter(([, h]) => h.finished)
        if (f.json) json(health)
        else
          console.log(
            rows.length
              ? table(rows.map(([k, h]) => [k, h.why]))
              : `nothing looks finished${f.online ? "" : " (offline: pull requests and tickets as last checked; --online asks again)"}`,
          )
      } else if (action === "snooze") {
        need(rest, 2, "record snooze <slug>... <days>")
        // The last word is the number of days; every one before it a record.
        const days = Number(rest.at(-1))
        if (!Number.isFinite(days) || days <= 0) throw new UsageError("snooze takes a number of days")
        for (const slug of rest.slice(0, -1)) {
          const r = records.find(r0, slug as string)
          const until = lifecycle.snooze(r0, r, days)
          console.log(
            `${r.rel(r0)}: kept until ${until} (not offered as finished or quiet, never closed or archived automatically)`,
          )
        }
      } else if (action === "tidy") {
        const cfg = new Ops(r0)
        const items = records.tidy(r0, cfg.num("records.dormant_after_days", 14), new Date(), {
          me: cfg.mode === "team" ? await records.me(r0, cfg) : undefined,
          finished: Object.fromEntries(lifecycle.looksFinished(r0).map((x) => [x.record.key, x.why])),
          snoozed: (r) => lifecycle.snoozed(r0, r),
        })
        if (f.json)
          json(
            items.map((i) => ({
              dir: i.record.rel(r0),
              status: i.record.status,
              idle: i.idle,
              suggestion: i.suggestion,
              why: i.why,
            })),
          )
        else if (!items.length) console.log("nothing to tidy: every open record had a session recently")
        else {
          console.log(table(items.map((i) => [i.suggestion, `${i.idle}d`, i.record.rel(r0), i.why])))
          console.log(
            "\nThe user decides each: close (consolidate, then done), park (paused), archive (archived), keep.",
          )
        }
      } else if (action === "share") {
        need(rest, 1, "record share <slug>")
        const r = records.find(r0, rest[0] as string)
        const changed = sharing.share(r)
        console.log(
          changed
            ? `${r.rel(r0)} is shared: it publishes with the next \`wh record push\` (after each turn, when autopush is on)`
            : `${r.rel(r0)} was already shared`,
        )
      } else if (action === "save") {
        const notes = await sharing.autosave(r0)
        console.log(notes.length ? notes.join("\n") : "records saved (nothing held back)")
        return notes.some((n) => n.includes("held back")) ? 3 : 0
      } else if (action === "push") {
        try {
          const result = await sharing.push(r0, { only: rest, auto: Boolean(f.auto) })
          if (f.auto) {
            const failed = result.notes.find((n) => /failed/.test(n))
            if (result.conflict || failed)
              sharing.logLine(
                r0,
                `record push --auto: ${[...(result.conflict ?? []), ...result.notes].join("; ")}`,
              )
            autoPushOutcome(r0, result.conflict ?? null, failed ?? null)
            return 0
          }
          if (result.conflict) {
            console.log(
              `conflict with what others published, in ${result.conflict.join(", ")}.\nResolve it: git -C records rebase origin/${sharing.branchName(tryOps(r0))}, fix the files (keep both sides' meaning), git -C records rebase --continue, then wh record push`,
            )
            return 3
          }
          console.log(
            result.published.length ? `published ${result.published.join(", ")}` : "nothing new to publish",
          )
          if (result.private.length)
            console.log(`private (stay on this machine): ${result.private.join(", ")}`)
          for (const n of result.notes) console.log(n)
        } catch (error) {
          if (f.auto) {
            sharing.logLine(r0, `record push --auto: ${(error as Error).message}`)
            autoPushOutcome(r0, null, (error as Error).message)
            return 0
          }
          throw error
        }
      } else if (action === "pull") {
        const result = await sharing.pull(r0)
        if (!f.quiet)
          console.log(
            result.notes.length
              ? result.notes.join("\n")
              : result.changed
                ? "pulled new records"
                : "records are up to date",
          )
        else if (result.notes.length) sharing.logLine(r0, `record pull: ${result.notes.join("; ")}`)
        return result.conflict ? 3 : 0
      } else if (action === "pending") {
        if ((await sharing.mountState(r0)) !== "mounted")
          throw new UsageError("records/ is not mounted: wh doctor --fix")
        const p = await sharing.pending(r0)
        if (f.json) json(p)
        else {
          console.log(p.shared.length ? `would publish: ${p.shared.join(", ")}` : "nothing to publish")
          if (p.private.length) console.log(`private (stay here): ${p.private.join(", ")}`)
          for (const u of p.unshared) console.log(`${u}: says share: false but is already published`)
          if (!p.base) console.log("(origin has no records branch yet: the first push creates it)")
        }
      } else if (action === "migrate") {
        for (const line of await sharing.migrate(r0)) console.log(line)
      } else if (action === "mount") {
        console.log(await sharing.mount(r0))
      } else
        throw new UsageError(
          "usage: wh record new|session|list|status|lint|tidy|share|save|push|pull|pending|migrate|mount",
        )
      return 0
    },
  },
  repos: {
    usage:
      "repos list|render [--json] | sync [name] [--background] | local-files <name> [--from <folder>] | adopt <name> --from <bare repo> | path <name> | log <name> [<ref>|<a>..<b>] [-n N] [--path P] [--first-parent] [--json] | diff <name> <a>..<b> [--path P] [--stat] | show <name> [<ref>:]<path> | owners <name> <path> [--ref R] | search <name> <pattern> [--ref R] [--fixed]",
    summary:
      "the repos in repos.yaml; render writes their table into AGENTS.md; history of url: repos from their mirror",
    options: {
      json: { type: "boolean" },
      n: { type: "string", short: "n" },
      path: { type: "string" },
      stat: { type: "boolean" },
      ref: { type: "string" },
      background: { type: "boolean" },
      from: { type: "string" },
      "first-parent": { type: "boolean" },
      fixed: { type: "boolean" },
      since: { type: "string" },
      commits: { type: "string" },
      "all-history": { type: "boolean" },
    },
    async run(args, f) {
      const cfg = new Ops(root())
      const [action, name, arg] = args
      if (action && !["list", "render"].includes(action)) {
        if (action === "sync") {
          const picked = name
            ? cfg.repos.filter((r) => r.name === name)
            : cfg.repos.filter((r) => r.kind === "url")
          if (name && !picked.length) throw new UsageError(`no repo named ${name}`)
          if (f.background) {
            if (!name) throw new UsageError("repos sync --background needs a repo name")
            const log = join(paths.cacheDir(cfg.root), "wt", `sync-${name}.log`)
            mkdirSync(dirname(log), { recursive: true })
            const bun = hook.bunPath() ?? "bun"
            const out = openSync(log, "w")
            Bun.spawn([bun, join(cfg.root, "src", "cli.ts"), "repos", "sync", name], {
              cwd: cfg.root,
              stdin: "ignore",
              stdout: out,
              stderr: out,
              windowsHide: true,
              env: { ...process.env, WHEELHOUSE_ROOT: cfg.root },
            }).unref()
            closeSync(out)
            console.log(
              `syncing ${name} in the background; progress in ${paths.short(log)} (wh repos list shows when it is mirrored)`,
            )
            return 0
          }
          for (const repo of picked) {
            if (repo.kind !== "url") throw new UsageError(`${repo.name} is a path: repo; nothing to sync`)
            // Naming a repo is the request a `clone: on-request` repo waits for; `wh repos sync` alone skips them.
            if (!name && repo.clone === "on-request" && !worktrees.mirrored(repo)) {
              console.log(`${repo.name}: not cloned (clone: on-request): wh repos sync ${repo.name}`)
              continue
            }
            const requested = Boolean(name)
            // In a sandbox a named repo becomes its standing fast clone, sparse and with a history window if asked.
            if (sandbox.on()) {
              if (!name) {
                console.log(
                  "a sandbox keeps no mirrors: name a repo (wh repos sync <name>) for its standing clone",
                )
                return 0
              }
              console.log(await worktrees.standing(cfg.root, cfg, repo, fastOpts(f)))
              continue
            }
            console.log(
              repo.standing
                ? await worktrees.standing(cfg.root, cfg, repo, { requested })
                : `${repo.name}: ${paths.short(await worktrees.ensureMirror(repo, { requested }))} fetched`,
            )
          }
          return 0
        }
        if (action === "local-files") {
          need(args, 2, "repos local-files <name> [--from <folder>]")
          const repo = cfg.repos.find((r) => r.name === name)
          if (!repo || repo.kind !== "url") throw new UsageError(`${name} is not a url: repo`)
          if (!repo.localFiles.length) {
            console.log(`${name} has no local_files in repos.yaml`)
            return 0
          }
          const rows = worktrees.localFiles(repo, str(f.from) ? resolve(String(f.from)) : undefined)
          console.log(
            table(rows.map((x) => [x.present ? "ok" : "missing", x.imported ? "imported" : "", x.path])),
          )
          console.log(
            `\nstored in ${paths.short(worktrees.localFilesDir(repo))}; linked into each new worktree`,
          )
          return rows.every((x) => x.present) ? 0 : 3
        }
        if (action === "adopt") {
          need(args, 2, "repos adopt <name> --from <bare repo>")
          if (!f.from) throw new UsageError("repos adopt needs --from <the existing bare mirror>")
          for (const line of await worktrees.adopt(cfg.root, cfg, name as string, String(f.from)))
            console.log(line)
          return 0
        }
        need(args, 2, `repos ${action} <name> ...`)
        const repoName = name as string
        if (action === "path") {
          const repo = cfg.repos.find((r) => r.name === repoName)
          if (!repo || repo.kind !== "url") throw new UsageError(`${repoName} is not a url: repo`)
          console.log(worktrees.mirrorDir(repo))
          return worktrees.mirrored(repo) ? 0 : 3
        }
        if (action === "log" && f.json)
          json(
            await worktrees.logEntries(cfg, repoName, arg, Number(str(f.n) ?? 30), {
              path: str(f.path),
              firstParent: Boolean(f["first-parent"]),
            }),
          )
        else if (action === "log")
          process.stdout.write(
            await worktrees.log(
              cfg,
              repoName,
              arg,
              Number(str(f.n) ?? 30),
              str(f.path),
              Boolean(f["first-parent"]),
            ),
          )
        else if (action === "diff") {
          need(args, 3, "repos diff <name> <a>..<b> [--path P] [--stat]")
          process.stdout.write(
            await worktrees.diff(cfg, repoName, arg as string, str(f.path), Boolean(f.stat)),
          )
        } else if (action === "show") {
          need(args, 3, "repos show <name> [<ref>:]<path>")
          process.stdout.write(await worktrees.show(cfg, repoName, arg as string))
        } else if (action === "owners") {
          need(args, 3, "repos owners <name> <path> [--ref R]")
          const o = await worktrees.owners(cfg, repoName, arg as string, str(f.ref))
          if (f.json) json(o)
          else
            console.log(
              o.file
                ? o.owners.length
                  ? o.owners.join(" ")
                  : `no owner for ${arg} in ${o.file}`
                : "no CODEOWNERS file",
            )
        } else if (action === "search") {
          need(args, 3, "repos search <name> <pattern> [--ref R]")
          const out = await worktrees.search(cfg, repoName, arg as string, str(f.ref), 200, Boolean(f.fixed))
          console.log(out || "no matches")
          return out ? 0 : 3
        } else
          throw new UsageError(
            "usage: wh repos list|render|sync|local-files|adopt|path|log|diff|show|owners|search",
          )
        return 0
      }
      if (action === "list") {
        const data = cfg.repos.map((r) => ({
          name: r.name,
          kind: r.kind,
          path: r.path,
          url: r.url,
          about: r.about,
          protect: r.protect,
          mirrored: r.kind === "url" ? worktrees.mirrored(r) : null,
          clone: r.kind === "url" ? r.clone : null,
          sizeHint: r.sizeHint,
        }))
        if (f.json) json(data)
        else
          console.log(
            data.length
              ? table(
                  data.map((d) => [
                    d.name,
                    paths.short(d.path ?? d.url ?? ""),
                    d.kind === "path"
                      ? ""
                      : d.mirrored
                        ? "mirrored"
                        : d.clone === "on-request"
                          ? `on request${d.sizeHint ? ` (${d.sizeHint})` : ""}`
                          : "not yet",
                    d.about,
                  ]),
                )
              : "no repos",
          )
      } else if (action === "render") {
        const body = cfg.repos.length
          ? [
              "| Repo | Where | About |",
              "| --- | --- | --- |",
              ...cfg.repos.map(
                (r) => `| ${r.name} | \`${r.path ? paths.short(r.path) : r.url}\` | ${r.about} |`,
              ),
            ].join("\n")
          : "No repos yet. The init skill adds them to repos.yaml."
        const changed = ops.setBlock(join(cfg.root, "AGENTS.md"), "repos", body)
        console.log(`AGENTS.md repos block ${changed ? "updated" : "already up to date"}`)
      } else throw new UsageError("usage: wh repos list|render|sync|log|diff|show|owners|search")
      return 0
    },
  },
  wt: {
    usage:
      "wt new <repo>/<slug> [--ref R | --pr N | --branch B [--from R]] [--record <slug>] [--no-install] | list [--json] | status <repo>/<slug> | run <repo>/<slug> install|codegen [--wait S] | push <repo>/<slug> | patch <repo>/<slug> <record> | gc [--dry-run] | rm <repo>/<slug>... [--force] [--yes] | trash | restore <entry> | attach <repo>/<slug> <record> | sync. In a sandbox: new also takes [--path DIR]... [--since S | --commits N] [--all-history]; switch <repo>/<slug> --ref R; deepen <repo>/<slug> --since S | --commits N | --all-history",
    summary:
      "worktrees of url: repos under wt/<repo>/<slug>: make, list, push, remove (to a 30-day trash), restore",
    options: {
      ref: { type: "string" },
      pr: { type: "string" },
      branch: { type: "string" },
      from: { type: "string" },
      record: { type: "string" },
      "no-install": { type: "boolean" },
      json: { type: "boolean" },
      force: { type: "boolean" },
      yes: { type: "boolean" },
      wait: { type: "string" },
      "dry-run": { type: "boolean" },
      path: { type: "string", multiple: true },
      since: { type: "string" },
      commits: { type: "string" },
      "all-history": { type: "boolean" },
    },
    async run(args, f) {
      const cfg = new Ops(root())
      const [action, id, extra] = args
      if (action === "switch") {
        need(args, 2, "wt switch <repo>/<slug> --ref R")
        if (!sandbox.on())
          throw new UsageError(
            "wt switch is for a sandbox's fast clones; here, make another worktree: wh wt new <repo>/<slug> --ref R",
          )
        const ref = str(f.ref) ?? (str(f.pr) ? `pr/${str(f.pr)}` : undefined)
        if (!ref) throw new UsageError("wt switch needs --ref R (a branch, a full SHA or pr/<N>)")
        console.log(await clones.switchTo(cfg.root, cfg, id as string, ref))
        return 0
      }
      if (action === "deepen") {
        need(args, 2, "wt deepen <repo>/<slug> --since S | --commits N | --all-history")
        if (!sandbox.on())
          throw new UsageError(
            "wt deepen is for a sandbox's fast clones; here the mirror has the whole history",
          )
        console.log(await clones.deepen(cfg.root, cfg, id as string, fastOpts(f).history ?? {}))
        return 0
      }
      if (action === "new") {
        need(args, 2, "wt new <repo>/<slug> [--ref R | --pr N | --branch B [--from R]] [--record <slug>]")
        const pr = str(f.pr)
        if (pr !== undefined && !/^\d+$/.test(pr)) throw new UsageError("--pr takes a number")
        const notes: string[] = []
        const w = await worktrees.create(cfg.root, cfg, id as string, {
          notes,
          ref: str(f.ref),
          pr: pr === undefined ? undefined : Number(pr),
          branch: str(f.branch),
          from: str(f.from),
          record: str(f.record),
          install: !f["no-install"],
          ...fastOpts(f),
        })
        console.log(
          `${w.id}: ${paths.short(w.path)} ${w.branch ? `on ${w.branch}` : `detached at ${(w.head ?? "").slice(0, 8)}`}${w.install ? `; install running (wh wt status ${w.id})` : ""}`,
        )
        for (const n of notes) console.log(`  ${n}`)
        // The repo decides how its work is done: name what to read first.
        const guide = ["AGENTS.md", "CLAUDE.md"].find((g) => existsSync(join(w.path, g)))
        if (guide) console.log(`  read first: ${paths.short(join(w.path, guide))}`)
        const skillsHere = [".agents/skills", ".claude/skills"]
          .map((d) => join(w.path, d))
          .filter((d) => existsSync(d))
          .flatMap((d) => readdirSync(d).filter((n) => existsSync(join(d, n, "SKILL.md"))))
        if (skillsHere.length) console.log(`  its skills: ${[...new Set(skillsHere)].toSorted().join(", ")}`)
      } else if (action === "list" || !action) {
        const list = await worktrees.list(cfg.root, cfg)
        if (f.json) json(list)
        else
          console.log(
            list.length
              ? table([
                  ["WORKTREE", "AT", "CHG", "UNPUSHED", "INSTALL", "CODEGEN", "RECORDS"],
                  ...list.map((w) => [
                    `${w.id}${w.standing ? " (standing)" : ""}`,
                    w.branch ?? `@${(w.head ?? "").slice(0, 8)}`,
                    String(w.changes),
                    w.unpushed ? String(w.unpushed) : "",
                    stepText(w.install),
                    stepText(w.codegen),
                    w.records.join(", "),
                  ]),
                ])
              : "no worktrees: wh wt new <repo>/<slug>",
          )
      } else if (action === "status") {
        need(args, 2, "wt status <repo>/<slug>")
        const w = (await worktrees.list(cfg.root, cfg)).find((x) => x.id === id)
        if (!w) throw new UsageError(`no worktree ${id}`)
        if (f.json) json(w)
        else {
          console.log(`${w.id}  ${paths.short(w.path)}`)
          console.log(
            `  at        ${w.branch ?? `detached @${(w.head ?? "").slice(0, 8)}`}${w.createdBranch ? " (made here: wh wt push may push it)" : ""}`,
          )
          console.log(`  changes   ${w.changes}, unpushed commits ${w.unpushed}`)
          if (w.records.length) console.log(`  records   ${w.records.join(", ")}`)
          for (const [label, s] of [
            ["install", w.install],
            ["codegen", w.codegen],
          ] as const)
            if (s) console.log(`  ${label.padEnd(9)} ${stepText(s)} · log ${paths.short(s.log)}`)
        }
      } else if (action === "run") {
        need(args, 3, "wt run <repo>/<slug> install|codegen [--wait S]")
        if (extra !== "install" && extra !== "codegen")
          throw new UsageError("wt run <repo>/<slug> install|codegen")
        const wait = Number(str(f.wait) ?? 0)
        if (!Number.isFinite(wait) || wait < 0) throw new UsageError("--wait takes seconds")
        const s = await worktrees.runStep(cfg.root, cfg, id as string, extra, wait * 1000)
        if (s.done && s.code === 0) console.log(`${id}: ${extra} ok`)
        else if (s.done || s.died) {
          console.log(`${id}: ${extra} ${stepText(s)}; log ${paths.short(s.log)}`)
          const tail = existsSync(s.log) ? readFileSync(s.log, "utf-8").trimEnd().split("\n").slice(-15) : []
          for (const l of tail) console.log(`  ${l}`)
          return 1
        } else {
          console.log(
            `${id}: ${extra} still running in the background; wh wt status ${id} (log ${paths.short(s.log)})`,
          )
          return wait ? 3 : 0
        }
      } else if (action === "push") {
        need(args, 2, "wt push <repo>/<slug>")
        console.log(await worktrees.push(cfg.root, cfg, id as string))
      } else if (action === "rm") {
        const ids = args.slice(1)
        need(args, 2, "wt rm <repo>/<slug>... [--force] [--yes]")
        if (process.stdin.isTTY && process.stdout.isTTY && !f.yes) {
          const one = ids.length === 1 ? (ids[0] as string) : `${ids.length} worktrees (${ids.join(", ")})`
          process.stdout.write(
            `Remove ${one}? Their changes go to the trash for 30 days (wh wt restore). [y/N] `,
          )
          const answer = (await readLine()).trim().toLowerCase()
          process.stdin.pause()
          if (answer !== "y" && answer !== "yes") return 1
        }
        for (const target of ids) {
          const saved = await worktrees.remove(cfg.root, cfg, target as string, { force: Boolean(f.force) })
          console.log(
            `removed ${target}; saved to ${paths.short(saved)} (wh wt restore ${saved.split(/[\\/]/).pop()})`,
          )
        }
      } else if (action === "trash") {
        const t = worktrees.trash(cfg.root)
        if (f.json) json(t)
        else
          console.log(
            t.length
              ? table(
                  t.map((x) => [
                    x.name,
                    x.id,
                    x.branch ?? (x.head ?? "").slice(0, 8),
                    x.files.join(", ") || "(clean)",
                  ]),
                )
              : "the trash is empty",
          )
      } else if (action === "restore") {
        need(args, 2, "wt restore <trash entry>")
        console.log(`restored to ${paths.short(await worktrees.restore(cfg.root, cfg, id as string))}`)
      } else if (action === "gc") {
        const list = f["dry-run"]
          ? await worktrees.finished(cfg.root, cfg)
          : await worktrees.cleanup(cfg.root, cfg)
        if (!list.length) console.log("no finished worktrees")
        for (const x of list)
          console.log(`${x.id}: ${f["dry-run"] ? "would go to" : "moved to"} the trash (${x.why})`)
        if (list.length && !f["dry-run"])
          console.log("wh wt trash lists them; wh wt restore <entry> brings one back")
      } else if (action === "patch") {
        need(args, 3, "wt patch <repo>/<slug> <record>")
        const out = await worktrees.patch(cfg.root, cfg, id as string, extra as string)
        console.log(`wrote ${paths.short(out)}`)
      } else if (action === "attach") {
        need(args, 3, "wt attach <repo>/<slug> <record>")
        const r = worktrees.attach(cfg.root, id as string, extra as string)
        console.log(`${r.rel(cfg.root)} uses ${id}`)
      } else if (action === "sync") {
        for (const line of await worktrees.sync(cfg.root, cfg)) console.log(line)
      } else
        throw new UsageError(
          "usage: wh wt new|list|status|run|push|patch|rm|gc|trash|restore|attach|sync|switch|deepen",
        )
      return 0
    },
  },
  ops: {
    usage:
      "ops new <folder> [--mode solo|team] [--name N] [--no-skills] | drift [--json] | upgrade [--ref R] [--source S] [--dry-run] [--allow-dirty] [--json] | pull [--json]",
    summary: "the kernel: create an ops repo, see local edits, upgrade, pull the followed branch",
    options: {
      mode: { type: "string" },
      name: { type: "string" },
      json: { type: "boolean" },
      ref: { type: "string" },
      source: { type: "string" },
      "dry-run": { type: "boolean" },
      "allow-dirty": { type: "boolean" },
      "no-skills": { type: "boolean" },
      quiet: { type: "boolean" },
    },
    async run(args, f) {
      const [action, ...rest] = args
      if (action === "pull") {
        if (rest.length) throw new UsageError("usage: wh ops pull [--json]")
        const r0 = root()
        const r = await follow.pull(r0, tryOps(r0))
        // --quiet is the session-start hook's background run: the outcome becomes a note for the next prompt.
        if (f.quiet) {
          const note = follow.noteFor(r0, r)
          if (note) hook.addNote(r0, note)
        } else if (f.json) json(r)
        else console.log(r.message)
        return r.outcome === "up-to-date" || r.outcome === "pulled" ? 0 : 1
      }
      if (action === "new") {
        need(rest, 1, "ops new <folder> [--mode solo|team] [--name N] [--no-skills]")
        const dest = paths.expand(rest[0] as string, process.cwd())
        const mode = (str(f.mode) ?? "solo") as "solo" | "team"
        const written = await ops.create(root(), dest, { mode, name: str(f.name) })
        console.log(`created ${dest} with ${written.length} files`)
        if (!f["no-skills"]) {
          for (const r of await skills.sync(dest))
            console.log(`  skill ${r.name}: ${r.action}${r.detail ? ` (${r.detail})` : ""}`)
        }
        console.log('next: open your agent in that folder and say "continue init"')
      } else if (action === "drift") {
        const states = ops.drift(root())
        const changed = states.filter((s) => s.state === "modified" || s.state === "missing")
        if (f.json) json(states)
        else
          console.log(
            changed.length
              ? table(changed.map((s) => [s.state, s.kind, s.path]))
              : "kernel files match ops.lock",
          )
        return changed.length ? 3 : 0
      } else if (action === "upgrade") {
        const r = await upgrade(root(), {
          ref: str(f.ref),
          source: str(f.source),
          dryRun: Boolean(f["dry-run"]),
          allowDirty: Boolean(f["allow-dirty"]),
        })
        const conflicts = r.changes.filter((c) => c.action === "conflict")
        if (f.json) json(r)
        else if (r.note) console.log(r.note)
        else {
          const kept = r.changes.filter((c) => c.action === "keep").length
          console.log(
            `${f["dry-run"] ? "dry run: " : ""}kernel ${r.version} (${r.ref}) at ${r.commit.slice(0, 10)}: ${r.changes.length - kept} file(s) ${f["dry-run"] ? "would change" : "changed"}${kept ? `, ${kept} edited here kept as they are` : ""}`,
          )
          for (const c of r.changes)
            console.log(`  ${c.action.padEnd(12)} ${c.path}${c.detail ? `  (${c.detail})` : ""}`)
          if (r.whatsNew) console.log(`\nWhat's new (CHANGELOG.md):\n\n${r.whatsNew}\n`)
          const names = Object.keys(r.newSkills)
          if (names.length)
            console.log(
              `New default skills your skills.yaml lacks (${names.join(", ")}); the upgrade never edits skills.yaml.\nTo install them, add these entries under \`skills:\` and run \`wh skills sync\`:\n\n${upgradeSkillsSnippet(r.newSkills)}\n`,
            )
          if (!f["dry-run"] && conflicts.length)
            console.log(
              "resolve the conflicts above (markers in the files, or the .upstream copies), then review `git diff` and commit",
            )
          else if (!f["dry-run"] && r.changes.length > kept)
            console.log("review `git diff`, run `wh doctor`, then commit")
        }
        return conflicts.length ? 3 : 0
      } else throw new UsageError("usage: wh ops new|drift|upgrade|pull")
      return 0
    },
  },
  skills: {
    usage:
      'skills list [--json] | sync [names...] [--force] | update [names...] [--force] | outdated | index [repos...] [--fetch] [--quiet] | find "<text>" [--limit N] [--json]',
    summary:
      "every skill wherever it lives; install and update the ones in skills.yaml; the index of your repos' skills, and the ones a task likely needs",
    options: {
      json: { type: "boolean" },
      force: { type: "boolean" },
      fetch: { type: "boolean" },
      quiet: { type: "boolean" },
      limit: { type: "string" },
    },
    async run(args, f) {
      const [action, ...rest] = args
      const r0 = root()
      if (action === "index") {
        const cfg = new Ops(r0)
        if (sandbox.on())
          throw new UsageError(
            "no skill indexing in a sandbox (no mirrors): its host may provide .cache/skills.index.json",
          )
        const unknown = rest.filter((n) => !cfg.repos.some((r) => r.name === n))
        if (unknown.length) throw new UsageError(`no repo named ${unknown.join(", ")}`)
        const r = await skillindex.refresh(r0, cfg, { fetch: f.fetch === true, only: rest })
        if (!f.quiet) {
          console.log(
            `indexed ${r.skills} skills in ${r.repos} repos${r.added.length ? `; new: ${r.added.join(", ")}` : ""}${r.removed.length ? `; dropped: ${r.removed.join(", ")}` : ""}`,
          )
          for (const x of r.failed) console.log(`  ${x.repo}: ${x.error}`)
          if (!f.fetch && skillindex.staleness(r0, cfg).missing.length)
            console.log(
              "some on-request repos have no mirror yet: --fetch reads their skill folders (a small fetch each)",
            )
        }
        return r.failed.length ? 1 : 0
      }
      if (action === "find") {
        const text = rest.join(" ").trim()
        if (!text) throw new UsageError('usage: wh skills find "<text>" [--limit N] [--json]')
        const cfg = new Ops(r0)
        const index = skillindex.load(r0)
        const found = skillindex.suggest(index, text, {
          limit: Number(f.limit) || 5,
          minScore: 3,
        })
        if (f.json)
          json(
            found.map((x) => ({
              ...x.skill,
              score: Math.round(x.score * 10) / 10,
              matched: x.matched,
              read: skillindex.whereToRead(r0, cfg, x.skill, index),
            })),
          )
        else if (!found.length)
          console.log(
            skillindex.load(r0)
              ? "no skill in your repos matches that"
              : "no skill index yet: wh skills index --fetch",
          )
        else
          for (const x of found)
            console.log(
              `${x.skill.repo}/${x.skill.name}  ${x.score.toFixed(1)}  [${x.matched.join(", ")}]\n  ${skillindex.whereToRead(r0, cfg, x.skill, index)}`,
            )
        return 0
      }
      if (action === "list" || !action) {
        const list = skills.discover(r0)
        if (f.json) json(list)
        else
          console.log(
            table([
              ["NAME", "SOURCE", "SCOPE", "PROBLEMS"],
              ...list.map((s) => [s.name, s.source, s.scope, s.problems.join("; ")]),
            ]),
          )
        const reg = skills.registryStatus(r0).filter((s) => s.state !== "ok")
        if (!f.json && reg.length)
          console.log(`\nskills.yaml:\n${table(reg.map((s) => [s.name, s.state, s.detail]))}`)
      } else if (action === "sync" || action === "update") {
        const results = await skills.sync(r0, {
          names: rest,
          update: action === "update",
          force: Boolean(f.force),
        })
        for (const r of results)
          console.log(`${r.action.padEnd(9)} ${r.name}${r.detail ? `  ${r.detail}` : ""}`)
        return results.some((r) => r.action === "failed") ? 1 : 0
      } else if (action === "outdated") {
        const out = await skills.outdated(r0)
        console.log(
          out.length ? table(out.map((o) => [o.name, o.detail])) : "every skill in skills.yaml is up to date",
        )
      } else throw new UsageError("usage: wh skills list|sync|update|outdated|index|find")
      return 0
    },
  },
  policy: {
    usage:
      'policy list | check [--tool bash] [--command "..."] [--path P] [--code "..."] [--cwd D] [--json] | test [--json]',
    summary: "the guard rails, what they decide for one call, and your cases in policy/tests.yaml",
    options: {
      tool: { type: "string" },
      command: { type: "string" },
      path: { type: "string" },
      code: { type: "string" },
      cwd: { type: "string" },
      json: { type: "boolean" },
    },
    run(args, f) {
      const ctx = new policy.Context(root())
      if (args[0] === "list") {
        console.log(
          table(ctx.rules.map((r) => [r.decision, r.locked ? "locked" : "", r.id, r.source, r.reason])),
        )
        return 0
      }
      if (args[0] === "test") {
        const results = policy.runCases(root(), ctx)
        const failed = results.filter((r) => !r.ok)
        if (f.json) json(results)
        else {
          for (const r of failed) {
            const c = r.case
            const call = c.command ?? c.code ?? `${c.tool} ${c.path ?? ""}`.trim()
            console.log(
              `FAIL ${call}\n     expected ${c.expect}${c.rule ? ` [${c.rule}]` : ""}, got ${r.got.decision}${r.got.rule ? ` [${r.got.rule}]` : ""}`,
            )
          }
          console.log(
            `${results.length - failed.length} of ${results.length} case(s) pass (policy/tests.yaml)`,
          )
        }
        return failed.length ? 3 : 0
      }
      if (args[0] !== "check") throw new UsageError("usage: wh policy list|check|test")
      const input: Record<string, string> = {}
      if (f.command) input.command = String(f.command)
      if (f.path) input.filePath = String(f.path)
      if (f.code) input.code = String(f.code)
      const tool = str(f.tool) ?? (f.code ? "execute" : f.path ? "read" : "bash")
      const d = policy.evaluate(ctx, tool, input, str(f.cwd) ?? process.cwd())
      if (f.json) json(policy.asHookResult(d))
      else console.log(d.decision + (d.rule ? `: ${d.reason} [${d.rule}]` : ""))
      return d.decision === "allow" ? 0 : 3
    },
  },
  scan: {
    usage: "scan <paths...>",
    summary: "look for credentials and never-mention terms",
    run(args) {
      need(args, 1, "scan <paths...>")
      const cfg = new Ops(root())
      const files: string[] = []
      for (const a of args) {
        const p = resolve(a)
        if (!existsSync(p)) continue
        if (statSync(p).isDirectory())
          for (const f of new Bun.Glob("**/*").scanSync({ cwd: p, dot: true, onlyFiles: true })) {
            if (!/(^|\/)(\.git|node_modules)\//.test(f)) files.push(join(p, f))
          }
        else files.push(p)
      }
      const domains = cfg.list("privacy.internal_domains")
      const found = scan.scanFiles(files, process.cwd(), {
        ...scan.optionsFor(cfg),
        internalDomains: domains.length ? domains : null,
      })
      for (const x of found) console.log(`${x.file}:${x.line}: ${x.kind}`)
      return found.length ? 3 : 0
    },
  },
  redact: {
    usage: "redact [--count]",
    summary: "copy stdin to stdout with credentials, never-mention terms and outside addresses replaced",
    options: { count: { type: "boolean" } },
    async run(_args, f) {
      const cfg = tryOps(root())
      const out = scan.redactText(await readStdin(), {
        ...scan.optionsFor(cfg),
        internalDomains: cfg ? cfg.list("privacy.internal_domains") : [],
      })
      process.stdout.write(out.text)
      if (f.count) console.error(`wh redact: ${out.count} replaced`)
      return 0
    },
  },
  signal: {
    usage:
      'signal note "<what>" --category C --target T --basis B [--suggest S] | emit "<what>" --category C --target T [--basis B] [--source probe|check] [--extra k=v,...] | top [--since D] [--category C] [--target T] [--status S] [--all] [--limit N] [--json] | show <fp> | resolve <fp> --by X | --wontfix R | redact <fp> | flush',
    summary: "improvement signals",
    options: {
      category: { type: "string" },
      target: { type: "string" },
      basis: { type: "string" },
      suggest: { type: "string" },
      harness: { type: "string" },
      all: { type: "boolean" },
      status: { type: "string" },
      limit: { type: "string" },
      json: { type: "boolean" },
      by: { type: "string" },
      wontfix: { type: "string" },
      note: { type: "string" },
      source: { type: "string" },
      extra: { type: "string" },
      since: { type: "string" },
    },
    run(args, f) {
      const [action, ...rest] = args
      if (action === "emit") {
        // For scripts and probes: silent, and exit 0 whatever happens, so a probe never breaks its caller.
        try {
          const extra: Record<string, unknown> = {}
          for (const kv of String(f.extra ?? "").split(",")) {
            const [k, ...v] = kv.split("=")
            const val = v.join("=").trim()
            if (k?.trim() && val) extra[k.trim()] = /^-?\d+(?:\.\d+)?$/.test(val) ? Number(val) : val
          }
          const r1 = root()
          signals.emitQuiet(r1, {
            source: (str(f.source) ?? "probe") as signals.Source,
            category: String(f.category ?? ""),
            target: String(f.target ?? ""),
            basis: str(f.basis) ?? "counted-event",
            evidence: rest.join(" "),
            suggest: str(f.suggest),
            session: signals.currentSession(r1),
            harness: signals.currentHarness(),
            extra,
          })
        } catch {
          // not in an ops repo, or anything else: a probe stays silent
        }
        return 0
      }
      const r0 = root()
      if (action === "note") {
        need(rest, 1, 'signal note "<what happened>" --category C --target T --basis B [--suggest "..."]')
        if (!f.category || !f.target || !f.basis)
          throw new UsageError("signal note needs --category, --target and --basis")
        const rec = signals.emit(r0, {
          source: "agent",
          category: String(f.category),
          target: String(f.target),
          basis: String(f.basis),
          evidence: rest.join(" "),
          suggest: str(f.suggest),
          session: signals.currentSession(r0),
          harness: str(f.harness) ?? signals.currentHarness(),
        })
        console.log(
          rec
            ? `noted ${rec.fp} (${rec.category}, ${rec.target}, ${rec.confidence})`
            : "not recorded: signals are disabled, or the text held a credential",
        )
      } else if (action === "top") {
        const sinceRaw = str(f.since)
        let since = sinceRaw
        const days = sinceRaw ? /^(\d+)d$/.exec(sinceRaw) : null
        if (days) since = new Date(Date.now() - Number(days[1]) * 86_400_000).toISOString().slice(0, 10)
        if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since))
          throw new UsageError("--since takes a day (YYYY-MM-DD) or a number of days (30d)")
        let cs = signals.clusters(r0, Boolean(f.all) || f.status === "fixed" || f.status === "consent", {
          since,
          category: str(f.category),
          target: str(f.target),
        })
        if (f.status) cs = cs.filter((c) => c.status === f.status)
        const limit = Number(f.limit ?? 30)
        const more = Math.max(0, cs.length - limit)
        cs = cs.slice(0, limit)
        const sum = signals.sessionsSummary(r0, since)
        if (!f.json && sum.sessions)
          console.log(
            `${sum.sessions} session(s) (${Object.entries(sum.harness)
              .map(([h, n]) => `${h} ${n}`)
              .join(
                ", ",
              )}), ${sum.turns} turns, ${sum.calls} calls, ${sum.failures} failed${sum.skills.length ? `; skills: ${sum.skills.map(([k, n]) => `${k} ${n}`).join(", ")}` : ""}\n`,
          )
        if (f.json) json(cs)
        else if (!cs.length)
          console.log(`no signal clusters${f.all ? "" : " (hidden: fixed, consent; --all shows them)"}`)
        else
          console.log(
            table([
              ["STATUS", "FP", "SES", "PTS", "ROUTE", "TARGET · EVIDENCE"],
              ...cs.map((c) => [
                c.status,
                c.fp,
                String(c.sessions),
                String(c.points),
                c.route,
                `${c.target} · ${c.evidence}${c.reservedBy ? ` (taken: ${c.reservedBy})` : ""}`,
              ]),
            ]),
          )
        if (!f.json && more)
          console.log(
            `\n${more} more cluster(s): --limit ${limit + more}, or narrow with --status or --target`,
          )
      } else if (action === "show") {
        need(rest, 1, "signal show <fp>")
        const items = signals.show(r0, rest[0] as string)
        if (f.json) json(items)
        else {
          const first = items[0] as signals.Signal
          console.log(`${first.category} · ${first.target} · route ${signals.route(r0, first.target)}`)
          for (const s of items) {
            console.log(
              `  ${s.ts.slice(0, 16)} ${s.source} ${s.confidence}${s.verdict ? ` [${s.verdict}]` : ""}: ${s.evidence}`,
            )
            if (s.suggest) console.log(`      suggest: ${s.suggest}`)
          }
        }
      } else if (action === "resolve") {
        need(rest, 1, 'signal resolve <fp> --by <commit> | --wontfix "<reason>"')
        signals.resolve(r0, rest[0] as string, { by: str(f.by), wontfix: str(f.wontfix), note: str(f.note) })
        console.log(`${rest[0]} resolved`)
      } else if (action === "redact") {
        need(rest, 1, "signal redact <fp>")
        const n = signals.redact(r0, rest[0] as string)
        console.log(
          n
            ? `${n} line(s) of yours replaced by tombstones; published files go out with the next autosave and push`
            : "none of your lines are in that cluster (other machines' lines are theirs to redact)",
        )
      } else if (action === "flush")
        console.log(`${signals.flush(r0, { force: true })} signal(s) moved to the sink`)
      else throw new UsageError("usage: wh signal note|emit|top|show|resolve|redact|flush")
      return 0
    },
  },
  hook: {
    usage: "hook <event> [--harness opencode|claude-code|codex]",
    summary: "session hook entry point; adapters call this with JSON on stdin",
    options: { harness: { type: "string" } },
    async run(args, f) {
      need(args, 1, `hook ${hook.EVENTS.join("|")}`)
      const event = args[0] as string
      const harness = str(f.harness) ?? "unknown"
      let raw: hook.Payload = {}
      try {
        raw = JSON.parse((await readStdin()) || "{}")
      } catch {
        raw = {}
      }
      if (harness === "codex") {
        console.log(JSON.stringify(await hook.codex(event, raw, root())))
      } else if (harness === "claude-code") {
        const result = await hook.handle(event, hook.fromClaude(raw), root())
        console.log(JSON.stringify(hook.toClaude(event, result)))
      } else {
        const result = await hook.handle(event, { harness, ...raw }, root())
        console.log(JSON.stringify(result))
      }
      return 0
    },
  },
  "git-hook": {
    usage: "git-hook pre-commit|pre-push",
    summary: "the git hooks' scan (.githooks/ runs it; wh doctor --fix enables them)",
    async run(args) {
      need(args, 1, "git-hook pre-commit|pre-push")
      const repo = (await git.toplevel(process.cwd())) ?? process.cwd()
      let message: string | null
      if (args[0] === "pre-commit") message = await githooks.preCommit(root(), repo)
      else if (args[0] === "pre-push") message = await githooks.prePush(root(), repo, await readStdin())
      else throw new UsageError("usage: wh git-hook pre-commit|pre-push")
      if (message) {
        console.error(message)
        return 3
      }
      return 0
    },
  },
  recipe: {
    usage:
      'recipe new <slug> --title "..." [--schedule "weekdays 09:00" | --from housekeeping] [--command "..."] [--harness opencode|claude|codex] [--model M] | run <slug> [--force] | test <slug> [--force] | enable|disable <slug> | due [--json] | list [--json] | health [<slug>] [--json] | install [--print] | log <slug> --tag <ok|nothing|noise|known|real|failed> [--key "..."] [--link URL] "<summary>" | runs <slug> [--grep "..."] [--since 30d] [--json] | context <slug> [--grep "..."]',
    summary: "scheduled recipes: records that run themselves, with a memory and a run log",
    options: {
      tag: { type: "string" },
      key: { type: "string" },
      link: { type: "string" },
      grep: { type: "string" },
      since: { type: "string" },
      title: { type: "string" },
      summary: { type: "string" },
      schedule: { type: "string" },
      harness: { type: "string" },
      model: { type: "string" },
      from: { type: "string" },
      command: { type: "string" },
      force: { type: "boolean" },
      json: { type: "boolean" },
      print: { type: "boolean" },
    },
    async run(args, f) {
      const [action, slug] = args
      const r0 = root()
      const cfg = new Ops(r0)
      if (action === "list") {
        const list = recipes.all(r0)
        if (f.json)
          json(
            list.map((r) => ({
              slug: r.slug,
              schedule: String(r.meta.schedule ?? "manual"),
              status: r.status,
            })),
          )
        else if (!list.length)
          console.log('no recipes (wh recipe new <slug> --title "..." --schedule "weekdays 09:00")')
        else
          console.log(
            table([
              ["RECIPE", "SCHEDULE", "LAST RUN", "RUNS", "STATE"],
              ...recipes
                .health(r0, cfg)
                .map((h) => [
                  h.slug,
                  h.schedule,
                  h.lastRun ? h.lastRun.slice(0, 16).replace("T", " ") : "never",
                  String(h.runs),
                  h.problem ||
                    (h.lastSkip ? skipLine(h.lastSkip) : h.lastExit !== 0 ? `last exit ${h.lastExit}` : "ok"),
                ]),
            ]),
          )
        return 0
      }
      if (action === "health") {
        const h = recipes.health(r0, cfg).filter((x) => !slug || x.slug === slug)
        if (f.json) json(h)
        else
          for (const x of h)
            console.log(
              `${x.slug}: ${x.schedule}${x.gate ? " · gated" : ""}${x.due ? " · due now" : ""} · ${x.runs} run(s)${x.lastRun ? `, last ${x.lastRun.slice(0, 16).replace("T", " ")}` : ""}${x.lastSkip ? ` · ${skipLine(x.lastSkip)}` : ""}${x.problem ? ` · ${x.problem}` : " · ok"}`,
            )
        return 0
      }
      if (action === "log") {
        need(args, 3, 'recipe log <slug> --tag <tag> [--key "..."] [--link URL] "<summary>"')
        if (!str(f.tag)) throw new UsageError(`recipe log needs --tag (${recipes.RUN_TAGS.join(", ")})`)
        // A test run changes nothing the next run sees: it says what it would log.
        if (process.env.WHEELHOUSE_RECIPE_MODE === "test" && process.env.WHEELHOUSE_RECIPE === slug) {
          if (!recipes.RUN_TAGS.includes(str(f.tag) as recipes.RunTag))
            throw new UsageError(`--tag takes one of: ${recipes.RUN_TAGS.join(", ")}`)
          console.log(
            `test run, not logged: ${str(f.tag)} · ${str(f.key) ?? "run"} · ${args.slice(2).join(" ")}`,
          )
          return 0
        }
        const line = recipes.appendRun(recipes.find(r0, slug as string), {
          tag: str(f.tag) as string,
          key: str(f.key),
          link: str(f.link),
          summary: args.slice(2).join(" "),
        })
        console.log(recipes.format(line).trim())
        return 0
      }
      if (action === "runs" || action === "context") {
        need(args, 2, `recipe ${action} <slug> [--grep "..."]`)
        const rec = recipes.find(r0, slug as string)
        if (action === "context") {
          console.log(recipes.context(rec, { grep: str(f.grep) }))
          return 0
        }
        const since = str(f.since)
        const m = since ? /^(\d+)([dh])$/.exec(since) : null
        if (since && !m) throw new UsageError("--since takes 30d or 12h")
        const days = m ? Number(m[1]) / (m[2] === "h" ? 24 : 1) : undefined
        const lines = recipes.filterRuns(recipes.readRuns(rec), { grep: str(f.grep), days })
        if (f.json) json(lines)
        else if (!lines.length) console.log("no runs logged that match")
        else for (const l of lines) console.log(recipes.format(l).trim())
        return 0
      }
      if (action === "new") {
        need(args, 2, 'recipe new <slug> --title "..." [--schedule "weekdays 09:00" | --from housekeeping]')
        const builtin = str(f.from) ? recipes.BUILTINS[str(f.from) as string] : undefined
        if (str(f.from) && !builtin)
          throw new UsageError(`--from takes one of: ${Object.keys(recipes.BUILTINS).join(", ")}`)
        if (builtin && (f.title || f.schedule || f.command))
          throw new UsageError("--from fills the title, schedule and command; change them after, then retest")
        if (!f.title && !builtin) throw new UsageError('recipe new needs --title "..."')
        const title = builtin?.title ?? String(f.title)
        const summary = builtin?.summary ?? str(f.summary) ?? "What this recipe does, in one line."
        if (!f.schedule) f.schedule = builtin?.front.schedule ?? "manual"
        if (!f.schedule) f.schedule = "manual"
        const parsed = recipes.parseSchedule(String(f.schedule))
        if (parsed.kind === "manual" && String(f.schedule).trim().toLowerCase() !== "manual")
          throw new UsageError("schedule: daily HH:MM, weekdays HH:MM, every 30m|2h, or manual")
        if (f.harness && !["opencode", "claude", "codex", "command"].includes(String(f.harness)))
          throw new UsageError("harness: opencode, claude, codex or command")
        if (String(f.harness) === "command" && !f.command)
          throw new UsageError(
            'harness command needs --command "the shell line each run gets the prompt on stdin"',
          )
        const extra: Record<string, string> = {
          schedule: String(f.schedule),
          ...(builtin?.front.harness ? { harness: builtin.front.harness } : {}),
          ...(builtin?.front.command ? { command: builtin.front.command } : {}),
          ...(f.harness ? { harness: String(f.harness) } : {}),
          ...(f.command ? { command: String(f.command) } : {}),
          ...(f.model ? { model: String(f.model) } : {}),
        }
        const { dir, session } = await records.create(r0, "recipe", slug as string, title, {
          summary,
          angle: "design",
        })
        const rec = records.find(r0, slug as string)
        for (const [key, value] of Object.entries(extra)) recipes.writeFrontMatter(rec, key, value)
        if (builtin?.prompt)
          writeFileSync(
            rec.main,
            readFileSync(rec.main, "utf-8").replace(
              /## Prompt\n\n[\s\S]*?(?=\n## Follow-ups)/,
              `## Prompt\n\n${builtin.prompt}\n`,
            ),
          )
        console.log(`${slug}: ${paths.short(dir)} · schedule ${f.schedule}`)
        console.log(
          `  not scheduled until tested: wh recipe test ${slug}${
            builtin
              ? " (a built-in: read recipe.md, change what you like)"
              : " (write the Prompt section first)"
          }`,
        )
        void session
        return 0
      }
      if (action === "enable" || action === "disable") {
        need(args, 2, "recipe enable|disable <slug>")
        recipes.find(r0, slug as string)
        recipes.setEnabled(r0, slug as string, action === "enable")
        console.log(
          `${slug} ${action === "enable" ? "enabled here (when its schedule hits and its test still matches)" : "disabled on this machine (the record is untouched)"}`,
        )
        return 0
      }
      if (action === "run" || action === "test") {
        need(args, 2, "recipe run|test <slug>")
        const r = await recipes.run(r0, slug as string, { test: action === "test", force: f.force === true })
        if (r.skipped) {
          console.log(`${slug}: skipped by its gate · ${r.summary}`)
          if (action === "test")
            console.log(
              `  not pinned: the gate said not now. Test again when it passes, or wh recipe test ${slug} --force to test the run without it`,
            )
          return 0
        }
        console.log(`${slug}: ${r.ok ? "ok" : `exit ${r.exit}`} · ${r.summary}`)
        if (!r.ok) return 1
        return 0
      }
      if (action === "install") {
        const lines = await recipes.installTimer(r0, { print: f.print === true })
        for (const line of lines) console.log(line)
        return lines.some((l) => l.startsWith(recipes.TIMER_FAILED)) ? 1 : 0
      }
      if (action === "due") {
        const due = await recipes.runDue(r0)
        if (f.json) json(due)
        else
          for (const d of due)
            console.log(`${d.slug}: ${d.skipped ? "skipped" : d.ok ? "ran" : "failed"} · ${d.summary}`)
        return due.some((d) => !d.ok) ? 1 : 0
      }
      throw new UsageError(
        "usage: wh recipe new|run|test|enable|disable|due|list|health|install|log|runs|context",
      )
    },
  },
  sync: {
    usage: "sync [--full]",
    summary:
      "background refresh (session start runs it every sync.every, default an hour): mirrors and standing worktrees; newer kernel, newer skills and pull request states once a day (--full: now)",
    options: { full: { type: "boolean" } },
    async run(_a, f) {
      const r0 = root()
      const now = new Date()
      const state: doctor.SyncState = { at: now.toISOString() }
      // The checks that ask other hosts (the template, skill sources, pull requests and tickets) run once a day;
      // in between, what the last one found is kept.
      let last: doctor.SyncState | null = null
      try {
        last = JSON.parse(readFileSync(doctor.syncFile(r0), "utf-8")) as doctor.SyncState
      } catch {
        last = null
      }
      const checkedAt = Date.parse(last?.checked ?? "") || 0
      const daily = f.full === true || now.getTime() - checkedAt >= doctor.DAILY_CHECKS_MS
      try {
        const cfg = new Ops(r0)
        if (daily) {
          state.checked = now.toISOString()
          if (cfg.template.source)
            state.template = {
              current: String(cfg.template.commit ?? ""),
              ...(await doctor.templateLatest(String(cfg.template.source), r0)),
            }
          state.skills = await skills.outdated(r0)
        } else {
          state.checked = last?.checked
          if (last?.template)
            state.template = { ...last.template, current: String(cfg.template.commit ?? "") }
          if (last?.skills) state.skills = last.skills
        }
        if (cfg.repos.some((r) => r.kind === "url"))
          state.worktrees = await worktrees.sync(r0, cfg, {
            maxAgeMs: f.full ? undefined : worktrees.SYNC_FETCH_AGE_MS,
          })
        // The skill index, right after the mirrors moved; on-request repos (a small fetch each) once a day.
        if (cfg.isOpsRepo && cfg.repos.length) {
          try {
            const idx = await skillindex.refresh(r0, cfg, { fetch: daily })
            state.skillIndex = { repos: idx.repos, skills: idx.skills, failed: idx.failed.map((x) => x.repo) }
          } catch (error) {
            state.skillIndex = { repos: 0, skills: 0, failed: [(error as Error).message.slice(0, 200)] }
          }
        }
        if (cfg.isOpsRepo && existsSync(records.recordsDir(r0))) {
          sharing.pruneRescues(r0)
          await lifecycle.refresh(r0, cfg, { online: daily })
          const auto = await lifecycle.applyAuto(r0, cfg)
          if (auto.closed.length || auto.archived.length) {
            state.records = auto
            await sharing.autosave(r0)
          }
        }
      } catch (error) {
        state.template = { error: (error as Error).message }
      }
      writeFileSync(doctor.syncFile(r0), JSON.stringify(state, null, 1))
      await doctor.run(r0, { online: false })
      console.log(
        `synced: ${state.template?.version ? `template release ${state.template.version}` : state.template?.latest ? `template ${state.template.latest.slice(0, 8)}` : "template not checked"}, ${state.skills?.length ?? 0} skill update(s)`,
      )
      return 0
    },
  },
  ui: {
    usage: "ui [--pick] | ui --web [--port N]",
    summary:
      "the interactive dashboard (needs a terminal); --pick prints the chosen folder and exits; --web serves it to a browser on this machine",
    options: { pick: { type: "boolean" }, web: { type: "boolean" }, port: { type: "string" } },
    async run(_a, f) {
      if (f.web) return await uiWeb(str(f.port))
      if (f.port) throw new UsageError("--port goes with --web")
      // With --pick, stdout may be captured (`dir="$(wh ui --pick)"`): the UI then draws on the terminal itself.
      let screen: number | "inherit" = "inherit"
      if (process.stdin.isTTY && !process.stdout.isTTY && f.pick) {
        try {
          screen = openSync(process.platform === "win32" ? "CONOUT$" : "/dev/tty", "w")
        } catch {
          screen = "inherit"
        }
      }
      if (!process.stdin.isTTY || (screen === "inherit" && !process.stdout.isTTY)) {
        console.error(
          "wh ui needs an interactive terminal. Agents and scripts: wh status --json, wh dashboard --json",
        )
        return 2
      }
      const r0 = root()
      let refresh = 3
      let editor = ""
      let editorMode = ""
      try {
        const cfg = new Ops(r0)
        refresh = cfg.num("ui.refresh_seconds", 3)
        editor = String(cfg.get("ui.editor") ?? "").trim()
        editorMode = String(cfg.get("ui.editor_mode") ?? "").trim()
      } catch {
        refresh = 3
      }
      const ui = join(r0, "ui")
      const bun = hook.bunPath()
      if (!bun) throw new Error("bun is not on PATH")
      const deps = uiDeps.depsState(r0)
      if (deps === "missing" || deps === "stale") {
        process.stderr.write(
          deps === "missing"
            ? "The UI needs its dependencies (OpenTUI) installed in ui/ with `bun install`. Install now? [Y/n] "
            : "ui/bun.lock changed since the UI's dependencies were installed (an upgrade?). Reinstall now? [Y/n] ",
        )
        const answer = (await readLine()).trim().toLowerCase()
        process.stdin.pause()
        if (answer && answer !== "y" && answer !== "yes") {
          if (deps === "missing") return 1
        } else {
          const inst = Bun.spawn([bun, "install", "--frozen-lockfile"], {
            cwd: ui,
            stdio: ["inherit", screen === "inherit" ? "inherit" : screen, "inherit"],
          })
          if ((await inst.exited) !== 0) return 1
          uiDeps.markInstalled(r0)
        }
      }
      const tmp = mkdtempSync(join(tmpdir(), "wh-pick-"))
      const pickFile = join(tmp, "pick")
      try {
        const env = {
          ...process.env,
          WHEELHOUSE_ROOT: r0,
          WHEELHOUSE_BUN: bun,
          WHEELHOUSE_REFRESH_SECONDS: String(refresh),
          WHEELHOUSE_EDITOR: editor,
          WHEELHOUSE_EDITOR_MODE: editorMode,
          ...(f.pick ? { WHEELHOUSE_PICK_FILE: pickFile } : {}),
        }
        const proc = Bun.spawn([bun, join(ui, "src", "index.tsx")], {
          cwd: ui,
          env,
          stdio: ["inherit", screen, "inherit"],
        })
        const code = await proc.exited
        if (f.pick && existsSync(pickFile)) console.log(readFileSync(pickFile, "utf-8").trim())
        return code
      } finally {
        if (typeof screen === "number") closeSync(screen)
        rmSync(tmp, { recursive: true, force: true })
      }
    },
  },
  site: {
    usage:
      "site build [--out <dir>] [--private] [--base /prefix/] | serve [--port N] [--private] | setup --host github-pages|static",
    summary: "a static site of the shared records and reports: build it, preview it, set up publishing",
    options: {
      out: { type: "string" },
      private: { type: "boolean" },
      base: { type: "string" },
      port: { type: "string" },
      host: { type: "string" },
    },
    async run(args, f) {
      const r0 = root()
      const [action] = args
      const flags: string[] = []
      if (action === "build") {
        const out = paths.expand(str(f.out) ?? join(r0, ".cache", "site"), process.cwd())
        flags.push("--out", out)
        if (f.private) flags.push("--private")
        if (str(f.base)) flags.push("--base", str(f.base) as string)
      } else if (action === "serve") {
        if (str(f.port)) flags.push("--port", str(f.port) as string)
        if (f.private) flags.push("--private")
      } else if (action === "setup") {
        if (!str(f.host)) throw new UsageError("site setup needs --host github-pages|static")
        flags.push("--host", str(f.host) as string)
      } else throw new UsageError("usage: wh site build|serve|setup")
      return await site.run(r0, [action, "--root", r0, ...flags])
    },
  },
  report: {
    usage:
      'report new <slug> --title "..." --form <form> [--record <slug>] | build <slug> [--check] | check [<slug>...] [--all] [--json] | shot <slug> [--out <dir>] [--width N] [--dark]',
    summary:
      "reports: documents shaped by their question (the report skill), built to one self-contained HTML file",
    options: {
      title: { type: "string" },
      form: { type: "string" },
      record: { type: "string" },
      check: { type: "boolean" },
      out: { type: "string" },
      width: { type: "string" },
      dark: { type: "boolean" },
      all: { type: "boolean" },
      json: { type: "boolean" },
    },
    async run(args, f) {
      const r0 = root()
      const [action, slug] = args
      if (action === "check") {
        // Every report when none is named: a quick look before publishing, also what `wh record push` runs.
        const named = args.slice(1)
        const flags = ["--root", r0]
        if (f.json) flags.push("--json")
        if (!named.length || f.all) return await site.run(r0, ["report", "check", ...flags, "--all"])
        const dirs = named.map((n) => {
          const r = records.find(r0, n)
          if (r.kind !== "report") throw new UsageError(`${r.rel(r0)} is not a report`)
          return r.dir
        })
        return await site.run(r0, ["report", "check", ...flags, ...dirs])
      }
      if (action === "new") {
        need(args, 2, 'report new <slug> --title "..." --form <form> [--record <slug>]')
        if (!f.title) throw new UsageError('report new needs --title "..."')
        const flags = [
          "--root",
          r0,
          slug as string,
          "--title",
          String(f.title),
          "--form",
          str(f.form) ?? "free",
        ]
        if (str(f.record)) flags.push("--record", records.find(r0, str(f.record) as string).key)
        const code = await site.run(r0, ["report", "new", ...flags])
        // Reports follow the same default as every record (records.share_new: shared in solo, private in a team).
        if (code === 0 && records.shareNew(tryOps(r0))) sharing.share(records.find(r0, slug as string))
        return code
      }
      if (action === "build" || action === "shot") {
        need(args, 2, `report ${action} <slug>`)
        const r = records.find(r0, slug as string)
        if (r.kind !== "report") throw new UsageError(`${r.rel(r0)} is not a report`)
        const flags: string[] = []
        if (action === "build" && f.check) flags.push("--check")
        if (action === "shot") {
          if (str(f.out)) flags.push("--out", paths.expand(str(f.out) as string, process.cwd()))
          if (str(f.width)) flags.push("--width", str(f.width) as string)
          if (f.dark) flags.push("--dark")
        }
        return await site.run(r0, ["report", action, r.dir, ...flags])
      }
      throw new UsageError("usage: wh report new|build|check|shot")
    },
  },
  setup: {
    usage: "setup shim [--dir <folder>]",
    summary: "put a `wh` command on your PATH that runs this ops repo's kernel",
    options: { dir: { type: "string" } },
    run(args, f) {
      if (args[0] !== "shim") throw new UsageError("usage: wh setup shim [--dir <folder>]")
      const r0 = root()
      const dir = paths.expand(str(f.dir) ?? shim.defaultDir(homedir()), process.cwd())
      const cli = join(r0, "src", "cli.ts")
      const file = shim.install(dir, cli)
      console.log(
        `wrote ${file}: runs the ops repo you are in (the nearest folder up with ops.yaml and src/cli.ts), else ${paths.short(cli)}`,
      )
      if (!shim.dirOnPath(dir))
        console.log(
          `warning: ${paths.short(dir)} is not on your PATH, so \`wh\` will not be found: add it in your shell profile`,
        )
      else {
        const found = shim.onPath()
        if (found.path && !paths.samePath(found.path, file))
          console.log(
            `warning: \`wh\` on your PATH is ${found.path}, which comes first: remove it or reorder PATH`,
          )
      }
      return 0
    },
  },
  version: {
    usage: "version",
    summary: "the wh version and the kernel version of this ops repo",
    run() {
      let kernel = ""
      try {
        kernel = new Ops(root()).version
      } catch {
        kernel = ""
      }
      console.log(`wh ${VERSION}${kernel ? ` · kernel ${kernel}` : ""} · bun ${Bun.version}`)
      return 0
    },
  },
}

export const COMMAND_NAMES = Object.keys(COMMANDS)

function help(): string {
  const rows = Object.values(COMMANDS).map((c) => [`  ${c.usage.split(" ")[0]}`, c.summary])
  return `wh: one place to steer your repos with an agent (wheelhouse ${VERSION})

usage: wh <command> [...]   (in an ops repo without the shim: bun src/cli.ts <command>)

${table(rows)}

wh <command> --help shows its usage. Exit codes: 0 ok, 1 failed, 2 usage, 3 problems found or refused.`
}

export async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv
  if (!name || name === "help" || name === "--help" || name === "-h") {
    console.log(help())
    return name ? 0 : 2
  }
  if (name === "--version" || name === "-v") return COMMANDS.version?.run([], {}) ?? 0
  const cmd = COMMANDS[name]
  if (!cmd) {
    console.error(`wh: unknown command ${name}\n\n${help()}`)
    return 2
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(`usage: wh ${cmd.usage}\n\n${cmd.summary}`)
    return 0
  }
  try {
    const { values, positionals } = parseArgs({
      args: rest,
      options: cmd.options ?? {},
      allowPositionals: true,
      strict: true,
    })
    return await cmd.run(positionals, values as Flags)
  } catch (error) {
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`wh: ${(error as Error).message}`)
      return 2
    }
    const known = [
      records.RecordError,
      ops.OpsError,
      ConfigError,
      policy.PolicyError,
      signals.SignalError,
      skills.SkillError,
      sharing.ShareError,
      worktrees.WorktreeError,
      site.SiteError,
      GitError,
    ]
    if (known.some((k) => error instanceof k)) {
      console.error(`wh: ${(error as Error).message}`)
      return 1
    }
    throw error
  }
}

if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2))

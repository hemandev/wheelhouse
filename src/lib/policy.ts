// The guard rails: decide allow, ask or deny for one tool call.
//
// Rules are data: policy/kernel.yaml (versioned with the kernel), policy/local.yaml (the ops repo's, committed)
// and policy/personal.yaml (yours alone, gitignored). Local and personal files can add rules and disable earlier
// rules by id, except rules marked `locked: true`. The strongest match wins: deny > ask > allow.
//
// Shell commands are matched without their heredoc bodies (data, not commands), unless the heredoc feeds a shell.
//
// Rule fields
//   id           unique name, shown with the reason
//   decision     deny | ask
//   reason       one sentence the agent sees; say what to do instead
//   on           shell | write | read | external | any          (default any)
//   command      regex searched in a shell command
//   tool         regex matched against the raw tool name
//   path         gitignore-style patterns for a target, relative to the repo it is in
//   path_regex   regex searched in the target's absolute path, with forward slashes
//   ignore_case  true: command, tool and path_regex ignore case
//   scope        any | path-repo | ops-repo | ops-root | records   (default any)
//                ops-root: the ops repo itself, without records/ and wt/
//   when         any | interactive | unattended | sandbox        (default any; a sandbox is unattended too)
//   exists       true | false: the target (for shell: a file the command writes) exists, or does not
//   check        a built-in check: protected-paths | write-verb | kernel-file | foreign-session |
//                code-mode-write | share-flip | foreign-checkout | uncloned-repo | standing-worktree
//                ({repo} in the reason is filled in by the checks that name a repo)
//   locked       true: policy/local.yaml and policy/personal.yaml cannot disable it
//
// Besides `rules:` and `disable:`, policy/local.yaml may list `sandbox_pass:` rule ids: in a sandbox
// (WHEELHOUSE_SANDBOX=1), where an ask is otherwise a deny, those asks are allowed, because the sandbox's host
// confirms them itself (a chat bot asking in the thread). Deny rules and locked rules never pass.

import { existsSync, readFileSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { tryOps } from "./config.ts"
import type { Ops, Repo } from "./config.ts"
import { matchAny } from "./globs.ts"
import * as paths from "./paths.ts"
import { meSync, sessionAuthor } from "./records.ts"
import * as sandboxMode from "./sandbox.ts"
import { mirrored } from "./worktrees.ts"
import { readState } from "./wtbase.ts"
import type { Entry } from "./wtbase.ts"
import { YamlError, asList, isMap, parseMap, splitFrontMatter } from "./yaml.ts"

export const SHELL_TOOLS = new Set(["bash", "shell", "run_shell_command", "terminal", "powershell"])
export const WRITE_TOOLS = new Set([
  "write",
  "edit",
  "multiedit",
  "patch",
  "apply_patch",
  "str_replace_editor",
  "notebookedit",
])
export const READ_TOOLS = new Set(["read", "grep", "glob", "list", "ls", "view"])
const BUILTIN_TOOLS = new Set([
  ...SHELL_TOOLS,
  ...WRITE_TOOLS,
  ...READ_TOOLS,
  "webfetch",
  "websearch",
  "skill",
  "task",
  "subagent",
  "todowrite",
  "todoread",
  "question",
  "execute",
  "lsp",
  "codesearch",
  "invalid",
  "plan_enter",
  "plan_exit",
])
const WRITE_VERBS = new Set(
  (
    "create update edit delete add transition send post publish move remove set upload write schedule react mark " +
    "allow archive comment resolve ack assign merge close reply invite import place modify manage cancel " +
    "duplicate suggest turn trigger call run restart reload toggle press start stop execute apply push deploy approve " +
    "copy enable disable revoke grant restore rollback revert promote upsert insert patch put reject"
  ).split(" "),
)
/** MCP servers that act on this machine only (a local browser, the harness itself): never an external write. */
const LOCAL_SERVERS = /^(?:opencode|chrome[\w-]*|playwright[\w-]*|browser[\w-]*)$/i
const MODIFYING =
  /(?:\b(?:rm|mv|cp|truncate|tee|chmod|chown|ln|dd|shred|install|Remove-Item|Move-Item|Set-Content|Out-File)\b|\bsed\s+-i|\bperl\s+-[a-z]*i|>)/

export type Verdict = "allow" | "ask" | "deny"
export type Kind = "shell" | "write" | "read" | "builtin" | "external"
const RANK: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 }

export class PolicyError extends Error {
  override name = "PolicyError"
}

export interface Decision {
  decision: Verdict
  reason: string
  rule: string
}

export function asHookResult(d: Decision): { decision: Verdict; reason?: string } {
  if (d.decision === "allow") return { decision: "allow" }
  return { decision: d.decision, reason: d.rule ? `${d.reason} [wheelhouse:${d.rule}]` : d.reason }
}

export interface Rule {
  id: string
  decision: "ask" | "deny"
  reason: string
  on: "shell" | "write" | "read" | "external" | "any"
  command?: RegExp
  tool?: RegExp
  path?: string[]
  pathRegex?: RegExp
  scope: "any" | "path-repo" | "ops-repo" | "ops-root" | "records"
  when: "any" | "interactive" | "unattended" | "sandbox"
  exists?: boolean
  check?: Check
  locked: boolean
  source: string
  /** Listed under `sandbox_pass:`: in a sandbox this ask is allowed (its host confirms it). */
  sandboxPass?: boolean
}

const CHECKS = [
  "protected-paths",
  "write-verb",
  "kernel-file",
  "foreign-session",
  "code-mode-write",
  "share-flip",
  "foreign-checkout",
  "uncloned-repo",
  "standing-worktree",
] as const
type Check = (typeof CHECKS)[number]
const SCOPES = ["any", "path-repo", "ops-repo", "ops-root", "records"]

/** The policy files, in order: the kernel's, the ops repo's, yours. */
export const POLICY_FILES = ["kernel.yaml", "local.yaml", "personal.yaml"]

const RULE_KEYS = new Set([
  "id",
  "decision",
  "reason",
  "on",
  "command",
  "tool",
  "path",
  "path_regex",
  "ignore_case",
  "scope",
  "when",
  "exists",
  "check",
  "locked",
])

function compile(pattern: unknown, id: string, field: string, flags: string): RegExp {
  try {
    return new RegExp(String(pattern), flags)
  } catch (error) {
    throw new PolicyError(`rule ${id}: bad ${field} regex: ${(error as Error).message}`)
  }
}

function parseRule(spec: unknown, source: string): Rule {
  if (!isMap(spec) || !spec.id) throw new PolicyError(`${source}: every rule needs an id`)
  const id = String(spec.id)
  const unknown = Object.keys(spec).filter((k) => !RULE_KEYS.has(k))
  if (unknown.length)
    throw new PolicyError(`${source}: rule ${id} has unknown keys: ${unknown.toSorted().join(", ")}`)
  const decision = spec.decision
  if (decision !== "ask" && decision !== "deny")
    throw new PolicyError(`${source}: rule ${id}: decision must be ask or deny`)
  const on = spec.on ?? "any"
  if (!["shell", "write", "read", "external", "any"].includes(String(on)))
    throw new PolicyError(`${source}: rule ${id}: on must be shell, write, read, external or any`)
  const scope = spec.scope ?? "any"
  if (!SCOPES.includes(String(scope)))
    throw new PolicyError(`${source}: rule ${id}: scope must be one of ${SCOPES.join(", ")}`)
  const when = spec.when ?? "any"
  if (!["any", "interactive", "unattended", "sandbox"].includes(String(when)))
    throw new PolicyError(`${source}: rule ${id}: when must be any, interactive, unattended or sandbox`)
  if (spec.exists !== undefined && typeof spec.exists !== "boolean")
    throw new PolicyError(`${source}: rule ${id}: exists must be true or false`)
  const check = spec.check ?? undefined
  if (check !== undefined && !(CHECKS as readonly string[]).includes(String(check)))
    throw new PolicyError(`${source}: rule ${id}: unknown check ${String(check)}`)
  if (!["command", "tool", "path", "path_regex", "check"].some((k) => spec[k]))
    throw new PolicyError(
      `${source}: rule ${id} matches nothing: give command, tool, path, path_regex or check`,
    )
  const flags = spec.ignore_case === true ? "i" : ""
  return {
    id,
    decision,
    reason: String(spec.reason ?? "").trim(),
    on: on as Rule["on"],
    command: spec.command ? compile(spec.command, id, "command", flags) : undefined,
    tool: spec.tool ? compile(spec.tool, id, "tool", flags) : undefined,
    path: spec.path ? asList(spec.path) : undefined,
    pathRegex: spec.path_regex ? compile(spec.path_regex, id, "path_regex", flags) : undefined,
    scope: scope as Rule["scope"],
    when: when as Rule["when"],
    exists: typeof spec.exists === "boolean" ? spec.exists : undefined,
    check: check as Rule["check"],
    locked: spec.locked === true,
    source,
  }
}

export function loadRules(root: string): Rule[] {
  const rules: Rule[] = []
  const seen = new Set<string>()
  const pass = new Set<string>()
  for (const name of POLICY_FILES) {
    const f = join(root, "policy", name)
    if (!existsSync(f)) continue
    let data
    try {
      data = parseMap(readFileSync(f, "utf-8"), name)
    } catch (error) {
      throw new PolicyError(error instanceof YamlError ? `${name}: ${error.message}` : String(error))
    }
    // A later file disables earlier rules by id (never locked ones), and may then define its own with that id.
    if (name !== "kernel.yaml")
      for (const id of asList(data.disable)) {
        const i = rules.findIndex((r) => r.id === id)
        if (i === -1 || rules[i]?.locked) continue
        rules.splice(i, 1)
        seen.delete(id)
      }
    const list = data.rules ?? []
    if (!Array.isArray(list)) throw new PolicyError(`${name}: rules must be a list`)
    for (const spec of list) {
      const r = parseRule(spec, name)
      if (seen.has(r.id)) throw new PolicyError(`${name}: duplicate rule id ${r.id}`)
      seen.add(r.id)
      rules.push(r)
    }
    // Which asks a sandbox's host confirms is the ops repo's decision, not one person's.
    if (name === "local.yaml") for (const id of asList(data.sandbox_pass)) pass.add(id)
  }
  for (const r of rules) if (pass.has(r.id) && r.decision === "ask" && !r.locked) r.sandboxPass = true
  return rules
}

export function kindOf(tool: unknown): Kind {
  const t = String(tool ?? "").toLowerCase()
  if (SHELL_TOOLS.has(t)) return "shell"
  if (WRITE_TOOLS.has(t)) return "write"
  if (READ_TOOLS.has(t)) return "read"
  if (BUILTIN_TOOLS.has(t)) return "builtin"
  return "external"
}

const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm
type Input = Record<string, unknown>

/** Absolute paths a write/read tool call touches. */
export function targets(toolInput: Input | null | undefined, cwd: string): string[] {
  const input = toolInput ?? {}
  const found: string[] = []
  for (const key of ["filePath", "file_path", "path", "notebook_path"]) {
    const v = input[key]
    if (typeof v === "string" && v) {
      found.push(v)
      break
    }
  }
  for (const key of ["patchText", "patch", "input"]) {
    const v = input[key]
    if (typeof v === "string") for (const m of v.matchAll(PATCH_FILE)) found.push((m[1] ?? "").trim())
  }
  return found.map((p) => paths.expand(p, cwd))
}

const TOKEN = /"[^"]*"|'[^']*'|[^\s;&|<>()]+/g

function unquote(s: string): string {
  return s.length >= 2 && s[0] === s.at(-1) && (s[0] === "'" || s[0] === '"') ? s.slice(1, -1) : s
}

/** Directories a shell command works in and path-like arguments it names, as absolute paths. */
export function shellPaths(command: string, cwd: string): { dirs: string[]; args: string[] } {
  const dirs = [cwd]
  for (const m of command.matchAll(/\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/g))
    dirs.push(paths.expand(unquote(m[1] ?? ""), cwd))
  for (const m of command.matchAll(
    /(?:^|[;&|(]\s*)(?:cd|pushd|Set-Location)\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g,
  ))
    dirs.push(paths.expand(unquote(m[1] ?? ""), cwd))
  const args: string[] = []
  for (const raw of command.match(TOKEN) ?? []) {
    const tok = unquote(raw)
    if (tok.startsWith("-") || (tok.includes("=") && !/^[/~.]/.test(tok))) continue
    if ((tok.includes("/") || tok.includes("\\") || /^[~.]/.test(tok)) && !tok.includes("://"))
      args.push(paths.expand(tok, dirs.at(-1) ?? cwd))
  }
  return { dirs, args }
}

const HEREDOC = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w.-]*))/g
const SHELL_FED = /(?:^|[;&|(`]\s*|\s)(?:sudo\s+)?(?:(?:ba|z|da|k|fi)?sh|ssh|eval|pwsh|powershell)(?:\s|$)/

/** The command without heredoc bodies: they are data (a file's text, a message), not commands. A heredoc fed to a
 * shell (`bash <<EOF`, `ssh host <<EOF`) is kept, because its body runs. */
export function stripHeredocs(command: string): string {
  if (!command.includes("<<")) return command
  const lines = command.split("\n")
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    out.push(line)
    const docs = [...line.matchAll(HEREDOC)]
    if (!docs.length || SHELL_FED.test(line.slice(0, docs[0]?.index ?? 0))) continue
    for (const d of docs) {
      const tag = d[2] ?? d[3] ?? d[4] ?? ""
      const dash = d[1] === "-"
      while (++i < lines.length) {
        const l = lines[i] as string
        if ((dash ? l.replace(/^\t+/, "") : l).trimEnd() === tag) break
      }
    }
  }
  return out.join("\n")
}

const REDIRECT = /(?:^|[^<>&\d])\d?>>?[ \t]*("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g
const SEGMENT_SPLIT = /\s*(?:&&|\|\||[;|\n])\s*/

/** Files a shell command writes: redirects, tee, cp/mv/install targets, sed -i and perl -i files, PowerShell
 * Set-Content/Out-File/Add-Content. Absolute paths. Approximate by design: enough to tell which files a call touches. */
export function writeTargets(command: string, cwd: string): string[] {
  const text = stripHeredocs(command)
  const base = shellPaths(text, cwd).dirs.at(-1) ?? cwd
  const out: string[] = []
  const add = (raw: string | undefined) => {
    const t = unquote(raw ?? "")
    if (t && !t.startsWith("-") && !t.startsWith("&") && t !== "/dev/null" && !t.startsWith("$("))
      out.push(paths.expand(t, base))
  }
  for (const m of text.matchAll(REDIRECT)) add(m[1])
  for (const seg of text.split(SEGMENT_SPLIT)) {
    const words = (seg.match(TOKEN) ?? []).map(unquote)
    const cmd = (words[0] ?? "").replace(/^.*[\\/]/, "")
    const rest = words.slice(1)
    const plain = rest.filter((w) => !w.startsWith("-"))
    if (cmd === "tee") for (const w of plain) add(w)
    else if (["cp", "mv", "install", "ln", "rsync"].includes(cmd) && plain.length >= 2) add(plain.at(-1))
    else if ((cmd === "sed" || cmd === "perl") && rest.some((w) => /^-[a-zA-Z]*i/.test(w)))
      for (const w of plain.slice(1)) add(w)
    else if (/^(?:set-content|out-file|add-content)$/i.test(cmd)) {
      const i = rest.findIndex((w) => /^-(?:path|filepath|literalpath)$/i.test(w))
      add(i === -1 ? plain[0] : rest[i + 1])
    }
  }
  return [...new Set(out)]
}

/** git subcommands that change a checkout (its files, index, HEAD or branches). */
const GIT_WRITES = new Set(
  "add am apply checkout cherry-pick clean commit merge mv pull rebase reset restore revert rm stash switch".split(
    " ",
  ),
)
/** Commands whose every argument is a path they change. */
const PATH_WRITERS = new Set(["rm", "rmdir", "unlink", "touch", "mkdir", "mv", "truncate", "chmod", "shred"])

/** The subcommand of a git call, and the folder it acts in (`git -C <dir>`, else `base`). */
function gitCall(words: string[], base: string): { sub: string; rest: string[]; dir: string } | null {
  if ((words[0] ?? "").replace(/^.*[\\/]/, "") !== "git") return null
  let dir = base
  for (let i = 1; i < words.length; i++) {
    const w = words[i] as string
    if (w === "-C") dir = paths.expand(words[++i] ?? "", dir)
    else if (w === "-c" || w === "--git-dir" || w === "--work-tree" || w === "--namespace") i++
    else if (!w.startsWith("-")) return { sub: w, rest: words.slice(i + 1), dir }
  }
  return null
}

/**
 * Where a shell command changes files: the files `writeTargets` finds, the paths rm, mv, touch and the like
 * name, and the folder of a git call that changes a checkout (commit, switch -c, reset, stash, ...). Absolute
 * paths; approximate, like writeTargets.
 */
export function shellWrites(command: string, cwd: string): string[] {
  const text = stripHeredocs(command)
  const base = shellPaths(text, cwd).dirs.at(-1) ?? cwd
  const out = writeTargets(command, cwd)
  for (const seg of text.split(SEGMENT_SPLIT)) {
    const words = (seg.match(TOKEN) ?? []).map(unquote)
    const cmd = (words[0] ?? "").replace(/^.*[\\/]/, "")
    if (PATH_WRITERS.has(cmd))
      for (const w of words.slice(1)) if (!w.startsWith("-")) out.push(paths.expand(w, base))
    const g = gitCall(words, base)
    if (!g || !GIT_WRITES.has(g.sub)) continue
    if (g.sub === "stash" && ["list", "show"].includes(g.rest[0] ?? "")) continue
    out.push(g.dir)
  }
  return [...new Set(out)]
}

const CODE_CALL =
  /\btools\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*["'`]([^"'`]+)["'`]\s*\])\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*["'`]([^"'`]+)["'`]\s*\])\s*\(/g

/** Tool calls in a Code Mode script: `tools.<server>.<fn>(` and the bracket forms. */
export function codeModeCalls(code: string): { server: string; fn: string }[] {
  return [...code.matchAll(CODE_CALL)].map((m) => ({ server: m[1] ?? m[2] ?? "", fn: m[3] ?? m[4] ?? "" }))
}

/** An MCP tool name as server and function: `mcp__server__fn` (Claude Code) or `server_fn` (OpenCode). */
export function splitTool(tool: string): { server: string; fn: string } {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (m) return { server: m[1] ?? "", fn: m[2] ?? "" }
  const i = tool.indexOf("_")
  return i > 0 ? { server: tool.slice(0, i), fn: tool.slice(i + 1) } : { server: "", fn: tool }
}

const MAIN_FILE =
  /\/records\/(?:investigations|workstreams|reports)\/[^/]+\/(?:investigation\.md|plan\.md|report\.mdx)$/
const SHARE_TRUE = /^share:[ \t]*(?:true|yes)[ \t]*$/m

/** Text a write or edit call puts into a file. */
function addedText(input: Input): string {
  const parts: string[] = []
  for (const k of ["content", "newString", "new_string", "new_str"])
    if (typeof input[k] === "string") parts.push(input[k] as string)
  if (Array.isArray(input.edits))
    for (const e of input.edits)
      if (isMap(e))
        for (const k of ["newString", "new_string"]) if (typeof e[k] === "string") parts.push(e[k] as string)
  for (const k of ["patchText", "patch", "input"])
    if (typeof input[k] === "string")
      for (const line of (input[k] as string).split("\n")) if (line.startsWith("+")) parts.push(line.slice(1))
  return parts.join("\n")
}

function isShared(file: string): boolean {
  try {
    const v = splitFrontMatter(readFileSync(file, "utf-8")).meta.share
    return v === undefined || v === true
  } catch {
    return false
  }
}

const GIT_URL = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/i

/** host/path of a git URL, lowercase, for comparing remotes. */
export function repoKey(url: string): string {
  const m = GIT_URL.exec(url.trim())
  return m ? `${(m[1] ?? "").toLowerCase()}/${(m[2] ?? "").toLowerCase()}` : url.trim().toLowerCase()
}

/** The origin URL of the git checkout holding `p`, read from its config without running git. */
function originOf(p: string): { top: string; url: string } | null {
  let d = p
  for (let n = 0; n < 64; n++) {
    const g = join(d, ".git")
    if (existsSync(g)) {
      let gitdir = g
      if (statSync(g).isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(g, "utf-8"))
        if (!m) return null
        gitdir = resolve(d, (m[1] ?? "").trim())
        const common = join(gitdir, "commondir")
        if (existsSync(common)) gitdir = resolve(gitdir, readFileSync(common, "utf-8").trim())
      }
      const config = join(gitdir, "config")
      if (!existsSync(config)) return null
      const m = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(readFileSync(config, "utf-8"))
      return m ? { top: d, url: m[1] ?? "" } : null
    }
    const up = dirname(d)
    if (up === d) return null
    d = up
  }
  return null
}

export class Context {
  readonly root: string
  readonly ops: Ops | null
  readonly rules: Rule[]
  readonly unattended: boolean
  readonly sandbox: boolean
  private kernel: Set<string> | null = null
  private handle: string | null = null
  private origins = new Map<string, string | null>()
  private wtState: Record<string, Entry> | null = null

  constructor(
    root: string,
    opts: { ops?: Ops | null; rules?: Rule[]; unattended?: boolean; sandbox?: boolean } = {},
  ) {
    this.root = root
    this.ops = opts.ops === undefined ? tryOps(root) : opts.ops
    this.rules = opts.rules ?? loadRules(root)
    this.sandbox = opts.sandbox ?? sandboxMode.on()
    this.unattended = this.sandbox || (opts.unattended ?? process.env.WHEELHOUSE_UNATTENDED === "1")
  }

  pathRepo(p: string): Repo | null {
    return this.ops?.repoFor(p) ?? null
  }

  /** Your handle in records (config me.handle, else git user.name), read once. */
  me(): string {
    this.handle ??= meSync(this.root, this.ops)
    return this.handle
  }

  /** The url: repo whose personal clone (outside the ops repo) holds `p`, if any. Cached per folder. */
  foreignCheckout(p: string): Repo | null {
    if (!this.ops || paths.isWithin(p, this.root)) return null
    const urlRepos = this.ops.repos.filter((r) => r.kind === "url" && r.url)
    if (!urlRepos.length) return null
    const dir = existsSync(p) && statSync(p).isDirectory() ? p : dirname(p)
    let key = this.origins.get(dir)
    if (key === undefined) {
      const o = originOf(dir)
      key = o ? repoKey(o.url) : null
      this.origins.set(dir, key)
    }
    if (!key) return null
    return urlRepos.find((r) => repoKey(r.url as string) === key) ?? null
  }

  /** Worktree state (.cache/wt/worktrees.json), read once. */
  private worktreeState(): Record<string, Entry> {
    this.wtState ??= readState(this.root)
    return this.wtState
  }

  /** The standing worktree (wt/<repo>/<slug>, standing in the worktree state) holding `p`, as its repo name. */
  standingAt(p: string): string | null {
    const wt = join(this.root, "wt")
    if (!paths.isWithin(p, wt)) return null
    const [repo, slug] = paths.relPosix(p, wt).split("/")
    if (!repo || !slug || repo === "..") return null
    return this.worktreeState()[`${repo}/${slug}`]?.standing ? repo : null
  }

  /** Whether a url: repo is cloned here: its mirror, or in a sandbox its standing fast clone. */
  cloned(repo: Repo): boolean {
    if (!this.sandbox) return mirrored(repo)
    return Object.entries(this.worktreeState()).some(
      ([id, e]) => e.standing && id.startsWith(`${repo.name}/`) && existsSync(join(this.root, "wt", id)),
    )
  }

  kernelFiles(): Set<string> {
    if (!this.kernel) {
      const files = new Set<string>()
      try {
        const data = JSON.parse(readFileSync(join(this.root, "ops.lock"), "utf-8"))
        for (const [k, v] of Object.entries(data.files ?? {}))
          if (["managed", "blocked"].includes((v as { kind?: string }).kind ?? "")) files.add(k)
      } catch {
        // no lock: nothing counts as a kernel file
      }
      this.kernel = files
    }
    return this.kernel
  }
}

function protectedRepo(ctx: Context, p: string): Repo | null {
  const at = ctx.ops?.repoAt(p)
  if (!at?.repo.protect.length) return null
  return matchAny(at.repo.protect, paths.relPosix(p, at.base)) ? at.repo : null
}

function hasWriteVerb(name: string): boolean {
  const words = name.replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
  return words.split(/[^a-z0-9]+/).some((w) => WRITE_VERBS.has(w))
}

/** An external (MCP) tool that changes something: a write verb in its function name, on a server that is not local. */
function externalWrite(tool: string): boolean {
  const { server, fn } = splitTool(tool)
  return !LOCAL_SERVERS.test(server) && hasWriteVerb(fn)
}

/** The first call in a Code Mode script that changes something outside this machine, as `server.fn`. */
function codeModeWrite(code: string): string | null {
  for (const c of codeModeCalls(code))
    if (!LOCAL_SERVERS.test(c.server) && hasWriteVerb(c.fn)) return `${c.server}.${c.fn}`
  return null
}

const SESSION_PATH = /\/records\/[^/]+\/[^/]+\/sessions\/\d\d-[^/]+\.md$/

/** A session file that exists and was written by someone else. */
function foreignSession(ctx: Context, p: string): boolean {
  if (!SESSION_PATH.test(paths.slashes(p)) || !paths.isWithin(p, join(ctx.root, "records")) || !existsSync(p))
    return false
  const author = sessionAuthor(p)
  return Boolean(author) && author !== ctx.me()
}

/** A write that makes a record main file shared (`share: true`) when it is not yet: publishing is one way. */
function shareFlip(p: string, added: string): boolean {
  if (!MAIN_FILE.test(paths.slashes(p)) || !SHARE_TRUE.test(added)) return false
  return !existsSync(p) || !isShared(p)
}

function inOpsRoot(ctx: Context, p: string): boolean {
  return (
    Boolean(ctx.ops?.isOpsRepo) &&
    paths.isWithin(p, ctx.root) &&
    !paths.isWithin(p, join(ctx.root, "records")) &&
    !paths.isWithin(p, join(ctx.root, "wt"))
  )
}

function scopeOk(rule: Rule, ctx: Context, where: string[], workdir: string | null): boolean {
  if (rule.scope === "any") return true
  if (rule.scope === "records") return where.some((p) => paths.isWithin(p, join(ctx.root, "records")))
  if (rule.scope === "path-repo") return where.some((p) => ctx.pathRepo(p))
  // ops-root: for a shell command, where it runs; for a file tool, the file.
  if (rule.scope === "ops-root")
    return workdir ? inOpsRoot(ctx, workdir) : where.some((p) => inOpsRoot(ctx, p))
  return Boolean(ctx.ops?.isOpsRepo) && where.some((p) => paths.isWithin(p, ctx.root))
}

const REPOS_SYNC = /(?:\bwh|\bcli\.ts)\s+repos\s+sync\s+(?!-)([\w.-]+)/g

/** A `wh repos sync <name>` that would clone: the named repo is not cloned here yet, or is not in repos.yaml. */
function unclonedRepo(ctx: Context, command: string): Hit {
  for (const m of command.matchAll(REPOS_SYNC)) {
    const name = m[1] ?? ""
    const repo = ctx.ops?.repos.find((r) => r.name === name)
    if (!repo) return { vars: { repo: name } }
    if (repo.kind === "url" && !ctx.cloned(repo))
      return { vars: { repo: name }, detail: repo.sizeHint ? `(size_hint: ${repo.sizeHint})` : "" }
  }
  return false
}

/** True, a detail to add to the reason, or values for `{name}` placeholders in it (and a detail). */
type Hit = boolean | string | { vars: Record<string, string>; detail?: string }

/** Whether the rule matches. */
function matches(rule: Rule, ctx: Context, tool: string, kind: Kind, input: Input, cwd: string): Hit {
  if (rule.on !== "any" && rule.on !== kind) return false
  if (rule.when === "interactive" && ctx.unattended) return false
  if (rule.when === "unattended" && !ctx.unattended) return false
  if (rule.when === "sandbox" && !ctx.sandbox) return false
  if (rule.sandboxPass && ctx.sandbox) return false
  if (rule.tool && !rule.tool.test(tool)) return false
  const raw = kind === "shell" ? String(input.command ?? "") : ""
  const command = kind === "shell" ? stripHeredocs(raw) : ""
  if (rule.command && (kind !== "shell" || !rule.command.test(command))) return false
  let where: string[]
  let args: string[] = []
  let workdir: string | null = null
  let written: string[] = []
  let base = cwd
  if (kind === "shell") {
    const wd = input.workdir ?? input.cwd
    base = typeof wd === "string" && wd ? paths.expand(wd, cwd) : cwd
    const sp = shellPaths(command, base)
    args = sp.args
    workdir = sp.dirs.at(-1) ?? base
    where = [...sp.dirs, ...sp.args]
    if (rule.exists !== undefined || rule.check === "foreign-session" || rule.check === "share-flip")
      written = writeTargets(raw, base)
  } else if (kind === "write" || kind === "read") {
    where = targets(input, cwd)
    if (!where.length) {
      if (rule.path || rule.pathRegex || rule.check || rule.exists !== undefined) return false
      where = [cwd]
    }
    written = kind === "write" ? where : []
  } else where = [cwd]
  const pathRegex = rule.pathRegex
  const pathsToMatch = kind === "shell" && rule.exists !== undefined ? written : where
  if (pathRegex && !pathsToMatch.some((p) => pathRegex.test(paths.slashes(p)))) return false
  const patterns = rule.path
  if (patterns) {
    const hit = pathsToMatch.some((p) => {
      const repo = ctx.pathRepo(p)
      const top = repo?.path ?? (paths.isWithin(p, ctx.root) ? ctx.root : null)
      return matchAny(patterns, top ? paths.relPosix(p, top) : basename(p))
    })
    if (!hit) return false
  }
  if (rule.exists !== undefined) {
    const candidates = pathRegex ? pathsToMatch.filter((p) => pathRegex.test(paths.slashes(p))) : pathsToMatch
    if (!candidates.length || candidates.some((p) => existsSync(p)) !== rule.exists) return false
  }
  if (!scopeOk(rule, ctx, where, workdir)) return false
  if (rule.check === "write-verb") return kind === "external" && externalWrite(tool)
  if (rule.check === "code-mode-write") {
    const code = input.code
    if (tool.toLowerCase() !== "execute" || typeof code !== "string") return false
    const hit = codeModeWrite(code)
    return hit ? `(tools.${hit})` : false
  }
  if (rule.check === "protected-paths") {
    if (kind === "write") return where.some((p) => protectedRepo(ctx, p))
    if (kind === "shell") return MODIFYING.test(command) && args.some((p) => protectedRepo(ctx, p))
    return false
  }
  if (rule.check === "foreign-session") {
    if (kind === "write") return where.some((p) => foreignSession(ctx, p))
    if (kind === "shell") return written.some((p) => foreignSession(ctx, p))
    return false
  }
  if (rule.check === "share-flip") {
    if (kind === "write") {
      const added = addedText(input)
      return where.some((p) => shareFlip(p, added))
    }
    if (kind === "shell")
      return /\bshare:[ \t]*(?:true|yes)\b/.test(raw) && written.some((p) => shareFlip(p, "share: true"))
    return false
  }
  if (rule.check === "foreign-checkout") {
    const hit = [...where, ...written].map((p) => ctx.foreignCheckout(p)).find(Boolean)
    return hit ? `(${hit.name}; its standing worktree is wt/${hit.name}/)` : false
  }
  if (rule.check === "uncloned-repo") return kind === "shell" ? unclonedRepo(ctx, command) : false
  if (rule.check === "standing-worktree") {
    const changed = kind === "write" ? where : kind === "shell" ? shellWrites(raw, base) : []
    const repo = changed.map((p) => ctx.standingAt(p)).find(Boolean)
    return repo ? { vars: { repo } } : false
  }
  if (rule.check === "kernel-file") {
    if (kind !== "write" || !ctx.ops?.isOpsRepo) return false
    const kernel = ctx.kernelFiles()
    return where.some((p) => paths.isWithin(p, ctx.root) && kernel.has(paths.relPosix(p, ctx.root)))
  }
  return true
}

/** A rule's reason for a hit: its `{name}` placeholders filled, and the hit's detail added. */
function reasonFor(rule: Rule, hit: Hit): string {
  if (typeof hit === "string") return `${rule.reason} ${hit}`
  if (typeof hit !== "object") return rule.reason
  const filled = rule.reason.replaceAll(/\{(\w+)\}/g, (m, k: string) => hit.vars[k] ?? m)
  return hit.detail ? `${filled} ${hit.detail}` : filled
}

/** The decision for one call. Unknown or malformed input never throws: it is allowed with no rule. */
export function evaluate(ctx: Context, tool: unknown, toolInput: unknown, cwd: string): Decision {
  const name = String(tool ?? "")
  const kind = kindOf(name)
  const input = isMap(toolInput) ? (toolInput as Input) : {}
  let best: Decision = { decision: "allow", reason: "", rule: "" }
  for (const rule of ctx.rules) {
    let hit: Hit = false
    try {
      hit = matches(rule, ctx, name, kind, input, cwd)
    } catch {
      hit = false
    }
    if (hit && RANK[rule.decision] > RANK[best.decision]) {
      best = { decision: rule.decision, reason: reasonFor(rule, hit), rule: rule.id }
      if (best.decision === "deny") break
    }
  }
  if (best.decision === "ask" && ctx.unattended)
    best = {
      decision: "deny",
      reason: ctx.sandbox
        ? `${best.reason} Nobody can confirm it in this sandbox, so it is refused: say what you would do, so the person can.`
        : `${best.reason} Nobody is here to confirm, so it is refused in an unattended run.`,
      rule: best.rule,
    }
  return best
}

export interface PolicyCase {
  tool: string
  command?: string
  path?: string
  code?: string
  cwd: string
  expect: Verdict
  rule?: string
  /** Evaluate as in this kind of run; default: the run `wh policy test` itself is in. */
  mode?: "interactive" | "unattended" | "sandbox"
}

const CASE_MODES = ["interactive", "unattended", "sandbox"]

export interface CaseResult {
  case: PolicyCase
  got: Decision
  ok: boolean
}

/** The cases in policy/tests.yaml: calls, and the decision your rules should give each. */
export function loadCases(root: string): PolicyCase[] {
  const f = join(root, "policy", "tests.yaml")
  if (!existsSync(f)) return []
  const data = parseMap(readFileSync(f, "utf-8"), "policy/tests.yaml")
  const list = data.cases ?? []
  if (!Array.isArray(list)) throw new PolicyError("policy/tests.yaml: cases must be a list")
  return list.map((c, n) => {
    if (!isMap(c)) throw new PolicyError(`policy/tests.yaml: case ${n + 1} must be a mapping`)
    const expect = String(c.expect ?? "")
    if (!["allow", "ask", "deny"].includes(expect))
      throw new PolicyError(`policy/tests.yaml: case ${n + 1}: expect must be allow, ask or deny`)
    const tool = String(
      c.tool ?? (c.code !== undefined ? "execute" : c.command !== undefined ? "bash" : "read"),
    )
    if (c.mode !== undefined && !CASE_MODES.includes(String(c.mode)))
      throw new PolicyError(`policy/tests.yaml: case ${n + 1}: mode must be ${CASE_MODES.join(", ")}`)
    return {
      mode: c.mode === undefined ? undefined : (String(c.mode) as PolicyCase["mode"]),
      tool,
      command: c.command === undefined ? undefined : String(c.command),
      path: c.path === undefined ? undefined : String(c.path),
      code: c.code === undefined ? undefined : String(c.code),
      cwd: paths.expand(String(c.cwd ?? "."), root),
      expect: expect as Verdict,
      rule: c.rule === undefined ? undefined : String(c.rule),
    }
  })
}

/** Run every case in policy/tests.yaml against the rules as they load now. */
export function runCases(root: string, ctx: Context = new Context(root)): CaseResult[] {
  return loadCases(root).map((c) => {
    const input: Input = {}
    if (c.command !== undefined) input.command = c.command
    if (c.path !== undefined) input.filePath = paths.expand(c.path, c.cwd)
    if (c.code !== undefined) input.code = c.code
    const run = c.mode
      ? new Context(root, {
          ops: ctx.ops,
          rules: ctx.rules,
          sandbox: c.mode === "sandbox",
          unattended: c.mode === "unattended",
        })
      : ctx
    const got = evaluate(run, c.tool, input, c.cwd)
    return { case: c, got, ok: got.decision === c.expect && (!c.rule || got.rule === c.rule) }
  })
}

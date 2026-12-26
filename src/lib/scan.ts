// Find credentials and never-mention terms in text. Reports path:line and the kind, never the value.
// A line holding `wheelhouse:allow`, `gitleaks:allow` or `pii:allow` is skipped: a known false positive.

import { readFileSync, statSync } from "node:fs"
import { relPosix } from "./paths.ts"

export const SECRET_PATTERNS: [string, RegExp][] = [
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ["github-token", /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ["gitlab-token", /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ["slack-token", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ["slack-token", /\bxapp-\d-[A-Za-z0-9-]{10,}\b/],
  ["slack-webhook", /hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]{10,}/],
  ["vault-token", /\bhvs\.[A-Za-z0-9_-]{20,}\b/],
  ["grafana-token", /\bgl(?:sa|c)_[A-Za-z0-9+/=_-]{20,}/],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["atlassian-token", /\bATATT[A-Za-z0-9_=-]{20,}/],
  ["circleci-token", /\bCCIPAT_[A-Za-z0-9_]{20,}/],
  ["aws-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["google-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["api-key", /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["azure-sas", /[?&]sig=[A-Za-z0-9%/+]{30,}/],
  [
    "assigned-secret",
    /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b\s*[:=]\s*["']?(?![<[{$])[^\s"'<>]{12,}/i,
  ],
]

// Not an scp-style git remote (git@github.com:owner/repo): a host followed by `:path/`. The lookahead looks past
// the rest of the host too, so backing off to a shorter domain (git@gitlab.corp) does not match either.
const EMAIL = /\b[A-Za-z0-9][A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b(?![\w.-]*:[\w.~-]*\/)/g
const ALLOW_MARK = /\b(?:wheelhouse|gitleaks|pii):allow\b/
/**
 * Domains no real person has (RFC 2606, 6761), asset names that only look like addresses (icon@2x.png), and a
 * package at a version (eslint@8.57.1, parser@8.0.0-alpha.12, casual@1.5.19-2): a real top-level domain is letters
 * (or an IDN's xn--), never digits or a pre-release suffix.
 */
const NOT_AN_ADDRESS =
  /(?:^|\.)(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$|\.(?:test|invalid|localhost|example|local|internal|png|jpe?g|gif|svg|webp|ico|avif)$|\.(?!xn--)[^.]*[^A-Za-z.][^.]*$/

export function looksLikeSecret(value: unknown): boolean {
  const s = String(value)
  return SECRET_PATTERNS.some(([, p]) => p.test(s))
}

export interface ScanOptions {
  neverMention?: readonly string[]
  /** null skips the email check. */
  internalDomains?: readonly string[] | null
  /** More credential shapes (`privacy.secret_patterns`). */
  secretPatterns?: readonly RegExp[]
}

/** The scan options a config gives: never-mention terms, extra secret patterns, and the email check when it is on
 * (team mode, or `privacy.internal_domains` set). `emails: false` leaves the email check out. */
export function optionsFor(
  cfg: { mode?: string; list: (key: string) => string[] } | null,
  opts: { emails?: boolean } = {},
): ScanOptions {
  if (!cfg) return {}
  const domains = cfg.list("privacy.internal_domains")
  const secretPatterns: RegExp[] = []
  for (const p of cfg.list("privacy.secret_patterns"))
    try {
      secretPatterns.push(new RegExp(p))
    } catch {
      // a bad pattern is reported by doctor; the scan goes on without it
    }
  return {
    neverMention: cfg.list("privacy.never_mention"),
    internalDomains: opts.emails !== false && (cfg.mode === "team" || domains.length) ? domains : null,
    secretPatterns,
  }
}

export interface Finding {
  line: number
  kind: string
}

function escape(s: string) {
  return s.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function scanText(text: string, opts: ScanOptions = {}): Finding[] {
  const findings: Finding[] = []
  const terms = (opts.neverMention ?? []).filter(Boolean)
  const termRe = terms.length ? new RegExp(`\\b(?:${terms.map(escape).join("|")})\\b`, "i") : null
  const domains = opts.internalDomains
    ? opts.internalDomains.map((d) => d.toLowerCase().replace(/^@/, ""))
    : null
  const extra = opts.secretPatterns ?? []
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const n = i + 1
    if (ALLOW_MARK.test(line)) continue
    let found = SECRET_PATTERNS.find(([, p]) => p.test(line))?.[0]
    if (!found && extra.some((p) => p.test(line))) found = "secret pattern (privacy.secret_patterns)"
    if (found) findings.push({ line: n, kind: found })
    if (termRe?.test(line)) findings.push({ line: n, kind: "never-mention term" })
    if (domains) {
      for (const m of line.matchAll(EMAIL)) {
        const domain = (m[1] ?? "").toLowerCase()
        const internal = domains.some((d) => domain === d || domain.endsWith(`.${d}`))
        if (!internal && !NOT_AN_ADDRESS.test(domain)) {
          findings.push({ line: n, kind: "email address outside internal domains" })
          break
        }
      }
    }
  }
  return findings
}

const globally = (p: RegExp) => new RegExp(p.source, p.flags.includes("g") ? p.flags : `${p.flags}g`)

/**
 * Text with what the scan would flag replaced, line by line, so it can be kept or passed on: a credential becomes
 * `<removed kind>`, a never-mention term `[redacted]`, an address outside the internal domains `<email>` (when the
 * email check is on). A line holding an allow mark is left as it is. Returns the text and how many replacements.
 */
export function redactText(text: string, opts: ScanOptions = {}): { text: string; count: number } {
  let count = 0
  const sub = (s: string, re: RegExp, by: string | ((m: string, ...g: string[]) => string)) =>
    s.replaceAll(globally(re), (...args: string[]) => {
      const out = typeof by === "string" ? by : by(...(args as [string, ...string[]]))
      if (out !== args[0]) count++
      return out
    })
  const terms = (opts.neverMention ?? []).filter(Boolean)
  const termRe = terms.length ? new RegExp(`\\b(?:${terms.map(escape).join("|")})\\b`, "i") : null
  const domains = opts.internalDomains
    ? opts.internalDomains.map((d) => d.toLowerCase().replace(/^@/, ""))
    : null
  const lines = text.split("\n").map((line) => {
    if (ALLOW_MARK.test(line)) return line
    let s = line
    for (const [kind, p] of SECRET_PATTERNS) s = sub(s, p, `<removed ${kind}>`)
    for (const p of opts.secretPatterns ?? []) s = sub(s, p, "<removed secret>")
    if (termRe) s = sub(s, termRe, "[redacted]")
    if (domains)
      s = sub(s, EMAIL, (m, domain = "") => {
        const d = domain.toLowerCase()
        const internal = domains.some((x) => d === x || d.endsWith(`.${x}`))
        return internal || NOT_AN_ADDRESS.test(d) ? m : "<email>"
      })
    return s
  })
  return { text: lines.join("\n"), count }
}

export interface FileFinding extends Finding {
  file: string
}

/** Findings in text files; a file over 5 MB is a finding of its own. */
export function scanFiles(files: readonly string[], base: string, opts: ScanOptions = {}): FileFinding[] {
  const out: FileFinding[] = []
  for (const f of files) {
    let st
    try {
      st = statSync(f)
    } catch {
      continue
    }
    if (!st.isFile()) continue
    const rel = relPosix(f, base)
    if (st.size > 5 * 1024 * 1024) {
      out.push({ file: rel, line: 0, kind: "file over 5 MB" })
      continue
    }
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(f))
    } catch {
      continue
    }
    for (const x of scanText(text, opts)) out.push({ file: rel, ...x })
  }
  return out
}

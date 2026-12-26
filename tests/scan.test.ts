import { expect, test } from "bun:test"
import { join } from "node:path"
import { looksLikeSecret, optionsFor, scanFiles, scanText } from "../src/lib/scan.ts"
import { useTmp, write } from "./helpers.ts"

const tmp = useTmp()

test("secrets", () => {
  expect(scanText(`token ghp_${"a".repeat(36)}`)).toEqual([{ line: 1, kind: "github-token" }])
  expect(scanText("-----BEGIN OPENSSH PRIVATE KEY-----")).toEqual([{ line: 1, kind: "private-key" }])
  expect(scanText("password = hunter2hunter2hunter2")).toEqual([{ line: 1, kind: "assigned-secret" }])
  expect(scanText("password: <redacted>")).toEqual([])
  expect(scanText("plain text about passwords")).toEqual([])
})

test("never-mention terms and emails", () => {
  const text = "Met with Acme Corp.\nmail me@elsewhere.org and you@corp.io and bot@users.noreply.github.com"
  expect(scanText(text, { neverMention: ["acme corp"], internalDomains: ["corp.io"] })).toEqual([
    { line: 1, kind: "never-mention term" },
    { line: 2, kind: "email address outside internal domains" },
  ])
  expect(scanText(text)).toEqual([])
})

test("more credential shapes, extra patterns, allow markers", () => {
  expect(scanText(`VAULT_TOKEN=hvs.${"a".repeat(24)}`)[0]?.kind).toBe("vault-token")
  expect(scanText(`https://hooks.slack.com/services/T0ABC/B0DEF/${"x".repeat(24)}`)[0]?.kind).toBe(
    "slack-webhook",
  )
  expect(scanText(`glsa_${"a".repeat(32)}`)[0]?.kind).toBe("grafana-token")
  expect(scanText(`npm_${"a".repeat(36)}`)[0]?.kind).toBe("npm-token")
  expect(scanText(`ATATT${"a".repeat(30)}`)[0]?.kind).toBe("atlassian-token")
  expect(scanText(`xapp-1-${"A".repeat(20)}`)[0]?.kind).toBe("slack-token")
  expect(
    scanText("acme_live_0123456789abcdef", { secretPatterns: [/\bacme_live_[0-9a-f]{16}\b/] })[0]?.kind,
  ).toContain("privacy.secret_patterns")
  expect(scanText(`fixture ghp_${"a".repeat(36)} # wheelhouse:allow`)).toEqual([])
  expect(scanText(`fixture ghp_${"a".repeat(36)} # gitleaks:allow`)).toEqual([])
})

test("addresses no person has are not emails", () => {
  const opts = { internalDomains: ["corp.io"] }
  for (const ok of [
    "a@example.com",
    "b@sub.example.org",
    "c@host.test",
    "d@x.invalid",
    "icon@2x.png",
    "e@box.local",
    // a package at a version: npm, pip and gem specs, audits' findings tables
    "P1,eslint@8.57.1,True",
    "@typescript-eslint/parser@8.0.0-alpha.12",
    "upgrade react@18.2.0 to react-dom@19.1.0",
    "casual-browserify@1.5.19-2",
    "next@15.0.0-rc1",
    // an scp-style git remote
    "clones git@github.com:acme/devbase with the job's SSH key",
    "git clone git@gitlab.acme.co.uk:team/repo.git",
  ])
    expect(scanText(ok, opts)).toEqual([])
  expect(scanText("real@elsewhere.org", opts)).toHaveLength(1)
  expect(scanText("dana@mail2.corp9.io", opts)).toHaveLength(1)
  expect(scanText("li@163.com", opts)).toHaveLength(1)
  expect(scanText("ana@xn--80ak6aa92e.xn--p1ai", opts)).toHaveLength(1)
  expect(scanText("write to real@elsewhere.org: see docs/setup.md", opts)).toHaveLength(1)
})

test("optionsFor reads the config, with emails only when they are checked", () => {
  const cfg = (mode: string, lists: Record<string, string[]>) => ({
    mode,
    list: (k: string) => lists[k] ?? [],
  })
  expect(optionsFor(cfg("solo", {})).internalDomains).toBeNull()
  expect(optionsFor(cfg("team", {})).internalDomains).toEqual([])
  expect(optionsFor(cfg("solo", { "privacy.internal_domains": ["corp.io"] })).internalDomains).toEqual([
    "corp.io",
  ])
  expect(optionsFor(cfg("team", {}), { emails: false }).internalDomains).toBeNull()
  expect(
    optionsFor(cfg("solo", { "privacy.secret_patterns": ["ok_[0-9]+", "("] })).secretPatterns,
  ).toHaveLength(1)
})

test("looksLikeSecret", () => {
  expect(looksLikeSecret("xoxb-1234567890-abcdef")).toBe(true)
  expect(looksLikeSecret("https://example.com")).toBe(false)
})

test("scanFiles reports relative paths and big files", () => {
  write(join(tmp.dir, "a", "x.md"), `ok\nkey AKIA${"A".repeat(16)}\n`)
  write(join(tmp.dir, "big.txt"), "x".repeat(5 * 1024 * 1024 + 1))
  const found = scanFiles(
    [join(tmp.dir, "a", "x.md"), join(tmp.dir, "big.txt"), join(tmp.dir, "missing")],
    tmp.dir,
  )
  expect(found).toEqual([
    { file: "a/x.md", line: 2, kind: "aws-key" },
    { file: "big.txt", line: 0, kind: "file over 5 MB" },
  ])
})

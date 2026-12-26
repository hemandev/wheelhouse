import { expect, test } from "bun:test"
import { join } from "node:path"
import * as git from "../src/lib/git.ts"
import { which } from "../src/lib/paths.ts"
import { useTmp } from "./helpers.ts"

const tmp = useTmp()

test("needsAuth tells a missing login from other failures", () => {
  expect(
    git.needsAuth("fatal: could not read Username for 'https://github.com': terminal prompts disabled"),
  ).toBe(true)
  expect(git.needsAuth("remote: Invalid username or password.\nfatal: Authentication failed for 'x'")).toBe(
    true,
  )
  expect(git.needsAuth("git@github.com: Permission denied (publickey).")).toBe(true)
  expect(git.needsAuth("fatal: repository '/nope' does not exist")).toBe(false)
  expect(git.needsAuth("fatal: unable to access 'https://x/': Could not resolve host: x")).toBe(false)
})

test("ghCredentialArgs only for https GitHub URLs, and only with gh installed", () => {
  const args = git.ghCredentialArgs("https://github.com/someone/private-template.git")
  if (which("gh"))
    expect(args).toEqual(["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"])
  else expect(args).toBeNull()
  expect(git.ghCredentialArgs("git@github.com:someone/repo.git")).toBeNull()
  expect(git.ghCredentialArgs("https://gitlab.com/someone/repo.git")).toBeNull()
  expect(git.ghCredentialArgs("/some/local/path")).toBeNull()
})

test("authHint says how to log in, without credentials in the URL", () => {
  const hint = git.authHint("https://user:secret@github.com/someone/repo.git")
  expect(hint).toContain("https://github.com/someone/repo.git")
  expect(hint).not.toContain("secret")
  expect(hint).toContain("gh auth login")
})

test("remote: other failures keep git's own message", async () => {
  const missing = join(tmp.dir, "no-such-repo")
  expect(git.remote(["ls-remote", missing], tmp.dir, missing)).rejects.toThrow("git ls-remote")
  const r = await git.remote(["ls-remote", missing], tmp.dir, missing, { check: false })
  expect(r.code).not.toBe(0)
})

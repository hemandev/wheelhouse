// Secrets a user stores once for the skills of an ops repo: one YAML file outside every repo, in the per-user
// state folder, mode 600. `wh secret store` writes it (never from an argument, so a value never lands in a
// shell history or a process list); scripts read it with `read`, which holds the file to the same standard as
// the loader holds config.local.yaml: a regular file of your own that nobody else can write.
//
// The guard denies reading it from a session (policy/kernel.yaml, credential-files-read); the value goes to a
// tool, not to the agent.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import * as paths from "./paths.ts"
import { parseMap, stringify } from "./yaml.ts"
import type { YamlMap } from "./yaml.ts"

export class CredsError extends Error {
  override name = "CredsError"
}

export interface SecretCheck {
  ok: boolean
  /** Why not, in one line safe to show (never the value). */
  why: string
}

/** The secrets file: <state folder>/secrets.yaml, one `name: value` per secret. */
export function file(): string {
  return join(paths.stateDir(), "secrets.yaml")
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/i

function checkFile(path: string): SecretCheck {
  let st
  try {
    st = lstatSync(path)
  } catch {
    return { ok: false, why: "not stored yet" }
  }
  if (!st.isFile()) return { ok: false, why: "not a regular file; recreate it" }
  // Windows stat reports every file as mode 666: the owner/permission bits carry no meaning there.
  if (process.platform !== "win32") {
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined
    if (uid !== undefined && st.uid !== uid) return { ok: false, why: "the file belongs to someone else" }
    // eslint-disable-next-line no-bitwise -- file permission bits, not a boolean operator
    if ((st.mode & 0o037) !== 0)
      return { ok: false, why: `others can read or write it (mode ${st.mode.toString(8)}); chmod 600 it` }
  }
  return { ok: true, why: "" }
}

/** Whether a secret exists and its file is safe to read. Says why, never the value. */
export function check(name: string): SecretCheck {
  if (!NAME.test(name)) return { ok: false, why: "a name is letters, digits and dashes" }
  const path = file()
  const safe = checkFile(path)
  if (!safe.ok) return safe
  try {
    parseMap(readFileSync(path, "utf-8"), path)
  } catch {
    return { ok: false, why: "the file does not parse; fix or remove it" }
  }
  return { ok: name in map(), why: "" }
}

/** One secret's value, or null when it is not stored or its file cannot be trusted. Never prints. */
export function read(name: string): string | null {
  const safe = check(name)
  return safe.ok ? String(map()[name] ?? "") || null : null
}

/** The stored names, with when each was last written. Values are never included. */
export function names(): { name: string; at: string }[] {
  const path = file()
  if (!checkFile(path).ok) return []
  return Object.keys(map())
    .toSorted()
    .map((name) => ({ name, at: new Date(statSync(path).mtimeMs).toISOString().slice(0, 10) }))
}

/** Store one secret: merged into the file, written once at mode 600 (atomic: a temp file, then renamed). */
export function store(name: string, value: string) {
  if (!NAME.test(name)) throw new CredsError("a secret's name is letters, digits and dashes (no paths)")
  const trimmed = value.trim()
  if (!trimmed) throw new CredsError("the value is empty; nothing stored")
  // A token the scan would refuse anywhere else is exactly what lands here, but a value that is only
  // whitespace-padded or a one-character typo should not silently replace a good one.
  const path = file()
  const data: YamlMap = checkFile(path).ok ? map() : {}
  data[name] = trimmed
  mkdirSync(paths.stateDir(), { recursive: true })
  const tmp = join(paths.stateDir(), `.secrets.${process.pid}.yaml`)
  writeFileSync(tmp, stringify(data))
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

function map(): YamlMap {
  const path = file()
  if (!existsSync(path)) return {}
  try {
    return parseMap(readFileSync(path, "utf-8"), path)
  } catch {
    // a broken or unsafe file reads as empty; check() says what is wrong with it
    return {}
  }
}

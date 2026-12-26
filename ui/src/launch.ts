// Starting other programs from the UI: hand the terminal over and take it back, or start a GUI app detached.

import type { CliRenderer } from "@opentui/core"

/** Suspend the renderer, run `cmd` with the terminal, resume. Returns an error message, or null. */
export async function runInteractive(
  renderer: CliRenderer,
  cmd: string[],
  cwd: string,
): Promise<string | null> {
  await renderer.suspend()
  try {
    const r = Bun.spawnSync(cmd, {
      cwd,
      env: process.env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
    return r.exitCode == null ? `${cmd[0]} did not finish (${r.signalCode ?? "killed"})` : null
  } catch (error) {
    return `could not start ${cmd[0]}: ${(error as Error).message}`
  } finally {
    await renderer.resume()
  }
}

export function runDetached(cmd: string[], cwd: string): string | null {
  try {
    const proc = Bun.spawn(cmd, {
      cwd,
      env: process.env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    proc.unref()
    return null
  } catch (error) {
    return `could not start ${cmd[0]}: ${(error as Error).message}`
  }
}

/** Put text on the clipboard through `cmd`; an error message, or null when it worked. */
export function runCopy(cmd: string[], text: string): string | null {
  try {
    const r = Bun.spawnSync(cmd, { env: process.env, stdin: new Blob([text]), stdout: "ignore" })
    return r.exitCode === 0 ? null : `${cmd[0]} exited with code ${r.exitCode ?? "?"}`
  } catch (error) {
    return `could not start ${cmd[0]}: ${(error as Error).message}`
  }
}

// Entry point of `wh ui`. The kernel CLI starts it with WHEELHOUSE_ROOT, WHEELHOUSE_BUN and, for `--pick`,
// WHEELHOUSE_PICK_FILE set.

import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import { App } from "./app.tsx"
import type { Runner } from "./app.tsx"
import { whLoader } from "./data.ts"
import { runCopy, runDetached, runInteractive } from "./launch.ts"

const root = process.env.WHEELHOUSE_ROOT
if (!root) {
  console.error("WHEELHOUSE_ROOT is not set: start the UI with `wh ui`")
  process.exit(2)
}
const bun = process.env.WHEELHOUSE_BUN || process.execPath
const pickFile = process.env.WHEELHOUSE_PICK_FILE || ""
const refreshSeconds = Number(process.env.WHEELHOUSE_REFRESH_SECONDS) || 3

let exitCode = 0
const renderer = await createCliRenderer({
  useMouse: false,
  onDestroy: async () => {
    await renderer.closed.catch(() => null)
    process.exit(exitCode)
  },
})

const runner: Runner = {
  interactive: (cmd, cwd) => runInteractive(renderer, cmd, cwd),
  detached: runDetached,
  copy: runCopy,
  pick: (path) => writeFileSync(pickFile, `${path}\n`),
  quit: (code) => {
    exitCode = code
    renderer.destroy()
  },
}

try {
  await render(
    () => (
      <App
        loader={whLoader(bun, root)}
        runner={runner}
        refreshSeconds={refreshSeconds}
        watchDir={join(root, "records")}
        ctx={{
          platform: process.platform,
          env: process.env,
          has: (bin) => Bun.which(bin) != null,
          root,
          pick: Boolean(pickFile),
          wh: [bun, join(root, "src", "cli.ts")],
          editor: process.env.WHEELHOUSE_EDITOR || undefined,
          editorMode: process.env.WHEELHOUSE_EDITOR_MODE || undefined,
        }}
      />
    ),
    renderer,
  )
} catch (error) {
  exitCode = 1
  console.error(error)
  renderer.destroy()
}

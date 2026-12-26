// Which program a key starts for the selected item, per platform. Pure: the caller passes the platform, the
// environment and a PATH lookup, and runs the result.

import { dirname } from "node:path"
import type { Item } from "./rows.ts"
import type { Pane } from "./types.ts"

export interface Context {
  platform: NodeJS.Platform
  env: Record<string, string | undefined>
  /** Whether a program is on PATH. */
  has: (bin: string) => boolean
  root: string
  /** Set with `wh ui --pick`: enter on a checkout or record prints its folder and exits. */
  pick: boolean
  /** MANUAL.md, for `e` on the Home pane. */
  manual?: string
  /** How to run `wh` (bun and the CLI), for actions that call it. */
  wh?: string[]
  /** `ui.editor`: the editor command line `e` runs; wins over $VISUAL and $EDITOR. */
  editor?: string
  /** `ui.editor_mode`: run the editor in the terminal, start it detached (gui), or tell by its name (auto). */
  editorMode?: string
}

export type Launch =
  /** Hand the terminal to the program and wait for it. */
  | { type: "interactive"; cmd: string[]; cwd: string; note?: string }
  /** Start the program in the background (GUI openers). */
  | { type: "detached"; cmd: string[]; cwd: string }
  /** Copy text through the platform's clipboard program. */
  | { type: "copied"; cmd: string[]; text: string; note: string }
  | { type: "pick"; path: string }
  | { type: "message"; text: string }
  | { type: "none" }

export type ActionKey = "enter" | "e" | "g" | "s" | "o" | "c" | "x" | "y" | "a" | "p" | "K" | "E" | "R"

/** Split a command line such as `code --wait` or `"/Applications/My Editor" -w` into words. */
export function splitCommand(line: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (const m of line.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3] ?? "")
  return out
}

/** The OS default app for a file or folder. */
export function openerCommand(target: string, platform: NodeJS.Platform): string[] {
  if (platform === "darwin") return ["open", target]
  if (platform === "win32") return ["cmd", "/c", "start", "", target]
  return ["xdg-open", target]
}

export function fileManagerCommand(dir: string, platform: NodeJS.Platform): string[] {
  if (platform === "darwin") return ["open", dir]
  if (platform === "win32") return ["explorer", dir]
  return ["xdg-open", dir]
}

export function shellCommand(platform: NodeJS.Platform, env: Context["env"]): string[] {
  if (platform === "win32") return [env.COMSPEC || "cmd.exe"]
  return [env.SHELL || "/bin/sh"]
}

/** Editors with their own window: started detached, so the dashboard stays on screen. */
const GUI_EDITORS = new Set([
  "zed",
  "zeditor",
  "code",
  "code-insiders",
  "codium",
  "cursor",
  "windsurf",
  "subl",
  "sublime_text",
  "idea",
  "webstorm",
  "goland",
  "pycharm",
  "rubymine",
  "clion",
  "rider",
  "phpstorm",
  "fleet",
  "mate",
  "bbedit",
  "gvim",
  "mvim",
  "neovide",
  "gedit",
  "kate",
  "notepad++",
  "open",
  "xdg-open",
])

/** Whether a command line starts a GUI editor (by its program's name, without folder or .exe/.cmd). */
export function isGuiEditor(cmd: string[]): boolean {
  const name = (cmd[0] ?? "")
    .split(/[\\/]/)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "")
  return GUI_EDITORS.has(name ?? "")
}

/**
 * `ui.editor`, else $VISUAL, else $EDITOR; else the OS default app, in the background. `ui.editor_mode` says
 * how the editor runs: in the terminal (the dashboard waits for it), detached (gui), or by its name (auto, the
 * default: known GUI editors detached, everything else in the terminal).
 */
export function editorLaunch(
  target: string,
  ctx: Pick<Context, "platform" | "env" | "editor" | "editorMode">,
  cwd: string,
): Launch {
  const editor = (ctx.editor || ctx.env.VISUAL || ctx.env.EDITOR || "").trim()
  if (!editor) return { type: "detached", cmd: openerCommand(target, ctx.platform), cwd }
  const cmd = [...splitCommand(editor), target]
  const mode = ctx.editorMode === "terminal" || ctx.editorMode === "gui" ? ctx.editorMode : "auto"
  const gui = mode === "gui" || (mode === "auto" && isGuiEditor(cmd))
  return gui ? { type: "detached", cmd, cwd } : { type: "interactive", cmd, cwd }
}

export function shellLaunch(dir: string, ctx: Context): Launch {
  return { type: "interactive", cmd: shellCommand(ctx.platform, ctx.env), cwd: dir }
}

export function lazygitLaunch(dir: string, ctx: Context): Launch {
  if (ctx.has("lazygit")) return { type: "interactive", cmd: ["lazygit"], cwd: dir }
  return {
    type: "interactive",
    cmd: shellCommand(ctx.platform, ctx.env),
    cwd: dir,
    note: "lazygit is not on PATH: opened a shell instead",
  }
}

export function agentLaunch(slug: string, ctx: Context): Launch {
  if (!ctx.has("opencode"))
    return {
      type: "message",
      text: `opencode is not on PATH: start your agent here and say "continue ${slug}"`,
    }
  return { type: "interactive", cmd: ["opencode", "--prompt", `continue ${slug}`], cwd: ctx.root }
}

export function actionFor(pane: Pane, key: ActionKey, item: Item | undefined, ctx: Context): Launch {
  const root = ctx.root
  if (pane === "home") {
    if (key === "e") return ctx.manual ? editorLaunch(ctx.manual, ctx, root) : { type: "none" }
    if (key === "g") return lazygitLaunch(root, ctx)
    if (key === "s") return shellLaunch(root, ctx)
    if (key === "o") return { type: "detached", cmd: fileManagerCommand(root, ctx.platform), cwd: root }
    return { type: "none" }
  }
  if (!item) return key === "enter" ? { type: "none" } : { type: "message", text: "nothing selected" }
  if (item.absent && ["enter", "e", "g", "s", "o"].includes(key))
    return { type: "message", text: item.absent }
  const dir = item.dir ?? root

  if (key === "enter" && ctx.pick && item.pick && (pane === "repos" || pane === "records"))
    return { type: "pick", path: item.pick }

  if (key === "enter") {
    if (pane === "repos") return lazygitLaunch(dir, ctx)
    if (item.file) return editorLaunch(item.file, ctx, dirname(item.file))
    if (pane === "signals")
      return { type: "message", text: "a signal has no file to open: the preview shows it" }
    if (item.kind === "registry" || item.kind === "duplicate")
      return { type: "message", text: "see wh skills (sync installs registry skills)" }
    return { type: "none" }
  }
  if (key === "e") {
    if (pane === "repos") return editorLaunch(dir, ctx, dir)
    if (item.file) return editorLaunch(item.file, ctx, dirname(item.file))
    return { type: "message", text: "nothing to edit here" }
  }
  if (key === "g") return lazygitLaunch(pane === "repos" ? dir : root, ctx)
  if (key === "s") return shellLaunch(dir, ctx)
  if (key === "o") return { type: "detached", cmd: fileManagerCommand(dir, ctx.platform), cwd: dir }
  if (key === "x") {
    if (pane !== "repos" || !item.removable)
      return {
        type: "message",
        text: "x removes a url: repo's worktree (Repos pane); path: repos are never removed",
      }
    if (!ctx.wh) return { type: "message", text: `run: wh wt rm ${item.removable}` }
    return {
      type: "interactive",
      cmd: [...ctx.wh, "wt", "rm", item.removable],
      cwd: ctx.root,
      note: `wh wt rm ${item.removable}: removed worktrees wait in the trash for 30 days (wh wt restore)`,
    }
  }
  if (key === "E" || key === "R") {
    if (pane !== "records" || !item.recipe || !item.slug)
      return { type: "message", text: "E and R work on a recipe (Records pane)" }
    if (!ctx.wh)
      return {
        type: "message",
        text: `run: wh recipe ${key === "R" ? "run" : item.recipe.enabled ? "disable" : "enable"} ${item.slug}`,
      }
    if (key === "R")
      return {
        type: "interactive",
        cmd: [...ctx.wh, "recipe", "run", item.slug],
        cwd: ctx.root,
        note: `wh recipe run ${item.slug}: one run now, with you watching`,
      }
    const verb = item.recipe.enabled ? "disable" : "enable"
    return {
      type: "interactive",
      cmd: [...ctx.wh, "recipe", verb, item.slug],
      cwd: ctx.root,
      note: `wh recipe ${verb} ${item.slug}: ${verb === "disable" ? "off on this machine; the record is untouched" : "fires when its schedule hits and its test still matches"}`,
    }
  }
  if (pane === "records" && item.slug) return agentLaunch(item.slug, ctx)
  return { type: "message", text: "c starts an agent on a record (Records pane)" }
}

/** The program that puts text on the clipboard, per platform; null when there is none. */
export function clipboardCommand(ctx: Pick<Context, "platform" | "env" | "has">): string[] | null {
  if (ctx.platform === "darwin") return ctx.has("pbcopy") ? ["pbcopy"] : null
  if (ctx.platform === "win32") return ["cmd", "/c", "clip"]
  if (ctx.has("wl-copy")) return ["wl-copy"]
  if (ctx.has("xclip")) return ["xclip", "-selection", "clipboard"]
  if (ctx.has("xsel")) return ["xsel", "--clipboard", "--input"]
  return null
}

/** What `y` puts on the clipboard for records: an agent prompt covering each of them. */
export function recordsPrompt(slugs: string[]): string {
  return [
    `Work these records: ${slugs.join(", ")}.`,
    "For each, read its main file and latest Hand-off, tell me its state and the next step, then act on my word:",
    "close (draft the Outcome or Conclusion from its Plan, pull requests and Hand-offs first, and show me),",
    "park (paused), archive, or keep. Nothing is closed without my say-so.",
  ].join(" ")
}

const NO_CLIPBOARD = "no clipboard program: pbcopy (macOS), wl-copy or xclip or xsel (Linux), clip (Windows)"

const many = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`
export { many }

/**
 * What a batch key does with the marked rows (or the selected one when nothing is marked). These keys compose
 * and run existing `wh` commands; closing a record is deliberately not among them — `y` hands that to an agent
 * prompt so the close-out text gets drafted. Returns null for a key that is not a batch key on this pane.
 */
export function batchFor(pane: Pane, key: ActionKey, items: Item[], ctx: Context): Launch | null {
  if (pane === "records") {
    const slugs = items.map((i) => i.slug).filter((s): s is string => Boolean(s))
    if (!slugs.length) return { type: "message", text: "nothing selected" }
    if (key === "y") {
      const cmd = clipboardCommand(ctx)
      if (!cmd) return { type: "message", text: NO_CLIPBOARD }
      return {
        type: "copied",
        cmd,
        text: recordsPrompt(slugs),
        note: `prompt for ${many(slugs.length, "record")} copied: paste it into your agent`,
      }
    }
    if (!ctx.wh) return { type: "message", text: `run: wh record status ${slugs.join(" ")} <status>` }
    const wh = ctx.wh
    if (key === "a")
      return {
        type: "interactive",
        cmd: [...wh, "record", "status", ...slugs, "archived", "--note", "archived in wh ui"],
        cwd: ctx.root,
        note: `${many(slugs.length, "record")} archived; wh record status <slug> open undoes one`,
      }
    if (key === "p")
      return {
        type: "interactive",
        cmd: [...wh, "record", "status", ...slugs, "paused"],
        cwd: ctx.root,
        note: `${many(slugs.length, "record")} parked`,
      }
    if (key === "K")
      return {
        type: "interactive",
        cmd: [...wh, "record", "snooze", ...slugs, "14"],
        cwd: ctx.root,
        note: `${many(slugs.length, "record")} kept 14 days: out of tidy and automatic changes`,
      }
    return null
  }
  if (pane === "repos") {
    if (key === "x") {
      const ids = items.map((i) => i.removable).filter((x): x is string => Boolean(x))
      if (!ids.length)
        return {
          type: "message",
          text: "x removes url: repo worktrees (to the trash); the marked rows have none",
        }
      if (!ctx.wh) return { type: "message", text: `run: wh wt rm ${ids.join(" ")}` }
      return {
        type: "interactive",
        cmd: [...ctx.wh, "wt", "rm", ...ids],
        cwd: ctx.root,
        note: "wh wt rm: removed worktrees wait in the trash for 30 days (wh wt restore)",
      }
    }
    if (key === "y") {
      const cmd = clipboardCommand(ctx)
      const folders = items.map((i) => i.dir).filter((x): x is string => Boolean(x))
      if (!folders.length) return { type: "message", text: "nothing selected" }
      if (!cmd) return { type: "message", text: NO_CLIPBOARD }
      return {
        type: "copied",
        cmd,
        text: folders.join("\n"),
        note: `${many(folders.length, "folder")} copied`,
      }
    }
    return null
  }
  return null
}

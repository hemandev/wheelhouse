// `setup`: get the site published. github-pages writes the deploy workflow onto the records branch; static only
// says how to build and where the folder ends up.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { loadConfig } from "../config.ts"
import { SiteError } from "../util.ts"

export const WORKFLOW = join(import.meta.dir, "..", "..", "templates", "github-pages.yml")
export const WORKFLOW_TARGET = join("records", ".github", "workflows", "wheelhouse-site.yml")

/** The deploy workflow for a records branch of another name (`records.branch`). */
export function workflowFor(template: string, branch: string): string {
  if (branch === "records") return template
  return template
    .replaceAll("branches: [records]", `branches: [${branch}]`)
    .replaceAll("ref: records", `ref: ${branch}`)
}

export function setupSite(root: string, host: "github-pages" | "static"): string {
  if (!existsSync(join(root, "records")))
    throw new SiteError(`no records/ folder in ${root} (is --root the ops repo?)`)
  const cli = relative(process.cwd(), join(import.meta.dir, "..", "cli.ts")) || "site/src/cli.ts"
  if (host === "static") {
    return `To publish on any static host:

  bun ${cli} build --root ${root} --out ${join(root, ".cache", "site")}

then upload that folder (Netlify, Cloudflare Pages, S3, nginx, an intranet share). Links are relative, so it
works under any path and from file://. Pass --base /<path>/ if the host serves 404.html, so its links work too.

Only records with share: true are included. The site is as private as the host: put it behind access control
if the records should not be public.`
  }
  const target = join(root, WORKFLOW_TARGET)
  const branch = loadConfig(root).recordsBranch
  const text = workflowFor(readFileSync(WORKFLOW, "utf-8"), branch)
  const had = existsSync(target)
  const same = had && readFileSync(target, "utf-8") === text
  if (!same) {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  return `${same ? "Up to date" : had ? "Updated" : "Wrote"} ${target}

Then, once:
  1. Commit the workflow on the records branch and push it (from records/: git add .github && git commit && git push).
  2. On GitHub: Settings → Pages → Build and deployment → Source: GitHub Actions.
  3. Settings → Environments → github-pages → Deployment branches and tags: add "${branch}" (by default only the
     default branch may deploy to Pages).
  4. The default branch must hold site/ and its bun.lock (the kernel); the workflow checks it out to build.

Every push to ${branch} then rebuilds the site. Run it by hand from the Actions tab (workflow_dispatch).

Privacy: a GitHub Pages site is public on the internet, even for a private repository, unless the
organisation is on GitHub Enterprise Cloud and the site's visibility is set to private. Only records with
share: true are published. If shared records must stay internal, use --host static with a host that has
access control, or preview locally with the serve command.`
}

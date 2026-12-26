// A small ops repo with records of every kind, shared and private, for the tests (and for looking at the site).

import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

export const NOW = new Date(2026, 10, 14, 12, 0, 0)
export const EXAMPLES = join(import.meta.dir, "..", "..", ".agents", "skills", "report", "examples")

function put(root: string, path: string, text: string) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

const front = (meta: Record<string, unknown>) =>
  `---\n${Object.entries(meta)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n")}\n---\n\n`

function session(n: number, angle: string, date: string, author: string, body: string, next: string) {
  return `${front({ session: n, angle, date, author })}# Session ${String(n).padStart(2, "0")}: ${angle}

## Asked

${body}

## Checked and found

- Looked at the logs: see [the excerpt](../evidence/excerpt.log).

## Hand-off

Next: ${next}

Only on this machine: none
`
}

export function makeFixture(
  root: string,
  opts: { withReport?: boolean; bigEvidence?: boolean; withKinds?: boolean } = {},
) {
  put(root, "ops.yaml", "name: homelab-ops\nmode: solo\n")
  put(
    root,
    "config.yaml",
    `site:\n  title: Homelab ops\n  description: What we are looking into and changing on the home server.\n  issue_url: https://example.com/tracker/browse${
      opts.withKinds
        ? "\n  kinds:\n    - name: digest\n      folder: digests\n      main: digest.md\n      label: Digest\n      plural: Digests\n      series: true\n      facets: [on_call]\n    - name: audit\n      folder: audits\n      main: audit.md\n      label: Audit\n      plural: Audits\n      per: repo\n      facets: [severity]"
        : ""
    }\nrecords:\n  dormant_after_days: 14\n`,
  )
  put(root, "config.local.yaml", "site:\n  repo_url: https://example.com/homelab-ops/\n")

  const inv = "records/investigations/2026-11-10-backup-fails"
  put(
    root,
    `${inv}/investigation.md`,
    `${front({ title: "Nightly backup fails", status: "open", date: "2026-11-10", author: "Sam Rivera", authors: ["Sam Rivera", "Alex Chen"], issue: "OPS-41", summary: "restic exits 1 around 03:10 two nights in three" })}# Nightly backup fails

## Context

The nightly backup failed on 3, 7 and 9 November.

## Where it stands

The NAS mount was stale at 03:00; see [session 02](sessions/02-sam-rivera-check-the-mount.md) and the
[plan to fix it](../../workstreams/2026-11-12-mount-check/plan.md); the mount check [design](mount-check-design.md) says how it should fail, and the [timeline](evidence/notes/timeline.md) has the night.

<details>
<summary>Restic version</summary>

restic 0.17.1
</details>

| Night | Result |
| --- | --- |
| 3 Nov | failed |
| 4 Nov | ok |

- [x] read the logs
- [ ] add a mount check

## Conclusion

Written when the user says to consolidate: the cause, the evidence, what fixes it, what is still open.
`,
  )
  put(
    root,
    `${inv}/sessions/01-sam-rivera-start.md`,
    session(1, "start", "2026-11-10", "Sam Rivera", "Why does the backup fail?", "read the restic logs"),
  )
  put(
    root,
    `${inv}/sessions/02-sam-rivera-check-the-mount.md`,
    session(
      2,
      "check the mount",
      "2026-11-13",
      "Sam Rivera",
      "Is the NAS mount the cause? The automounter flaps every night.\n\n```sh\nmount | grep codeblockonly\n```",
      "add a mount check before the job",
    ),
  )
  put(root, `${inv}/evidence/excerpt.log`, "03:10:02 restic: unable to open repository: stale file handle\n")
  put(
    root,
    `${inv}/evidence/notes/timeline.md`,
    "# Timeline\n\n- 03:00 mount goes stale ([log](../excerpt.log))\n",
  )
  if (opts.bigEvidence)
    writeFileSync(join(root, `${inv}/evidence/huge.bin`), new Uint8Array(5 * 1024 * 1024 + 10))

  const ws = "records/workstreams/2026-11-12-mount-check"
  put(
    root,
    `${ws}/plan.md`,
    `${front({ title: "Check the NAS mount before backing up", status: "open", date: "2026-11-12", author: "Alex Chen", investigations: ["investigations/2026-11-10-backup-fails"], summary: "Fail fast with a clear message when the mount is stale" })}# Check the NAS mount before backing up

## Goal

The backup job checks the mount first.

## Plan

- [x] write the check
- [ ] deploy it

## Changes

## Repos and branches

| Repo | Branch or folder | State |
| --- | --- | --- |
`,
  )
  put(root, `${ws}/evidence/excerpt.log`, "check written\n")
  put(
    root,
    `${ws}/baseline.md`,
    `${front({ title: "Baseline", date: "2026-11-12" })}# Baseline\n\nThe mount check does not exist; the backup job fails at 03:10.\n`,
  )
  put(
    root,
    `${inv}/mount-check-design.md`,
    "# Mount check design\n\nFail with a clear message when the mount is stale.\n",
  )
  put(
    root,
    `${ws}/sessions/01-alex-chen-start.md`,
    session(1, "start", "2026-11-12", "Alex Chen", "Add a mount check.", "deploy the check"),
  )

  const done = "records/workstreams/2026-10-01-rotate-logs"
  put(
    root,
    `${done}/plan.md`,
    `${front({ title: "Rotate the proxy logs", status: "done", date: "2026-10-01", author: "Alex Chen", summary: "Logs filled the root disk" })}# Rotate the proxy logs\n\n## Plan\n\n- [x] logrotate rule\n`,
  )
  put(root, `${done}/evidence/excerpt.log`, "rotated\n")
  put(
    root,
    `${done}/sessions/01-start.md`,
    session(1, "start", "2026-10-01", "Alex Chen", "Stop the disk filling.", "none"),
  )

  const quiet = "records/investigations/2026-09-20-wifi-drops"
  put(
    root,
    `${quiet}/investigation.md`,
    `${front({ title: "Wi-Fi drops in the evening", status: "open", date: "2026-09-20", author: "Alex Chen", summary: "Clients lose the network for a minute around 21:00" })}# Wi-Fi drops\n\n## Context\n\nIt drops.\n`,
  )
  put(root, `${quiet}/evidence/excerpt.log`, "21:00 deauth\n")
  put(
    root,
    `${quiet}/sessions/01-alex-chen-start.md`,
    session(1, "start", "2026-09-20", "Alex Chen", "Why does Wi-Fi drop?", "look at the router log"),
  )

  const priv = "records/investigations/2026-11-11-secret-thing"
  put(
    root,
    `${priv}/investigation.md`,
    `${front({ title: "Private matter", status: "open", date: "2026-11-11", author: "Sam Rivera", summary: "not for the site", share: false })}# Private matter\n\nUnshared words: zebracorn.\n`,
  )
  put(
    root,
    `${priv}/sessions/01-start.md`,
    session(1, "start", "2026-11-11", "Sam Rivera", "zebracorn", "nothing"),
  )
  put(root, `${priv}/evidence/private.txt`, "zebracorn\n")

  if (opts.withKinds) {
    // A dated series: thirteen digests, one private; page one holds ten.
    for (let d = 1; d <= 13; d++) {
      const day = String(d).padStart(2, "0")
      const dir = `records/digests/2026-11-${day}-digest`
      put(
        root,
        `${dir}/digest.md`,
        `${front({
          title: `Digest for ${day} November`,
          status: "open",
          date: `2026-11-${day}`,
          author: "Sam Rivera",
          on_call: d % 2 ? "sam" : "alex",
          ...(d === 13 ? { share: false } : {}),
        })}# Digest for ${day} November\n\nQuiet night: two alerts, both stale.\n`,
      )
    }
    for (const repo of ["api", "client", "web"]) {
      const dir = `records/audits/2026-11-05-${repo}`
      put(
        root,
        `${dir}/audit.md`,
        `${front({
          title: `Dependency audit: ${repo}`,
          status: "open",
          date: "2026-11-05",
          author: "Alex Chen",
          repo,
          severity: repo === "api" ? "P1" : "P2",
        })}# Dependency audit: ${repo}\n\nTwo outdated packages.\n`,
      )
    }
  }

  const recipe = "records/recipes/2026-11-13-alert-triage"
  put(
    root,
    `${recipe}/recipe.md`,
    `${front({ title: "Triage overnight alerts", status: "open", date: "2026-11-13", author: "Sam Rivera", summary: "Deduplicated alerts since the last run" })}# Triage overnight alerts

## What it does

Looks at alerts since the last run and reports only what is new.

## Prompt

Read the alerts from the last 24 hours. Skip anything in state.yaml's seen list.

## Follow-ups
`,
  )
  put(
    root,
    `${recipe}/sessions/01-sam-rivera-first-run.md`,
    `${front({ session: 1, angle: "first run", date: "2026-11-13", author: "Sam Rivera" })}# Session 01: first run

## What changed

Two alerts, both stale.

## Hand-off

Next: nothing new

Only on this machine: none
`,
  )

  if (opts.withReport) {
    const rep = "records/reports/2026-11-14-backup-growth"
    cpSync(join(EXAMPLES, "backup-growth"), join(root, rep), {
      recursive: true,
      filter: (src) => !src.endsWith("report.html"),
    })
    // Shared in the fixture so the site publishes it.
    const file = join(root, rep, "report.mdx")
    writeFileSync(
      file,
      readFileSync(file, "utf-8").replace(
        "share: false",
        "share: true\nrecord: investigations/2026-11-10-backup-fails",
      ),
    )
  }
}

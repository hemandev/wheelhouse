// Shapes of `wh dashboard --json` and `wh doctor --json`. Types only: the UI never runs kernel code itself.

import type { Dashboard } from "../../src/lib/dashboard.ts"
import type { Report } from "../../src/lib/doctor.ts"

export type { Dashboard, Report }
export type Checkout = Dashboard["checkouts"][number]
export type DashRecord = Dashboard["records"][number]
export type Signal = Dashboard["signals"][number]
export type SkillInfo = Dashboard["skills"][number]
export type RegistryInfo = Dashboard["registry"][number]
export type Duplicate = Dashboard["duplicates"][number]
export type Check = Report["checks"][number]

export const PANES = ["home", "repos", "records", "signals", "skills", "doctor"] as const
export type Pane = (typeof PANES)[number]

export const PANE_TITLES: Record<Pane, string> = {
  home: "Home",
  repos: "Repos",
  records: "Records",
  signals: "Signals",
  skills: "Skills",
  doctor: "Doctor",
}

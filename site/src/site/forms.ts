// Report families (`reports.forms` in config.yaml) as the site sees them: set once by the build, read by any page.
// A family is a report whose `form:` names it: a daily digest, a weekly audit. The site gives each one a section on
// the Reports page and an index of its own at reports/<folder>/.

import type { ReportForm } from "../config.ts"
import type { RecordEntry } from "../records.ts"

let forms: ReportForm[] = []

export function setForms(list: readonly ReportForm[]) {
  forms = [...list]
}

export function allForms(): ReportForm[] {
  return forms
}

/** The family a record belongs to: a report whose form is one the repo declared. */
export function familyOf(r: Pick<RecordEntry, "kind" | "form">): ReportForm | undefined {
  return r.kind === "report" ? forms.find((f) => f.name === r.form) : undefined
}

/** Newest first: by the report's date, then its folder name. */
export const byDate = (a: RecordEntry, b: RecordEntry) =>
  b.date.localeCompare(a.date) || b.dirName.localeCompare(a.dirName)

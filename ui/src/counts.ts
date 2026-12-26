// Counts both UIs show in titles. No imports: the web page's script uses it too.

/**
 * The Skills pane's count: its skills, then the rows that are notices about them (a registry skill missing, a skill
 * installed more than once), which are not skills of their own.
 */
export function skillCount(list: { kind: string }[]): string {
  const skills = list.filter((i) => i.kind === "skill").length
  const notices = list.length - skills
  return `${skills}${notices ? ` · ${notices} notice${notices === 1 ? "" : "s"}` : ""}`
}

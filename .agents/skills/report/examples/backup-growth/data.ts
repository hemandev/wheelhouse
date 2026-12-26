// Every number the report states comes from here, and each one is checked against the evidence: if the CSV
// changes, the build fails until the prose is looked at again.

import type { DataContext } from "@wheelhouse/report"

interface Point {
  week: string
  dataset: string
  gb: number
}

// Least-squares slope of y over x = 0, 1, 2, ...
function slope(ys: number[]): number {
  const n = ys.length
  const mx = (n - 1) / 2
  const my = ys.reduce((a, b) => a + b, 0) / n
  let num = 0
  let den = 0
  for (const [x, y] of ys.entries()) {
    num += (x - mx) * (y - my)
    den += (x - mx) ** 2
  }
  return num / den
}

const round = (n: number, digits = 0) => Math.round(n * 10 ** digits) / 10 ** digits

export default function data(ctx: DataContext) {
  const rows = ctx.readCSV("evidence/backups.csv") as unknown as Point[]
  const disk = ctx.readJSON<{ usable_gb: number; retention: string }>("evidence/disk.json")

  const weeks = [...new Set(rows.map((r) => r.week))].toSorted()
  const datasets = [...new Set(rows.map((r) => r.dataset))]
  const series = (d: string) => weeks.map((w) => rows.find((r) => r.week === w && r.dataset === d)?.gb ?? 0)
  const totals = weeks.map((w) => rows.filter((r) => r.week === w).reduce((a, r) => a + r.gb, 0))

  const growth = datasets
    .map((d) => {
      const s = series(d)
      return { dataset: d, now: s.at(-1) ?? 0, perWeek: slope(s) }
    })
    .toSorted((a, b) => b.perWeek - a.perWeek)
  const perWeek = slope(totals)
  const totalNow = totals.at(-1) ?? 0
  const weeksLeft = (disk.usable_gb - totalNow) / perWeek
  const lastWeek = new Date(`${weeks.at(-1)}T00:00:00Z`)
  const full = new Date(lastWeek.getTime() + weeksLeft * 7 * 86_400_000)
  // If VM images stopped growing (templates no longer snapshotted), only the other datasets' growth remains.
  const withoutVm = perWeek - (growth.find((g) => g.dataset === "vm-images")?.perWeek ?? 0)
  const fullWithoutVm = new Date(
    lastWeek.getTime() + ((disk.usable_gb - totalNow) / withoutVm) * 7 * 86_400_000,
  )
  const top2Share = ((growth[0]?.perWeek ?? 0) + (growth[1]?.perWeek ?? 0)) / perWeek

  // The VM images jumped in one week: the largest week-on-week step of any dataset.
  const vm = series("vm-images")
  const steps = vm.slice(1).map((v, i) => ({ week: weeks[i + 1] ?? "", step: v - (vm[i] ?? 0) }))
  const jump = steps.toSorted((a, b) => b.step - a.step)[0] ?? { week: "", step: 0 }

  const result = {
    weeks: weeks.length,
    first: weeks[0],
    last: weeks.at(-1),
    usable: disk.usable_gb,
    retention: disk.retention,
    totalNow: round(totalNow),
    usedPct: totalNow / disk.usable_gb,
    perWeek: round(perWeek, 1),
    weeksLeft: Math.floor(weeksLeft),
    fullMonth: full.toISOString().slice(0, 7),
    fullMonthWithoutVm: fullWithoutVm.toISOString().slice(0, 7),
    top2: growth.slice(0, 2).map((g) => g.dataset),
    top2Share: round(top2Share, 2),
    jump: { week: jump.week, gb: round(jump.step) },
    growth: growth.map((g) => ({ ...g, perWeek: round(g.perWeek, 1), share: g.perWeek / perWeek })),
    long: rows.map((r) => ({ ...r, date: new Date(`${r.week}T00:00:00Z`) })),
    projection: [
      { date: lastWeek, gb: totalNow },
      { date: full, gb: disk.usable_gb },
    ],
    actual: weeks.map((w, i) => ({ date: new Date(`${w}T00:00:00Z`), gb: totals[i] ?? 0 })),
  }

  // The numbers the prose states.
  ctx.eq(result.weeks, 13, "weeks of snapshots")
  ctx.eq(result.totalNow, 2094, "GB stored in the latest snapshot")
  ctx.eq(result.perWeek, 23.4, "GB added per week")
  ctx.eq(result.weeksLeft, 64, "whole weeks until the disk is full")
  ctx.eq(result.fullMonth, "2028-02", "month the disk fills")
  ctx.eq(result.fullMonthWithoutVm, "2029-02", "month the disk fills if VM images stop growing")
  ctx.eq(result.top2, ["photos", "vm-images"], "the two datasets that grow fastest")
  ctx.near(result.top2Share, 0.97, 0.01, "their share of the growth")
  ctx.eq(result.jump, { week: "2026-10-19", gb: 18 }, "the one-week jump in VM images")

  return result
}

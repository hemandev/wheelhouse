import { describe, expect, test } from "bun:test"
import {
  createEngine,
  fuzziness,
  hitHref,
  matchRecords,
  norm,
  parseQuery,
  partLabel,
  queryTerms,
  search,
  snippet,
  tokenize,
} from "../src/client/search-core.ts"
import type { IndexPart, IndexRecord, SearchIndex } from "../src/client/search-core.ts"
import { applyState, DEFAULT_STATE, readState, writeState } from "../src/client/list-state.ts"
import type { ListState, Row } from "../src/client/list-state.ts"
import { indexText } from "../src/site/search-index.ts"

const rec = (o: Partial<IndexRecord>): IndexRecord => ({
  t: "",
  u: "x/index.html",
  k: "Investigation",
  kn: "investigation",
  st: "open",
  a: [],
  d: "2026-11-10",
  c: "2026-11-10",
  n: 0,
  s: "",
  x: "",
  rf: "",
  ...o,
})

const BACKUP = "investigations/2026-11-10-backup-fails"
const INDEX: SearchIndex = {
  v: 2,
  records: [
    rec({
      t: "Nightly backup fails",
      u: `${BACKUP}/index.html`,
      s: "restic exits 1 around 03:10",
      x: "add a mount check",
      a: ["Sam Rivera", "Alex Chen"],
      rf: "OPS-41 client#53383",
      n: 2,
      d: "2026-11-13",
    }),
    rec({
      t: "Wi-Fi drops in the evening",
      u: "workstreams/2026-09-20-wifi/index.html",
      k: "Workstream",
      kn: "workstream",
      a: ["Alex Chen"],
      st: "paused",
      d: "2026-09-20",
      c: "2026-09-20",
    }),
    rec({
      t: "Digest for 12 November",
      u: "digests/2026-11-12-digest/index.html",
      k: "Digest",
      kn: "digest",
      a: ["Sam Rivera"],
      d: "2026-11-12",
      s: "two alerts, both stale",
    }),
    rec({
      t: "Rotate the proxy logs",
      u: "workstreams/rotate/index.html",
      st: "done",
      kn: "workstream",
      k: "Workstream",
    }),
  ],
  parts: [],
}
const part = (o: Partial<IndexPart> & { r: number }): IndexPart => ({
  y: "r",
  u: INDEX.records[o.r]?.u ?? "",
  h: "",
  a: "",
  d: INDEX.records[o.r]?.d ?? "",
  b: "",
  ...o,
})
INDEX.parts.push(
  part({ r: 0, b: "The mount was stale at 03:00. Nightly runs failed three times." }),
  part({
    r: 0,
    y: "s",
    u: `${BACKUP}/sessions/01-sam-rivera-start.html`,
    h: "start",
    a: "Sam Rivera",
    d: "2026-11-10",
    b: "Why does the backup fail? Read the restic logs.",
  }),
  part({
    r: 0,
    y: "s",
    u: `${BACKUP}/sessions/02-sam-rivera-check-the-mount.html`,
    h: "check the mount",
    a: "Sam Rivera",
    d: "2026-11-13",
    b: "Is the NAS mount the cause? The automounter flaps every night, and the backup gives up.",
  }),
  part({
    r: 0,
    y: "e",
    u: `${BACKUP}/evidence/notes/timeline.md`,
    h: "notes/timeline.md",
    b: "03:00 kernel logs a hung task",
  }),
  part({ r: 1, b: "Clients lose the network for a minute around 21:00." }),
  part({ r: 2, b: "Quiet night." }),
  part({ r: 3, b: "Logs filled the root disk; a logrotate rule fixed it." }),
)
const engine = createEngine(INDEX)
const titles = (q: string) => search(engine, q).map((h) => h.rec.t)

describe("query parsing", () => {
  test("operators and terms; diacritics folded", () => {
    expect(parseQuery("@sam is:open type:workstream after:2026-11-01 wifi")).toEqual([
      { term: "", author: "sam" },
      { term: "", status: "open" },
      { term: "", kind: "workstream" },
      { term: "", after: "2026-11-01" },
      { term: "wifi" },
    ])
    expect(norm("café rést")).toBe("cafe rest")
  })

  test("words, keys and refs", () => {
    // A key or ref is indexed whole and in parts; the query keeps it whole.
    expect(tokenize("See OPS-41 and client#53383.")).toEqual([
      "see",
      "ops-41",
      "ops",
      "41",
      "and",
      "client#53383",
      "client",
      "53383",
    ])
    expect(queryTerms("OPS-41 nightly-backup")).toEqual(["ops-41", "nightly", "backup"])
  })

  test("typos allowed by length: none under 4 or with a digit, 1 up to 7, 2 from 8", () => {
    expect(fuzziness("nas")).toBe(0)
    expect(fuzziness("ops-41")).toBe(0)
    expect(fuzziness("backup")).toBe(1)
    expect(fuzziness("automounter")).toBe(2)
  })
})

describe("search", () => {
  test("titles rank first; a record matches once however many parts match", () => {
    const hits = search(engine, "backup")
    expect(hits.map((h) => h.rec.t)).toEqual(["Nightly backup fails"])
  })

  test("a word only in a session finds its record and links the session", () => {
    const [h] = search(engine, "automounter")
    expect(h?.rec.t).toBe("Nightly backup fails")
    expect(hitHref(h as NonNullable<typeof h>)).toBe(`${BACKUP}/sessions/02-sam-rivera-check-the-mount.html`)
    expect(partLabel(h?.best as IndexPart)).toBe("Session 02 · check the mount")
    expect(h?.snippet).toContain("automounter flaps")
  })

  test("sessions roll up: the count of sessions that match", () => {
    const [h] = search(engine, "backup")
    // the title, and both sessions say "backup"
    expect(h?.sessions).toBe(2)
  })

  test("every term must be found in the record, not in one part", () => {
    // "automounter" is in session 02, "hung" in an evidence note: both of the same record.
    expect(titles("automounter hung")).toEqual(["Nightly backup fails"])
    expect(titles("automounter logrotate")).toEqual([])
  })

  test("typos and prefixes", () => {
    expect(titles("bxckup")).toEqual(["Nightly backup fails"])
    // one edit in a long word; two from eight characters
    expect(titles("automonter")).toEqual(["Nightly backup fails"])
    expect(titles("atomountr")).toEqual(["Nightly backup fails"])
    // a prefix, while typing
    expect(titles("logrot")).toEqual(["Rotate the proxy logs"])
    // short words must be exact (or a prefix)
    expect(titles("nax")).toEqual([])
  })

  test("a tracker key or PR ref finds the record that mentions it, exactly", () => {
    expect(titles("OPS-41")).toEqual(["Nightly backup fails"])
    expect(titles("client#53383")).toEqual(["Nightly backup fails"])
    expect(titles("OPS-42")).toEqual([])
  })

  test("@person (authors or session writers), is:, type:, after: and before: narrow the results", () => {
    expect(new Set(titles("stale @sam"))).toEqual(new Set(["Digest for 12 November", "Nightly backup fails"]))
    expect(titles("stale @alex")).toEqual(["Nightly backup fails"])
    expect(titles("is:paused")).toEqual(["Wi-Fi drops in the evening"])
    expect(titles("status:done")).toEqual(["Rotate the proxy logs"])
    expect(titles("type:digest")).toEqual(["Digest for 12 November"])
    expect(titles("type:workstreams")).toEqual(["Rotate the proxy logs", "Wi-Fi drops in the evening"])
    expect(titles("type:digest wifi")).toEqual([])
    expect(titles("after:2026-11-11 @sam")).toEqual(["Nightly backup fails", "Digest for 12 November"])
    expect(titles("before:2026-10-01")).toEqual(["Wi-Fi drops in the evening"])
    // type:session searches sessions only
    const [h] = search(engine, "type:session restic")
    expect(h?.best.y).toBe("s")
    expect(titles("type:session automounter after:2026-11-12")).toEqual(["Nightly backup fails"])
    expect(titles("type:session automounter before:2026-11-11")).toEqual([])
  })

  test("an empty query returns nothing; operators alone list, newest first", () => {
    expect(search(engine, "")).toEqual([])
    expect(titles("@alex")).toEqual(["Nightly backup fails", "Wi-Fi drops in the evening"])
  })

  test("matchRecords: every record a query selects, for a list page", () => {
    expect([...matchRecords(engine, "mount").keys()]).toEqual([0])
    expect(matchRecords(engine, "zzzz").size).toBe(0)
  })

  test("the snippet centers the first word that matched", () => {
    expect(
      snippet("one two three four five six seven eight nine ten eleven twelve thirteen fourteen", ["eight"]),
    ).toContain("seven eight nine")
  })
})

describe("index text", () => {
  test("code blocks, headings and big tables stay out; parts are capped", () => {
    const rows = Array.from({ length: 12 }, (_, i) => `<tr><td>row${i}</td></tr>`).join("")
    const text = indexText(
      `<h2>Heading</h2><p>prose here</p><pre><code>secretcode()</code></pre><table>${rows}</table><table><tr><td>small table</td></tr></table>`,
    )
    expect(text).toBe("prose here small table")
    expect(indexText(`<p>${"word ".repeat(10_000)}</p>`).length).toBeLessThanOrEqual(20_000)
  })
})

describe("list filters", () => {
  const ROWS: Row[] = [
    {
      path: "a",
      status: "open",
      people: ["Sam Rivera"],
      refs: ["PROJ-1"],
      created: "2026-11-01",
      sessions: 1,
      order: 0,
    },
    {
      path: "b",
      status: "paused",
      people: ["Alex Chen", "Sam Rivera"],
      refs: [],
      created: "2026-11-05",
      sessions: 4,
      order: 1,
    },
    {
      path: "c",
      status: "done",
      people: ["Alex Chen"],
      refs: ["PROJ-2"],
      created: "2026-10-01",
      sessions: 2,
      order: 2,
    },
    {
      path: "d",
      status: "archived",
      people: ["Kim"],
      refs: [],
      created: "2026-09-01",
      sessions: 0,
      order: 3,
    },
  ]
  const paths = (s: Partial<ListState>, opts = {}) =>
    applyState(ROWS, { ...DEFAULT_STATE, ...s }, opts).shown.map((r) => r.path)

  test("Active (open and paused) is the default; chips count with the other filters applied", () => {
    expect(readState("").status).toBe("active")
    expect(paths({})).toEqual(["a", "b"])
    expect(paths({ status: "all" })).toEqual(["a", "b", "c", "d"])
    expect(paths({ status: "done" })).toEqual(["c"])
    const { counts } = applyState(ROWS, { ...DEFAULT_STATE, by: "Alex Chen" })
    expect(counts).toEqual({ active: 1, open: 0, paused: 1, done: 1, archived: 0, all: 2 })
  })

  test("person: an author or a session writer; Mine is the remembered name", () => {
    expect(paths({ by: "Sam Rivera", status: "all" })).toEqual(["a", "b"])
    expect(paths({ by: "mine", status: "all" }, { me: "Kim" })).toEqual(["d"])
    // nobody remembered yet: Mine filters nothing
    expect(paths({ by: "mine", status: "all" })).toEqual(["a", "b", "c", "d"])
  })

  test("ticket, search matches and sort", () => {
    expect(paths({ ref: "PROJ-2", status: "all" })).toEqual(["c"])
    expect(paths({ status: "all" }, { matches: new Set(["b", "d"]) })).toEqual(["b", "d"])
    expect(paths({ status: "all", sort: "newest" })).toEqual(["b", "a", "c", "d"])
    expect(paths({ status: "all", sort: "sessions" })).toEqual(["b", "c", "a", "d"])
  })

  test("URL state round trip; defaults stay out of the URL; unknown values fall back", () => {
    expect(writeState(DEFAULT_STATE)).toBe("")
    const s: ListState = { q: "mount @sam", status: "all", by: "mine", ref: "PROJ-123", sort: "sessions" }
    const url = writeState(s)
    expect(url).toBe("?q=mount+%40sam&status=all&by=mine&ref=PROJ-123&sort=sessions")
    expect(readState(url)).toEqual(s)
    expect(readState("?status=bogus&sort=nope")).toEqual(DEFAULT_STATE)
  })
})

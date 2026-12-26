import { describe, expect, test } from "bun:test"
import {
  YamlError,
  asList,
  parse,
  parseMap,
  scalar,
  setFrontMatterKey,
  splitFrontMatter,
  stringify,
} from "../src/lib/yaml.ts"

describe("parse", () => {
  test("mappings, lists and scalars", () => {
    expect(
      parse("a: 1\nb: true\nc: null\nd: hello world\ne:\n  f: x\n  g: '07'\nl: [a, 'b, c']\nm: {}\n"),
    ).toEqual({
      a: 1,
      b: true,
      c: null,
      d: "hello world",
      e: { f: "x", g: "07" },
      l: ["a", "b, c"],
      m: {},
    })
  })

  test("sequences of mappings", () => {
    expect(parse("rules:\n  - id: a\n    decision: ask\n  - id: b\n    on: shell\n")).toEqual({
      rules: [
        { id: "a", decision: "ask" },
        { id: "b", on: "shell" },
      ],
    })
  })

  test("empty document is an empty mapping", () => {
    expect(parse("# nothing\n")).toEqual({})
  })

  test("duplicate keys are errors with the line", () => {
    let err: unknown
    try {
      parse("a: 1\nb: 2\nb: 3\n")
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(YamlError)
    expect((err as YamlError).line).toBe(3)
  })

  test("duplicate keys inside list items and nested maps", () => {
    expect(() => parse("rules:\n  - id: a\n    id: b\n")).toThrow(YamlError)
    expect(() => parse("x:\n  y: 1\n  y: 2\n")).toThrow(YamlError)
    expect(parse("rules:\n  - id: a\n  - id: b\nx:\n  id: c\n")).toBeTruthy()
    expect(parse("a: |\n  a: 1\n  a: 2\nb: 1\n")).toEqual({ a: "a: 1\na: 2\n", b: 1 })
  })

  test("syntax errors and multiple documents", () => {
    expect(() => parse("a: [1\n")).toThrow(YamlError)
    expect(() => parse("a: 1\n---\nb: 2\n")).toThrow(YamlError)
    expect(() => parseMap("- a\n- b\n")).toThrow(YamlError)
  })
})

describe("stringify and scalars", () => {
  test("round trip", () => {
    const data = {
      name: "ops",
      n: 3,
      flag: false,
      s: "true",
      num: "42",
      colon: "a: b",
      hash: "x #y",
      nested: { list: ["a", "b c"] },
      empty: [],
    }
    expect(parse(stringify(data))).toEqual(data)
  })

  test("scalar quotes what needs it", () => {
    expect(parse(`k: ${scalar("a: b")}`)).toEqual({ k: "a: b" })
    expect(parse(`k: ${scalar("true")}`)).toEqual({ k: "true" })
    expect(scalar("plain")).toBe("plain")
  })
})

describe("front matter", () => {
  test("split and set", () => {
    const text = "---\ntitle: T\nstatus: open # keep\n---\n\n# Body\n"
    const { meta, body } = splitFrontMatter(text)
    expect(meta).toEqual({ title: "T", status: "open" })
    expect(body).toBe("\n# Body\n")
    const next = setFrontMatterKey(text, "status", "done")
    expect(next).toContain("status: done\n")
    expect(next).toContain("title: T\n")
    expect(splitFrontMatter(setFrontMatterKey(next, "summary", "it: works")).meta.summary).toBe("it: works")
  })

  test("without front matter", () => {
    expect(splitFrontMatter("# x\n")).toEqual({ meta: {}, body: "# x\n" })
    expect(setFrontMatterKey("# x\n", "a", 1)).toBe("---\na: 1\n---\n# x\n")
    expect(() => splitFrontMatter("---\na: 1\n")).toThrow(YamlError)
  })
})

test("asList", () => {
  expect(asList(null)).toEqual([])
  expect(asList(["a", " b ", ""])).toEqual(["a", "b"])
  expect(asList("a, b,,c")).toEqual(["a", "b", "c"])
})

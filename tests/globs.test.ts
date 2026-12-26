import { expect, test } from "bun:test"
import { match } from "../src/lib/globs.ts"

test("a name matches at any depth", () => {
  expect(match(".env", ".env")).toBe(true)
  expect(match(".env", "stacks/media/.env")).toBe(true)
  expect(match(".env", "stacks/media/.envrc")).toBe(false)
  expect(match("*.env", "x/prod.env")).toBe(true)
})

test("a directory pattern covers what is inside", () => {
  expect(match("data/", "data")).toBe(true)
  expect(match("data/", "data/db/file.sqlite")).toBe(true)
  expect(match("data/", "stacks/jellyfin/data/x")).toBe(true)
  expect(match("data/", "metadata/x")).toBe(false)
})

test("a slash anchors the pattern", () => {
  expect(match("config/*.yml", "config/a.yml")).toBe(true)
  expect(match("config/*.yml", "x/config/a.yml")).toBe(false)
  expect(match("/src/**", "src/lib/a.ts")).toBe(true)
  expect(match("/src/**", "docs/src/a.ts")).toBe(false)
  expect(match("**/node_modules/**", "ui/node_modules/x/index.js")).toBe(true)
})

test("backslashes and ./", () => {
  expect(match("data/", "data\\x")).toBe(true)
  expect(match(".env", "./.env")).toBe(true)
})

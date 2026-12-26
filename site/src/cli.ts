#!/usr/bin/env bun
// Entry point of the site and report tools; the kernel calls it as `wh site ...` and `wh report ...`.

import { main } from "./main.ts"

process.exitCode = await main(process.argv.slice(2))

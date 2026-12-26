# 2. Standard-library Python, no bash

Date: 2026-11-14 · Status: superseded by [0008](0008-bun-and-typescript.md)

The kernel must run on macOS, Linux and Windows with nothing to install beyond Python 3.9+ and git. Harness
adapters are thin and call `wh hook <event>`; every decision is in Python.

The second half still holds in 0.3.0: adapters are thin and every decision is made in one place
(`src/lib/hook.ts`). The runtime changed to Bun and TypeScript.

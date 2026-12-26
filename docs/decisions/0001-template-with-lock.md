# 1. A template repo with a lock, not an installable package

Date: 2026-11-14 · Status: accepted

An ops repo is created from this template and owns its copy of the kernel. `kernel.yaml` says which files are
kernel (managed, blocked, seeded); `ops.lock` records each installed file's hash, so drift is visible and
upgrades can replace untouched files and merge edited ones. Modelled on service-template tools: modules,
lockfile, preserved blocks, write-once files. Most kernel files are copied verbatim because the kernel reads
config instead of being templated.

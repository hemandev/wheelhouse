# Decisions

Short records of choices that shape the kernel, oldest first. A decision is changed by adding a new one that
supersedes it; the old one stays, marked superseded, so the reasoning is not lost.

| #                                          | Decision                                                      | Status             |
| ------------------------------------------ | ------------------------------------------------------------- | ------------------ |
| [0001](0001-template-with-lock.md)         | A template repo with a lock, not an installable package       | accepted           |
| [0002](0002-standard-library-python.md)    | Standard-library Python, no bash                              | superseded by 0008 |
| [0003](0003-kernel-versus-yours.md)        | Kernel versus yours                                           | accepted           |
| [0004](0004-repo-craft-kernel-safety.md)   | Repo precedence for craft, kernel precedence for safety       | accepted           |
| [0005](0005-path-repos-in-place.md)        | `path:` repos are worked on in place and never cleaned up     | accepted           |
| [0006](0006-solo-records-on-main.md)       | Solo records live on the main branch                          | superseded by 0011 |
| [0007](0007-vendored-skills.md)            | Vendored third-party skills, pinned                           | superseded by 0009 |
| [0008](0008-bun-and-typescript.md)         | Bun and TypeScript                                            | accepted           |
| [0009](0009-skills-registry.md)            | A skills registry instead of vendoring skills into the kernel | accepted           |
| [0010](0010-operating-manual.md)           | An operating manual in every ops repo                         | accepted           |
| [0011](0011-records-branch-and-sharing.md) | Records on their own branch, private until shared             | accepted           |
| [0012](0012-url-repos-and-worktrees.md)    | `url:` repos are mirrored, and work happens in worktrees      | accepted           |
| [0013](0013-site-and-reports.md)           | A Bun + React site, and reports shaped by the question        | accepted           |

A new decision: copy the shape of an existing one (title, date and status line, the decision, why,
consequences), number it next, and add it here.

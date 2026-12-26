# Writing a postmortem

Read this when the user asks for a postmortem, a retro or an incident review of an investigation. The
investigation already holds the facts; the postmortem rearranges them for people who were not there. Draft it in
the chat, or as `evidence/postmortem.md` when the user wants it kept with the record; they paste it wherever
their team keeps postmortems.

## Before writing

1. Read the whole record: `investigation.md` (Context, Where it stands, Conclusion, Follow-ups) and every
   session file. If there is no Conclusion yet, say a postmortem would be a guess and ask whether to
   consolidate first (step 6 of the skill).
2. If the team has a postmortem template (MANUAL.md, or the incident tool it names), fill **its** sections in its
   order; the table below still says where each fact comes from. Never write into the incident tool from here.
3. No customer names or contact details; quantify impact from evidence, not memory.

## Sections and where each comes from

Several contributing factors rather than one root cause; the timeline last.

| Section              | What to write                                                                                                                               | From the investigation                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Key information      | ticket or incident id, severity, what was affected, how it was detected, start / detected / mitigated / resolved times (with the time zone) | front matter `ticket`, Context, the sessions' timestamps                           |
| Summary              | two or three sentences someone outside the team can follow: what broke, who noticed, how it ended                                           | the Conclusion's first paragraph, without jargon                                   |
| What happened        | the responders' story, including first theories that turned out wrong                                                                       | the session files in order, their dead ends included                               |
| Impact               | who and what was affected, for how long, in numbers                                                                                         | Context, evidence files, the Conclusion                                            |
| Contributing factors | every condition that had to be true, process and tooling gaps included (a missing alert, a test that could not catch it)                    | the Conclusion's chain from cause to symptom, what did not fit, what was ruled out |
| What went well       | what limited the impact or sped up the response                                                                                             | the sessions against the timeline                                                  |
| Follow-up actions    | specific actions, one owner each, a ticket link; fewer is better                                                                            | Follow-ups, plus any the factors imply, marked "proposed" until someone owns them  |
| Appendix: timeline   | key events only, each with its source link                                                                                                  | the sessions and evidence, trimmed                                                 |

## Rules

- Blameless: name systems, changes and conditions, not people. A change is a change, not its author's mistake.
- Every claim keeps its evidence link (a permalink, an `evidence/` file, `path:line` at a commit).
- Mark what is still a hypothesis as one; carry the investigation's confidence through.
- Owners for follow-ups come from the user, MANUAL.md or the repo's code owners (`wh repos owners`); never invent
  one: write "owner: ?".

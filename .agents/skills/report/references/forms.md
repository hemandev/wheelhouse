# Forms

A form is a way of answering one kind of question. Each entry gives the question it answers, the shape that
serves the reader, and the test the finished report must pass. When two forms fit, pick the one that serves the
reader's next action.

## memo

- **Question**: "What should I know, or do, about X?" One reader, usually busy.
- **Shape**: the answer and the one thing you need from the reader in the first two or three sentences; then
  the two or three reasons, each with its evidence; then what happens next. Often a single screen.
- **Holds up when** the reader could act on the first paragraph alone, and the memo makes exactly one request.

## decision

- **Question**: "Which option, and why?"
- **Shape**: the decision in one sentence (or "the decision I need from you"); the question in the reader's
  terms; every serious option compared on the same axes, chosen before the comparison (a table, or a component
  made for it); why this one, including what it costs; what would make you revisit it.
- **Holds up when** someone who disagrees can point at the exact axis or fact they dispute.

## narrative

- **Question**: "What happened?" (an incident, a project, a migration).
- **Shape**: the outcome first; then the story in order, a `Timeline` carrying the order and the prose carrying
  the meaning; then what is different now and what is still open.
- **Holds up when** each moment in the timeline is there because it changed the outcome, and the account is of
  systems and decisions.

## explainer

- **Question**: "How does X work?" for someone who has to use or change it.
- **Shape**: the idea in one sentence; a concrete example before the general rule; a diagram where there is
  structure (parts and arrows) or a sequence; where it gets tricky; where to go next.
- **Holds up when** a reader new to X could make a small change to it after reading, and each diagram shows
  something the prose does not.

## census

- **Question**: "How many, how much, where?" (usage, cost, inventory, coverage).
- **Shape**: the headline number and what it means; the breakdown that matters, as one chart with its claim;
  the outliers; how it was counted. Every number from `data.ts`, each one the prose states checked.
- **Holds up when** every percentage names its base, and changing the evidence would fail the build.

## before-after

- **Question**: "Did the change work?"
- **Shape**: the change and its effect in two sentences; before and after measured the same way, side by side
  (`Columns`, or one chart with both); why you think the change caused the difference; what was not measured.
- **Holds up when** both sides use the same measure over comparable periods, and the case for cause is stated
  with its confidence.

## design

- **Question**: "How should we build X?"
- **Shape**: the proposal in a paragraph; context (what exists, what hurts, with evidence); goals and
  not-goals; the proposal with one diagram of the parts and, if it helps, one of a flow through them; options
  considered and compared honestly; risks, each with how you would notice it; the plan in steps.
- **Holds up when** a reviewer can object to something specific, and every risk has a signal that would show
  it happening.

## itinerary

- **Question**: "Where are we when, and what is booked?"
- **Shape**: dates, place and people in one line; a sketch or map if it helps; every booking in one table
  (what, when, reference, what to know); each day as a `Timeline` with times; what to bring as a checklist;
  what to do if something goes wrong.
- **Holds up when** the phone screenshot reads comfortably, the printed page keeps each day together, and
  every booking reference sits in the one table.

## free

- **Question**: anything else (a runbook, a comparison, a postmortem, a reading list, a funding proposal).
- **Shape**: the question written at the top, and sections that follow from it.
- **Holds up when** every section serves the question at the top. When the same shape keeps recurring across
  reports, propose it as a new form here.

// Draws the screen: a header bar, tabs, the pane's panels and a footer, with help as a modal on top. Every line comes
// from screen.ts and home.ts; this file only places boxes and colours segments.

import { TextAttributes } from "@opentui/core"
import { Index, Show } from "solid-js"
import type { Accessor, JSX } from "solid-js"
import { glanceLine, panels, stack, tiles } from "./home.ts"
import type { Panel as HomePanel } from "./home.ts"
import type { ListPane } from "./rows.ts"
import type { Geometry, Size, ViewState } from "./screen.ts"
import {
  detailLines,
  footerLine,
  headerLine,
  helpLines,
  helpWidth,
  inner,
  listLines,
  panelFooter,
  panelTitle,
  tabLines,
} from "./screen.ts"
import type { Line, Tone } from "./text.ts"
import { padLine, truncate } from "./text.ts"
import { BG, PALETTE, TONE } from "./theme.ts"
import type { Dashboard } from "./types.ts"

export function Lines(props: { lines: Line[] }) {
  return (
    <Index each={props.lines}>
      {(line) => (
        <text wrapMode="none" height={1}>
          <Index each={line()}>
            {(seg) => {
              const bg = () =>
                seg().selected ? BG.selection : seg().bg ? BG[seg().bg ?? "surface"] : undefined
              return (
                <span
                  style={{
                    fg: TONE[seg().tone ?? "normal"],
                    bg: bg(),
                    attributes: seg().bold ? TextAttributes.BOLD : 0,
                  }}
                >
                  {seg().text}
                </span>
              )
            }}
          </Index>
        </text>
      )}
    </Index>
  )
}

function Panel(props: {
  title: string
  footer?: string
  width: number
  height: number
  focused?: boolean
  tone?: Tone
  grow?: boolean
  children: JSX.Element
}) {
  const color = () => (props.tone ? TONE[props.tone] : props.focused ? PALETTE.borderFocus : PALETTE.border)
  return (
    <box
      border
      borderStyle="rounded"
      borderColor={color()}
      title={props.title}
      titleColor={props.focused ? TONE.title : TONE.dim}
      bottomTitle={props.footer || undefined}
      bottomTitleAlignment="right"
      width={props.width}
      height={props.grow ? undefined : props.height}
      flexGrow={props.grow ? 1 : 0}
      flexShrink={0}
      paddingX={1}
      flexDirection="column"
      backgroundColor={PALETTE.bg}
    >
      {props.children}
    </box>
  )
}

function Tiles(props: { s: ViewState; width: number }) {
  const list = () => (props.s.data ? tiles(props.s.data) : [])
  const w = () => Math.floor((props.width - 4) / 5)
  return (
    <box flexDirection="row" gap={1} height={4} flexShrink={0}>
      <Index each={list()}>
        {(t) => (
          <box
            border
            borderStyle="rounded"
            borderColor={t().tone === "faint" ? PALETTE.border : TONE[t().tone]}
            width={w()}
            flexGrow={1}
            height={4}
            paddingX={1}
            flexDirection="column"
          >
            <Lines
              lines={[
                [{ text: truncate(t().value, w() - 4), tone: t().tone, bold: true }],
                [
                  {
                    text: truncate(t().label.length <= w() - 4 ? t().label : t().short, w() - 4),
                    tone: "dim",
                  },
                ],
              ]}
            />
          </box>
        )}
      </Index>
    </box>
  )
}

function Column(props: { list: HomePanel[]; width: number; height: number }) {
  const shown = () => stack(props.list, props.height)
  return (
    <box flexDirection="column" width={props.width} height={props.height}>
      <Index each={shown()}>
        {(p, i) => (
          <Panel
            title={` ${p().panel.title} `}
            width={props.width}
            height={p().lines.length + 2}
            tone={p().panel.tone}
            grow={i === shown().length - 1}
          >
            <Lines lines={p().lines} />
          </Panel>
        )}
      </Index>
    </box>
  )
}

function Home(props: { s: ViewState; geo: Geometry }) {
  const body = () => props.geo.body
  const showTiles = () => body().h >= 22 && body().w >= 60
  const rest = () => Math.max(0, body().h - (showTiles() ? 4 : 2))
  const twoCols = () => body().w >= 96
  const leftW = () => (twoCols() ? Math.floor((body().w - 1) * 0.58) : body().w)
  const rightW = () => body().w - 1 - leftW()
  return (
    <Show when={props.s.data} fallback={<Lines lines={[[], [{ text: "  loading…", tone: "dim" }]]} />}>
      {(d: Accessor<Dashboard>) => (
        <Show
          when={!props.geo.compact}
          fallback={
            <Lines
              lines={[
                glanceLine(d(), body().w),
                [],
                ...stack(Object.values(panels(d(), body().w)), body().h + 6).flatMap(({ panel, lines }) => [
                  [{ text: panel.title, tone: "title" as Tone, bold: true }],
                  ...lines,
                ]),
              ].slice(0, body().h)}
            />
          }
        >
          <box flexDirection="column" width={body().w} height={body().h}>
            <Show
              when={showTiles()}
              fallback={<Lines lines={[padLine(glanceLine(d(), body().w), body().w), []]} />}
            >
              <Tiles s={props.s} width={body().w} />
            </Show>
            <Show
              when={twoCols()}
              fallback={
                <Column
                  list={(() => {
                    const p = panels(d(), body().w - 4)
                    return [p.short, p.attention, p.work, p.notes]
                  })()}
                  width={body().w}
                  height={rest()}
                />
              }
            >
              <box flexDirection="row" gap={1} height={rest()}>
                <Column
                  list={(() => {
                    const p = panels(d(), leftW() - 4)
                    return [p.short, p.work]
                  })()}
                  width={leftW()}
                  height={rest()}
                />
                <Column
                  list={(() => {
                    const p = panels(d(), rightW() - 4)
                    return [p.attention, p.notes]
                  })()}
                  width={rightW()}
                  height={rest()}
                />
              </box>
            </Show>
          </box>
        </Show>
      )}
    </Show>
  )
}

/**
 * Lines for a panel, or one line saying why they could not be drawn. A throw while rendering would leave the
 * screen on its last frame and stop every later pane switch, so a bad item costs one panel, not the UI.
 */
export function safeLines(draw: () => Line[]): Line[] {
  try {
    return draw()
  } catch (error) {
    return [[{ text: `could not draw this: ${(error as Error).message}`, tone: "fail" }]]
  }
}

function ListView(props: { s: ViewState; pane: ListPane; geo: Geometry }) {
  const item = () => props.s.items[props.s.selected]
  return (
    <Show
      when={!props.geo.compact}
      fallback={<Lines lines={safeLines(() => listLines(props.s, props.pane, props.geo.body))} />}
    >
      <box flexDirection={props.geo.detail?.side ? "row" : "column"} gap={props.geo.detail?.side ? 1 : 0}>
        <Panel
          title={panelTitle(props.pane, props.s)}
          footer={panelFooter(props.s)}
          width={props.geo.list.w}
          height={props.geo.list.h}
          focused
        >
          <Lines lines={safeLines(() => listLines(props.s, props.pane, inner(props.geo.list)))} />
        </Panel>
        <Show when={props.geo.detail}>
          {(dt: Accessor<Size & { side: boolean }>) => (
            <Panel
              title={item() ? ` ${truncate(item()?.name ?? "", dt().w - 6)} ` : " Details "}
              width={dt().w}
              height={dt().h}
            >
              <Lines lines={safeLines(() => detailLines(item(), props.pane, inner(dt()), props.s.opts))} />
            </Panel>
          )}
        </Show>
      </box>
    </Show>
  )
}

function Help(props: { geo: Geometry }) {
  const w = () => helpWidth(props.geo.cols)
  const lines = () => helpLines(w() - 6, props.geo.rows - 4)
  const h = () => Math.min(lines().length + 2, Math.max(3, props.geo.rows - 2))
  return (
    <box
      position="absolute"
      zIndex={10}
      left={Math.max(0, Math.floor((props.geo.cols - w()) / 2))}
      top={Math.max(0, Math.floor((props.geo.rows - h()) / 2))}
      width={w()}
      height={h()}
      border
      borderStyle="rounded"
      borderColor={PALETTE.borderFocus}
      title=" Keys "
      titleColor={TONE.title}
      bottomTitle=" any key closes "
      bottomTitleAlignment="right"
      paddingX={2}
      flexDirection="column"
      backgroundColor={PALETTE.surface}
    >
      <Lines lines={lines().slice(0, h() - 2)} />
    </box>
  )
}

export function Screen(props: { s: ViewState; geo: Geometry }) {
  const footerKeys = () => props.s.pane === "home" || !props.geo.detail
  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={PALETTE.bg}>
      <box height={1} backgroundColor={PALETTE.surface} flexShrink={0}>
        <Lines lines={[headerLine(props.s, props.geo.cols)]} />
      </box>
      <box height={props.geo.tabRows} paddingX={props.geo.margin} flexDirection="column" flexShrink={0}>
        <Lines lines={tabLines(props.s.pane, props.s.data, props.geo.body.w, props.geo.compact)} />
      </box>
      <box height={props.geo.body.h} paddingX={props.geo.margin} flexDirection="column" flexShrink={0}>
        <Show when={props.s.pane !== "home"} fallback={<Home s={props.s} geo={props.geo} />}>
          <ListView s={props.s} pane={props.s.pane as ListPane} geo={props.geo} />
        </Show>
      </box>
      <box height={1} backgroundColor={PALETTE.surface} flexShrink={0}>
        <Lines lines={[footerLine(props.s, props.geo.cols, footerKeys())]} />
      </box>
      <Show when={props.s.help}>
        <Help geo={props.geo} />
      </Show>
    </box>
  )
}

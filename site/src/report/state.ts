// State of the report being rendered, shared by the builder and the primitives. Rendering is synchronous, so the
// builder sets it before each render; it lives on globalThis so a second copy of this module still sees it.

export interface DiagramResult {
  light?: string
  dark?: string
  error?: string
}

export interface RenderState {
  // Mermaid source by hash: what the primitives asked for, and what was rendered.
  needed: Map<string, string>
  diagrams: Map<string, DiagramResult>
  // False when no Chrome was found: diagrams show their source instead.
  canRenderDiagrams: boolean
  figures: number
}

const KEY = Symbol.for("wheelhouse.report.state")
type Holder = { [KEY]?: RenderState }

export function newState(canRenderDiagrams: boolean): RenderState {
  return { needed: new Map(), diagrams: new Map(), canRenderDiagrams, figures: 0 }
}

export function setState(state: RenderState | undefined) {
  ;(globalThis as Holder)[KEY] = state
}

export function getState(): RenderState {
  const holder = globalThis as Holder
  holder[KEY] ??= newState(false)
  return holder[KEY]
}

export function hashText(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 16)
}

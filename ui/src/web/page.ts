// The web page's HTML and styles, in the terminal UI's colours (theme.ts). The script (client.ts) fills it in.

import { BG, PALETTE, TONE } from "../theme.ts"

const vars = [
  ...Object.entries(PALETTE).map(([k, v]) => `--${k}:${v};`),
  ...Object.entries(TONE).map(([k, v]) => `--tone-${k}:${v};`),
  ...Object.entries(BG).map(([k, v]) => `--bg-${k}:${v};`),
].join("")

const tones = Object.keys(TONE)
  .map((t) => `.t-${t}{color:var(--tone-${t})}`)
  .join("")
const bgs = Object.keys(BG)
  .map((b) => `.bg-${b}{background:var(--bg-${b})}`)
  .join("")

const CSS = `
:root{${vars}color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);
  font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
.mono,pre,code,td{font-family:"JetBrains Mono","SF Mono",Menlo,Consolas,monospace;font-size:13px}
button{font:inherit;color:var(--text);background:var(--raised);border:1px solid var(--border);border-radius:6px;
  padding:3px 10px;cursor:pointer}
button:hover{border-color:var(--borderFocus)}
button.on{background:var(--selection);border-color:var(--borderFocus)}
kbd{font-family:inherit;color:var(--teal);font-weight:700}
#app{display:grid;grid-template-rows:auto auto 1fr auto;height:100vh}
header{display:flex;align-items:center;gap:10px;padding:6px 14px;background:var(--surface)}
.brand{background:var(--accent);color:var(--ink);font-weight:700;padding:1px 8px;border-radius:4px}
.name{color:var(--tone-title);font-weight:700}
.pill{color:var(--muted);background:var(--raised);padding:0 8px;border-radius:4px;font-size:12px}
.grow{flex:1}
.status{color:var(--muted);font-size:13px}
nav{display:flex;gap:2px;padding:0 14px;border-bottom:1px solid var(--border)}
nav a{padding:8px 12px;color:var(--muted);text-decoration:none;border-bottom:2px solid transparent}
nav a .n{color:var(--faint);margin-right:6px}
nav a.on{color:var(--tone-title);border-bottom-color:var(--accent);font-weight:600}
nav a.on .n{color:var(--teal)}
main{min-height:0;overflow:hidden;padding:12px 14px}
.list{display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,36%);gap:12px;height:100%}
.box{border:1px solid var(--border);border-radius:8px;background:var(--bg);min-height:0;display:flex;flex-direction:column}
.box.focus{border-color:var(--borderFocus)}
.box h2{margin:0;padding:6px 12px;font-size:13px;font-weight:600;color:var(--tone-title);
  border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center}
.box h2 .sub{color:var(--muted);font-weight:400}
.tools{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--border)}
.tools input{flex:1;min-width:120px;background:var(--surface);color:var(--text);border:1px solid var(--border);
  border-radius:6px;padding:4px 8px;font:inherit}
.tools input:focus{outline:none;border-color:var(--borderFocus)}
.scroll{overflow:auto;min-height:0;flex:1}
table{border-collapse:collapse;width:100%}
th{position:sticky;top:0;background:var(--bg);text-align:left;color:var(--faint);font-weight:700;font-size:11px;
  padding:4px 8px;white-space:nowrap}
td{padding:2px 8px;white-space:nowrap;max-width:0;overflow:hidden;text-overflow:ellipsis;cursor:default}
td.icon{font-weight:700;overflow:visible;text-overflow:clip;padding-right:0}
td.r,th.r{text-align:right}
tr.sel td{background:var(--selection)}
tbody tr:hover td{background:var(--raised)}
tbody tr.sel:hover td{background:var(--selection)}
.empty{color:var(--muted);padding:16px}
.detail{padding:10px 12px;overflow:auto}
.detail dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:0}
.detail dt{color:var(--muted)}
.detail dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.detail .actions{display:flex;flex-direction:column;gap:6px;margin-top:14px;padding-top:10px;
  border-top:1px solid var(--border)}
.detail .actions div{display:flex;gap:8px;align-items:center}
.detail .actions code{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
.home{display:flex;flex-direction:column;gap:12px;height:100%;overflow:auto}
.tiles{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px}
.tile{border:1px solid var(--border);border-radius:8px;padding:8px 12px}
.tile b{display:block;font-size:20px}
.tile span{color:var(--muted);font-size:12px}
.cols{display:grid;grid-template-columns:minmax(0,58fr) minmax(0,42fr);gap:12px}
.cols>div{display:flex;flex-direction:column;gap:12px}
.panel pre{margin:0;padding:8px 12px;white-space:pre-wrap;overflow-wrap:anywhere}
footer{display:flex;gap:14px;padding:4px 14px;background:var(--surface);color:var(--muted);font-size:12px;
  flex-wrap:wrap}
footer .msg{color:var(--teal)}
footer .err{color:var(--red)}
.b{font-weight:700}
${tones}${bgs}
@media (max-width:900px){.list{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) auto}
  .tiles{grid-template-columns:repeat(2,1fr)}.cols{grid-template-columns:1fr}}
`

export function page(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>wheelhouse</title><style>${CSS}</style></head>
<body><div id="app">
<header><span class="brand">◆ wheelhouse</span><span class="name" id="ops"></span><span id="pills"></span>
<span class="grow"></span><span class="status" id="status">loading…</span>
<button id="refresh" title="read everything again, git state included (r)">Refresh</button></header>
<nav id="tabs"></nav>
<main id="main"></main>
<footer id="footer"></footer>
</div><script type="module" src="/app.js"></script></body></html>`
}

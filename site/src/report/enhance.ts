// The browser half of DataTable: a small, dependency-free script that finds every table[data-wh-table] and adds
// chip filters, a search box, sortable headers, "show all" past a page size, and a live row count. The table is
// complete without it (every row rendered on the server); the kernel inlines this into a report page only when the
// page has such a table. Idempotent: a table it has wired is marked data-wh-ready and left alone the next time.

export const ENHANCE_JS: string = String.raw`(() => {
  if (typeof document === "undefined") return;
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const kids = (node, tag) => (node ? Array.from(node.children).filter((c) => c.tagName === tag) : []);
  const asNumber = (s) => {
    const t = s.replace(/[\s,_]/g, "").replace(/\u2212/g, "-").replace(/%$/, "");
    return t === "" || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? NaN : Number(t);
  };
  const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  let uid = 0;

  const wire = (table) => {
    if (table.hasAttribute("data-wh-ready")) return;
    table.setAttribute("data-wh-ready", "");
    const tbody = table.querySelector("tbody");
    if (!tbody) return;
    const rows = kids(tbody, "TR");
    const index = new Map(rows.map((r, i) => [r, i]));
    const heads = Array.from(table.querySelectorAll("thead th"));
    const keys = heads.map((th) => th.getAttribute("data-wh-key") || "");
    const filterKeys = (table.getAttribute("data-wh-filter") || "").split(/\s+/).filter(Boolean);
    const page = Math.max(0, parseInt(table.getAttribute("data-wh-page-size") || "", 10) || 0);
    const wantSearch = table.hasAttribute("data-wh-search");
    const wantSort = table.hasAttribute("data-wh-sort");
    const id = table.id || "wh-table-" + ++uid;
    if (!table.id) table.id = id;
    const state = { q: "", all: false, sel: new Map(filterKeys.map((k) => [k, new Set()])) };

    const host = (table.closest && table.closest(".wh-datatable")) || null;
    const scroller = host ? host.querySelector(".wh-dt-scroll") || table : table.parentElement || table;
    const controls = el("div", "wh-dt-controls");
    const foot = el("div", "wh-dt-foot");
    const count = el("p", "wh-dt-count");
    count.setAttribute("aria-live", "polite");
    const more = el("button", "wh-dt-more");
    more.type = "button";
    more.setAttribute("aria-controls", id);
    foot.append(count, more);

    if (wantSearch) {
      const label = el("label", "wh-dt-search");
      const input = el("input");
      input.type = "search";
      input.placeholder = "Search rows";
      input.setAttribute("aria-label", "Search rows");
      input.setAttribute("aria-controls", id);
      input.addEventListener("input", () => {
        state.q = input.value || "";
        apply();
      });
      label.append(input);
      controls.append(label);
    }

    const chipGroups = [];
    for (const key of filterKeys) {
      const tally = new Map();
      for (const r of rows) {
        const v = r.getAttribute("data-" + key) || "";
        if (v !== "") tally.set(v, (tally.get(v) || 0) + 1);
      }
      if (tally.size < 2) continue;
      const i = keys.indexOf(key);
      const name = i >= 0 ? (heads[i].textContent || "").trim() : key;
      const group = el("div", "wh-dt-group");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Filter by " + name);
      group.append(el("span", "wh-dt-group-label", name));
      const all = el("button", "wh-dt-chip", "All");
      all.type = "button";
      group.append(all);
      const chips = [];
      for (const v of Array.from(tally.keys()).sort(collate.compare)) {
        const b = el("button", "wh-dt-chip");
        b.type = "button";
        b.append(el("span", "", v), el("span", "wh-dt-chip-n", String(tally.get(v))));
        b.addEventListener("click", () => {
          const set = state.sel.get(key);
          if (set.has(v)) set.delete(v);
          else set.add(v);
          apply();
        });
        chips.push([v, b]);
        group.append(b);
      }
      all.addEventListener("click", () => {
        state.sel.get(key).clear();
        apply();
      });
      chipGroups.push({ key, all, chips });
      controls.append(group);
    }

    if (wantSort) {
      let sortCol = -1;
      let dir = "none";
      heads.forEach((th, col) => {
        th.setAttribute("aria-sort", "none");
        const b = el("button", "wh-dt-sort");
        b.type = "button";
        while (th.firstChild) b.append(th.firstChild);
        b.append(el("span", "wh-dt-sort-mark"));
        th.append(b);
        b.addEventListener("click", () => {
          dir = sortCol === col && dir === "ascending" ? "descending" : "ascending";
          sortCol = col;
          heads.forEach((h, j) => h.setAttribute("aria-sort", j === col ? dir : "none"));
          const val = (r) => {
            const c = r.children[col];
            if (!c) return "";
            const raw = c.getAttribute("data-wh-value");
            return (raw != null ? raw : c.textContent || "").trim();
          };
          const vals = new Map(rows.map((r) => [r, val(r)]));
          const filled = Array.from(vals.values()).filter((v) => v !== "");
          const numeric = filled.length > 0 && filled.every((v) => !Number.isNaN(asNumber(v)));
          const sign = dir === "ascending" ? 1 : -1;
          const sorted = rows.slice().sort((a, b2) => {
            const x = vals.get(a);
            const y = vals.get(b2);
            if (x === "" || y === "") return x === y ? index.get(a) - index.get(b2) : x === "" ? 1 : -1;
            const c = numeric ? asNumber(x) - asNumber(y) : collate.compare(x, y);
            return c ? c * sign : index.get(a) - index.get(b2);
          });
          for (const r of sorted) tbody.append(r);
          rows.splice(0, rows.length, ...sorted);
          apply();
        });
      });
    }

    more.addEventListener("click", () => {
      state.all = true;
      apply();
    });

    const total = rows.length;
    const apply = () => {
      const terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
      let matched = 0;
      let shown = 0;
      for (const r of rows) {
        let ok = true;
        for (const [k, set] of state.sel) {
          if (set.size && !set.has(r.getAttribute("data-" + k) || "")) {
            ok = false;
            break;
          }
        }
        if (ok && terms.length) {
          const text = (r.textContent || "").toLowerCase();
          ok = terms.every((t) => text.includes(t));
        }
        if (ok) matched++;
        const visible = ok && (!page || state.all || matched <= page);
        if (visible) {
          shown++;
          r.removeAttribute("hidden");
        } else r.setAttribute("hidden", "");
      }
      for (const g of chipGroups) {
        const set = state.sel.get(g.key);
        g.all.setAttribute("aria-pressed", String(set.size === 0));
        for (const [v, b] of g.chips) b.setAttribute("aria-pressed", String(set.has(v)));
      }
      count.textContent = shown + " of " + total + " rows";
      if (matched > shown) {
        more.textContent = "Show all " + matched;
        more.removeAttribute("hidden");
      } else more.setAttribute("hidden", "");
    };

    if (controls.children.length) scroller.parentNode.insertBefore(controls, scroller);
    if (scroller.nextSibling) scroller.parentNode.insertBefore(foot, scroller.nextSibling);
    else scroller.parentNode.append(foot);
    table.classList.add("wh-dt-live");
    apply();
  };

  const run = () => {
    for (const table of Array.from(document.querySelectorAll("table[data-wh-table]"))) {
      try {
        wire(table);
      } catch (e) {
        // A table that cannot be wired stays as it was rendered: complete, just not interactive.
      }
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
  else run();
})();
`

/** Whether a rendered report needs ENHANCE_JS: it has at least one DataTable. */
export function needsEnhance(html: string): boolean {
  return html.includes("data-wh-table")
}

// A comparison made for this design: each option against the same needs, with a mark a reader can scan and a
// note that says why. Specific to this report; it lives in its folder, not in the shared primitives.

type Fit = "yes" | "partly" | "no"

export interface Option {
  name: string
  note: string
  chosen?: boolean
  fit: Record<string, Fit>
}

const MARK: Record<Fit, { symbol: string; label: string }> = {
  yes: { symbol: "●", label: "yes" },
  partly: { symbol: "◐", label: "partly" },
  no: { symbol: "○", label: "no" },
}

export default function Options({ needs, options }: { needs: string[]; options: Option[] }) {
  return (
    <div className="wh-table options">
      <table>
        <thead>
          <tr>
            <th>Option</th>
            {needs.map((n) => (
              <th key={n} className="options-need">
                {n}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {options.map((o) => (
            <tr key={o.name} className={o.chosen ? "options-chosen" : undefined}>
              <th scope="row">
                <span className="options-name">
                  {o.name}
                  {o.chosen ? <span className="wh-tag">proposed</span> : null}
                </span>
                <span className="options-note">{o.note}</span>
              </th>
              {needs.map((n) => {
                const f = o.fit[n] ?? "no"
                return (
                  <td key={n} className={`options-fit options-${f}`}>
                    <span aria-hidden="true">{MARK[f].symbol}</span>
                    <span className="visually-hidden">{MARK[f].label}</span>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

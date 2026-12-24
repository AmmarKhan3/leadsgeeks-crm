// Loading outlines: the shape of a page while its data is on the way, so nothing jumps when it arrives.
// Server components (no state); the blocks are styled by ".sk" in globals.css.

export function Sk({ w = "100%", h = 12, round, style }: { w?: number | string; h?: number | string; round?: boolean; style?: React.CSSProperties }) {
  return <span className={`sk ${round ? "round" : ""}`} style={{ width: w, height: h, ...style }} aria-hidden />;
}

/** Page title block, the same height as PageHead. */
export function SkHead({ eyebrow, sub, button }: { eyebrow?: boolean; sub?: boolean; button?: boolean }) {
  return (
    <div className="page-head" aria-busy="true" aria-label="Loading">
      <div className="stack" style={{ gap: 8 }}>
        {eyebrow ? <Sk w={140} h={11} /> : null}
        <Sk w={260} h={30} />
        {sub ? <Sk w={180} h={13} /> : null}
      </div>
      <div className="spacer" />
      {button ? <Sk w={140} h={36} /> : null}
    </div>
  );
}

/** A row of number cards (Stat). */
export function SkStats({ n, cls }: { n: number; cls?: string }) {
  return (
    <div className={`grid ${cls ?? `c${n}`}`}>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="card stat">
          <Sk w={90} h={11} />
          <Sk w={70} h={30} />
          <Sk w="80%" h={12} />
        </div>
      ))}
    </div>
  );
}

/** A table inside a card: header row and n rows. */
export function SkTable({ rows = 8, cols = 6, title, bare }: { rows?: number; cols?: number; title?: boolean; bare?: boolean }) {
  const body = (
    <div className="tablewrap">
      <table className="tbl">
        <thead>
          <tr>{Array.from({ length: cols }, (_, i) => <th key={i}><Sk w={i ? 60 : 90} h={10} /></th>)}</tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, r) => (
            <tr key={r}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c}>{c === 0 ? <div className="stack" style={{ gap: 6 }}><Sk w={150} h={13} /><Sk w={90} h={10} /></div> : <Sk w={c % 2 ? 70 : 100} h={12} />}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  if (bare) return body;
  return (
    <div className="card">
      {title ? <div className="card-h"><Sk w={140} h={16} /></div> : null}
      {body}
    </div>
  );
}

/** A card with a title and a few lines of text. */
export function SkCard({ lines = 4, h }: { lines?: number; h?: number }) {
  return (
    <div className="card" style={h ? { minHeight: h } : undefined}>
      <div className="card-h"><Sk w={140} h={16} /></div>
      <div className="card-b stack" style={{ gap: 12 }}>
        {Array.from({ length: lines }, (_, i) => <Sk key={i} w={`${90 - ((i * 17) % 40)}%`} h={12} />)}
      </div>
    </div>
  );
}

// Reading an uploaded spreadsheet in the browser. The xlsx library is passed in (it is loaded only when a file is
// chosen), so this has no imports and the unit tests can run it with the library directly.

/** One tab: its rows with text, and for each row the row number a spreadsheet program shows for it. */
export type SheetRows = { name: string; rows: string[][]; rowNumbers: number[] };

type XlsxLike = {
  read: (data: unknown, opts: { type: "string" | "array"; raw?: boolean }) => { SheetNames: string[]; Sheets: Record<string, Record<string, unknown>> };
  utils: {
    sheet_to_json: (ws: unknown, opts: { header: 1; raw: false; defval: ""; blankrows: true }) => unknown[][];
    decode_range: (ref: string) => { s: { r: number; c: number }; e: { r: number; c: number } };
  };
};

/**
 * Every tab of the file that holds data (at least one cell with text), in workbook order. A .csv is one tab.
 * The admin picks a tab when there is more than one; the others are not read. Blank rows are dropped, but every
 * row keeps the number the spreadsheet shows for it (blank rows above, between, and a used range that does not
 * start at row 1 included; in a .csv a quoted line break stays inside its row, as spreadsheet programs show it).
 */
export function readSheets(XLSX: XlsxLike, data: ArrayBuffer | string, isCsv: boolean): SheetRows[] {
  const wb = isCsv ? XLSX.read(typeof data === "string" ? data : new TextDecoder().decode(data), { type: "string", raw: true }) : XLSX.read(data, { type: "array" });
  return wb.SheetNames.flatMap((name) => {
    const ws = wb.Sheets[name];
    if (!ws) return [];
    const ref = typeof ws["!ref"] === "string" ? (ws["!ref"] as string) : "";
    if (!ref) return [];
    // blank rows are read too (blankrows: true), so the n-th row read is spreadsheet row (first row of the range + n)
    const first = XLSX.utils.decode_range(ref).s.r + 1;
    const all = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: true }).map((r) => r.map((c) => String(c ?? "")));
    const rows: string[][] = [];
    const rowNumbers: number[] = [];
    all.forEach((r, i) => {
      if (r.some((c) => c.trim())) {
        rows.push(r);
        rowNumbers.push(first + i);
      }
    });
    return rows.length ? [{ name, rows, rowNumbers }] : [];
  });
}

// Reading an uploaded spreadsheet in the browser. The xlsx library is passed in (it is loaded only when a file is
// chosen), so this has no imports and the unit tests can run it with the library directly.

export type SheetRows = { name: string; rows: string[][] };

type XlsxLike = {
  read: (data: unknown, opts: { type: "string" | "array"; raw?: boolean }) => { SheetNames: string[]; Sheets: Record<string, unknown> };
  utils: { sheet_to_json: (ws: unknown, opts: { header: 1; raw: false; defval: ""; blankrows: false }) => unknown[][] };
};

/**
 * Every tab of the file that holds data (at least one cell with text), in workbook order. A .csv is one tab.
 * The admin picks a tab when there is more than one; the others are not read.
 */
export function readSheets(XLSX: XlsxLike, data: ArrayBuffer | string, isCsv: boolean): SheetRows[] {
  const wb = isCsv ? XLSX.read(typeof data === "string" ? data : new TextDecoder().decode(data), { type: "string", raw: true }) : XLSX.read(data, { type: "array" });
  return wb.SheetNames.flatMap((name) => {
    const ws = wb.Sheets[name];
    if (!ws) return [];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "", blankrows: false }).map((r) => r.map((c) => String(c ?? "")));
    return rows.some((r) => r.some((c) => c.trim())) ? [{ name, rows }] : [];
  });
}

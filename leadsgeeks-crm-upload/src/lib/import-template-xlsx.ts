import * as XLSX from "xlsx";
import { templateColumns } from "@/lib/import-template";

const colName = (i: number) => XLSX.utils.encode_col(i);
const xmlEsc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Builds the import template .xlsx (Clients sheet, header on row 2, dropdowns) from the app's own lists. */
export function buildTemplate(team: string[]): Buffer {
  const cols = templateColumns(team);
  const LAST_ROW = 500;

  const aoa: (string | null)[][] = [
    ["LeadsGeeks client import · one row per client · columns marked * are required · then Admin → Import in the CRM"],
    cols.map((c) => c.header),
    cols.map((c) => c.hint),
    cols.map((c) => c.example || null),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = cols.map((c) => ({ wch: c.width ?? 18 }));

  // Lists that are too long (or contain commas) for an inline dropdown go on a Lists sheet.
  const listsAoa: string[][] = [];
  const validations: string[] = [];
  cols.forEach((c, i) => {
    if (!c.list?.length) return;
    const range = `${colName(i)}4:${colName(i)}${LAST_ROW}`;
    const inline = `"${c.list.join(",")}"`;
    let formula: string;
    if (inline.length <= 255 && !c.list.some((v) => v.includes(",") || v.includes('"'))) {
      formula = xmlEsc(inline);
    } else {
      const lc = listsAoa.length ? listsAoa[0].length : 0;
      if (!listsAoa.length) listsAoa.push([]);
      listsAoa[0][lc] = c.header;
      c.list.forEach((v, r) => {
        listsAoa[r + 1] = listsAoa[r + 1] ?? [];
        listsAoa[r + 1][lc] = v;
      });
      formula = `Lists!$${colName(lc)}$2:$${colName(lc)}$${c.list.length + 1}`;
    }
    validations.push(
      `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorStyle="warning" errorTitle="Not in the list" error="Pick a value from the dropdown." sqref="${range}"><formula1>${formula}</formula1></dataValidation>`,
    );
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Clients");
  if (listsAoa.length) {
    for (let r = 0; r < listsAoa.length; r++) listsAoa[r] = Array.from({ length: listsAoa[0].length }, (_, k) => listsAoa[r]?.[k] ?? "");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(listsAoa), "Lists");
  }
  const raw = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  // SheetJS community edition does not write dropdowns, so add <dataValidations> to the Clients sheet XML.
  const zip = XLSX.CFB.read(raw, { type: "buffer" });
  const idx = zip.FullPaths.findIndex((p: string) => p.endsWith("xl/worksheets/sheet1.xml"));
  const entry = idx >= 0 ? zip.FileIndex[idx] : null;
  if (!entry) throw new Error("Template sheet not found");
  if (entry?.content && validations.length) {
    let xml = Buffer.from(entry.content as Uint8Array).toString("utf8");
    const block = `<dataValidations count="${validations.length}">${validations.join("")}</dataValidations>`;
    // must sit right after </sheetData> (before pageMargins etc.) to keep Excel happy
    xml = xml.includes("</mergeCells>") ? xml.replace("</mergeCells>", `</mergeCells>${block}`) : xml.replace("</sheetData>", `</sheetData>${block}`);
    entry.content = Buffer.from(xml, "utf8");
    entry.size = entry.content.length;
  }
  const out = XLSX.CFB.write(zip, { type: "buffer", fileType: "zip" }) as Buffer;

  return out;
}

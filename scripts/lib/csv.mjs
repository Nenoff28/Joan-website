// Minimal CSV helpers for review files that people open and save in Excel.
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

function quote(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** UTF-8 BOM + comma separated, so Excel shows Cyrillic correctly. */
export function toCsv(rows, columns) {
  return BYTE_ORDER_MARK + [columns.join(","), ...rows.map((row) => columns.map((column) => quote(row[column])).join(","))].join("\r\n") + "\r\n";
}

/** Parses RFC 4180 CSV; the delimiter (`,` or `;` from a Bulgarian Excel) is taken from the header line. */
export function parseCsv(text) {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const headerLine = source.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = headerLine.includes(";") && !headerLine.includes(",") ? ";" : ",";
  const records = [];
  let record = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
    } else if (character === '"') quoted = true;
    else if (character === delimiter) { record.push(field); field = ""; }
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      record.push(field); records.push(record); record = []; field = "";
    } else field += character;
  }
  if (field || record.length) { record.push(field); records.push(record); }
  const [header = [], ...body] = records.filter((item) => item.some((value) => value !== ""));
  return body.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index] ?? ""])));
}

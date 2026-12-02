import { ansiCmd } from "@webhare/cli";
import { inspect } from "node:util";
import { isMoney, isTemporalInstant, isTemporalPlainDate, isTemporalPlainDateTime, isTemporalPlainTime, isTemporalZonedDateTime } from "@webhare/std";
import type { ValidationMessage, ValidationResult } from "../devsupport/validation";

function formatMsgNoType(msg: ValidationMessage): string {
  return `${msg.resourcename}:${msg.line}:${msg.col}: ${msg.message}`;
}
export function logValidationResultToConsole(res: ValidationResult) {
  const prologues = {
    error: ansiCmd("red") + "ERR:  " + ansiCmd("reset"),
    warning: ansiCmd("yellow") + "WARN: " + ansiCmd("reset"),
    hint: "HINT: "
  };

  for (const msg of res.messages)
    console.log(`${prologues[msg.type]}${formatMsgNoType(msg)}`);
}

function formatTableCell(value: unknown): string {
  if (value === null || value === undefined)
    return "";
  if (typeof value === "string")
    return value.replaceAll(/\r\n?|\n/g, "⏎"); //keep every row on one line
  if (value instanceof Date)
    return value.toISOString();
  if (isTemporalInstant(value) || isTemporalPlainDate(value) || isTemporalPlainDateTime(value) || isTemporalPlainTime(value) || isTemporalZonedDateTime(value) || isMoney(value))
    return value.toString();
  if (typeof value === "object")
    return inspect(value, { breakLength: Infinity, colors: false });
  return String(value);
}

const graphemeSegmenter = new Intl.Segmenter();

/** Get the (approximate) number of terminal columns a string takes: full-width characters and emoji take two, combining marks none */
function getDisplayWidth(text: string): number {
  if (/^[\x20-\x7e]*$/.test(text)) //plain ASCII
    return text.length;

  let width = 0;
  for (const { segment } of graphemeSegmenter.segment(text))
    width += /^[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]|^\p{Emoji_Presentation}|\uFE0F/u.test(segment) ? 2 : 1;
  return width;
}

/** Format rows as a table with aligned columns, as a replacement for console.table. Columns containing only numbers (including bigints and Money) are aligned to the right.
 *  Newlines in strings are shown as '⏎'. Full-width characters and emoji are counted as two columns
 * @param rows - Rows to format
 * @param columns - Columns to show. Defaults to all properties of the rows, in order of appearance
 * @returns The table, without a trailing newline (for console.log)
 */
export function formatTable(rows: ReadonlyArray<object>, columns?: readonly string[]): string {
  const records = rows as ReadonlyArray<Record<string, unknown>>;
  columns ??= [...new Set(records.flatMap(row => Object.keys(row)))];
  if (!records.length || !columns.length)
    return "";

  const toCell = (text: string) => ({ text, width: getDisplayWidth(text) });
  const header = columns.map(toCell);
  const cells = records.map(row => columns.map(col => toCell(formatTableCell(row[col]))));
  //Not Math.max(...cells), spreading hundreds of thousands of rows into arguments overflows the stack
  const widths = header.map((col, idx) => cells.reduce((max, row) => Math.max(max, row[idx].width), col.width));
  const rightAlign = columns.map(col => records.every(row => row[col] === null || row[col] === undefined || typeof row[col] === "number" || typeof row[col] === "bigint" || isMoney(row[col])));
  const formatRow = (row: Array<{ text: string; width: number }>) => row.map((cell, idx) => {
    const padding = " ".repeat(widths[idx] - cell.width);
    return rightAlign[idx] ? padding + cell.text : cell.text + padding;
  }).join("  ").trimEnd();
  return [formatRow(header), ...cells.map(formatRow)].join("\n");
}

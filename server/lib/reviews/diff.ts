export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

const MAX_COMPARED_PAIRS = 4_000_000;

const linesOf = (text: string): string[] => text.replaceAll("\r\n", "\n").split("\n");
const sameLine = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");
const as = (kind: DiffLine["kind"], lines: string[]): DiffLine[] => lines.map((text) => ({ kind, text }));

export function diffLines(before: string | null, after: string | null): DiffLine[] {
  const a = before === null ? [] : linesOf(before);
  const b = after === null ? [] : linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && sameLine(a[start], b[start])) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && sameLine(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
  return [
    ...as("same", b.slice(0, start)),
    ...diffMiddle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...as("same", b.slice(b.length - end)),
  ];
}

function diffMiddle(a: string[], b: string[]): DiffLine[] {
  if (a.length * b.length > MAX_COMPARED_PAIRS) return [...as("del", a), ...as("add", b)];
  const common = commonLengths(a, b);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && sameLine(a[i], b[j])) {
      out.push({ kind: "same", text: b[j] });
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) {
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  return out;
}

function commonLengths(a: string[], b: string[]): Uint32Array[] {
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = sameLine(a[i], b[j]) ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  return common;
}

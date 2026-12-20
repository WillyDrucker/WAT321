// Comment shapes for the audit scan: which lines are comments, where
// each comment block starts and how long it runs, and which block is a
// file's module header.

export const isCommentLine = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);

/** Every comment block as [startLine, lineCount]. A block comment runs
 * from its opening line to the line that closes it, and a run of
 * whole-line `//` comments is one block. */
export function commentBlocks(src) {
  const out = [];
  const ls = src.split(/\r?\n/);
  for (let i = 0; i < ls.length; i++) {
    if (/^\s*\/\*/.test(ls[i])) {
      let j = i;
      while (j < ls.length && !ls[j].includes("*/")) j++;
      out.push([i + 1, j - i + 1]);
      i = j;
    } else if (/^\s*\/\//.test(ls[i])) {
      let j = i;
      while (j + 1 < ls.length && /^\s*\/\//.test(ls[j + 1])) j++;
      out.push([i + 1, j - i + 1]);
      i = j;
    }
  }
  return out;
}

/** The module header: the first comment block ahead of the first line
 * of non-import code. Null when the file opens with code. */
export function moduleHeader(src, blocks) {
  const ls = src.split(/\r?\n/);
  let firstCode = ls.length + 1;
  let inImport = false;
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (/^#!/.test(l)) continue;
    if (inImport) {
      if (/;\s*$/.test(l)) inImport = false;
      continue;
    }
    if (/^\s*$/.test(l) || isCommentLine(l)) continue;
    if (/^import\b/.test(l)) {
      inImport = !/;\s*$/.test(l);
      continue;
    }
    firstCode = i + 1;
    break;
  }
  return blocks.find(([start]) => start < firstCode) ?? null;
}

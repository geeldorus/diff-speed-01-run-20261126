// A faster drop-in for makefun-diff 1.0.0 (MIT).
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// the same input: the same line splitting, the same common prefix and suffix,
// the same Myers greedy search with make.fun's tie-break (furthest into the
// old text; a deletion wins a tie; never past either text's end; no edge
// pruning; every equal run followed as far as it goes), and the same patch
// format. The house baseline's vendor/makefun-diff/index.js states the rule;
// this file re-implements it, it does not import it.
//
// The speed comes from the search's shape, not from a different script:
//   - lines are interned to small integers once, so every comparison inside
//     the search is an integer compare on flat Int32Arrays;
//   - the search keeps only the furthest x per diagonal per d (one Int32Array
//     row per d, stored as x+1 so a zero-filled row means "dead diagonal",
//     no path objects at all) and rebuilds the script by walking the rows
//     back down, recomputing each step's choice with the same rule;
//   - tokenising, the prefix/suffix strip and the patch writer stay linear.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

// ---------------------------------------------------------------- Myers's search
//
// A and B are Int32Arrays of interned line ids, lengths n and m (the middle
// slices after the common prefix and suffix). Positions are counts of lines
// consumed, x in [0, n] and y = x - k in [0, m] on diagonal k = x - y.
// rows[d] is an Int32Array(2d+1), index k+d, holding x+1 for the furthest
// point a path of d edits reaches on k after its snake, or 0 when that
// diagonal is dead. A stored 0 is only ever "dead": a live x is >= 0, so
// x+1 >= 1, and a fresh row comes zero-filled.

/**
 * The furthest points of the greedy search: { D, rows }. The first d whose
 * row reaches (n, m) is the search's end, the first diagonal k in ascending
 * order to do so the script's end.
 */
function myers(A, B, n, m) {
  const rows = [];
  let row = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && A[x] === B[y]) { x++; y++; }
  row[0] = x + 1;
  rows.push(row);
  if (x === n && y === m) return { D: 0, rows };
  for (let d = 1; d <= n + m; d++) {
    const prev = rows[d - 1];
    row = new Int32Array(2 * d + 1);
    // Diagonal k, index k+d. The deletion's candidate reaches from diagonal
    // k-1 (prev index idx-2), the insertion's from diagonal k+1 (prev index
    // idx); a move past the end of either text is no candidate, and a dead
    // diagonal none either. The two edge diagonals have one candidate each.
    for (let k = -d; k <= d; k += 2) {
      const idx = k + d;
      let byDel = -2;
      let byIns = -2;
      let xDel = 0;
      let xIns = 0;
      if (k > -d) {
        const s = prev[idx - 2];
        if (s !== 0 && s - 1 < n) { byDel = s - 1; xDel = s; }
      }
      if (k < d) {
        const s = prev[idx];
        if (s !== 0 && s - 1 - k <= m) { byIns = s - 2; xIns = s - 1; }
      }
      if (byDel === -2 && byIns === -2) continue;
      // make.fun's tie-break: the candidate further into the old text, and
      // the deletion when both reach one point (byDel >= byIns).
      let xx = byDel >= byIns ? xDel : xIns;
      let yy = xx - k;
      while (xx < n && yy < m && A[xx] === B[yy]) { xx++; yy++; }
      row[idx] = xx + 1;
      if (xx === n && yy === m) { rows.push(row); return { D: d, rows }; }
    }
    rows.push(row);
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * The runs of the edit script of A into B: [{ kind, count }], in order.
 * Walks the rows back down from (n, m): at each d the step into (d, k) is
 * recomputed with the same rule the forward search used, the snake is walked
 * back by its exact length (not by "while the lines are equal", which would
 * run past the step when the lines beside it repeat), and the step is undone.
 */
function backtrack(A, B, n, m, D, rows) {
  const ops = [];
  let x = n;
  let y = m;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const idx = k + d;
    const prev = rows[d - 1];
    let byDel = -2;
    let byIns = -2;
    let xDel = 0;
    let xIns = 0;
    if (idx >= 2) {
      const s = prev[idx - 2];
      if (s !== 0 && s - 1 < n) { byDel = s - 1; xDel = s; }
    }
    if (idx < prev.length) {
      const s = prev[idx];
      if (s !== 0 && s - 1 - k <= m) { byIns = s - 2; xIns = s - 1; }
    }
    const isDel = byDel >= byIns;
    const xStep = isDel ? xDel : xIns;
    for (let t = x - xStep; t > 0; t--) { ops.push(KEEP); x--; y--; }
    if (isDel) { ops.push(DELETE); x--; } else { ops.push(INSERT); y--; }
  }
  while (x > 0 && y > 0 && A[x - 1] === B[y - 1]) { ops.push(KEEP); x--; y--; }
  const runs = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const kind = ops[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count++;
    else runs.push({ kind, count: 1 });
  }
  return runs;
}

// ---------------------------------------------------------------- the patch

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aLines = tokenize(input.old);
  const bLines = tokenize(input.new);
  const n = aLines.length;
  const m = bLines.length;

  // Intern both texts' lines to small integers under one map, so equal lines
  // (in either text) share one id and the search compares integers.
  const ids = new Map();
  const A = new Int32Array(n);
  const B = new Int32Array(m);
  for (let i = 0; i < n; i++) {
    const s = aLines[i];
    let id = ids.get(s);
    if (id === undefined) { id = ids.size; ids.set(s, id); }
    A[i] = id;
  }
  for (let j = 0; j < m; j++) {
    const s = bLines[j];
    let id = ids.get(s);
    if (id === undefined) { id = ids.size; ids.set(s, id); }
    B[j] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;

  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  push(KEEP, prefix);
  if (n2 > 0 || m2 > 0) {
    const { D, rows } = myers(A.subarray(prefix, prefix + n2), B.subarray(prefix, prefix + m2), n2, m2);
    for (const r of backtrack(A.subarray(prefix, prefix + n2), B.subarray(prefix, prefix + m2), n2, m2, D, rows)) push(r.kind, r.count);
  }
  push(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, aLines[at]));
  }
  return out.join('');
}

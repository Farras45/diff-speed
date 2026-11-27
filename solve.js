// Fast drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// My own implementation of the rule the vendor header states: lines cut after
// every "\n" (a last line with no "\n" is a line too; the empty text has none),
// the common prefix kept, then the common suffix of what is left, and between
// them Myers's greedy search where, on each diagonal, the deletion wins ties
// (jsdiff takes the insertion), no edge-diagonal pruning, every run of equal
// lines followed as far as it goes, the first path to reach both ends winning.
// The patch format is makefun-diff/1 with 3 kept lines of context per hunk.
//
// Speed, all in the service of the identical answer:
//   - every distinct line string is interned once to a small int, so the hot
//     loop compares ints, never strings;
//   - the search keeps its V rows packed in one Int32Array (row d holds its
//     d + 1 diagonals, so the two predecessors are adjacent slots) instead
//     of linked-list path components;
//   - a greedy common-subsequence pass bounds the edit distance D from above,
//     and the search runs only inside the cone of diagonals that can still
//     reach the final diagonal by that bound: a diagonal outside the cone
//     cannot be on the winning path, and every V the cone reads is exactly
//     what the unrestricted search computes, so the answer is unchanged;
//   - the script is recovered by walking those rows back from the end. The
//     snake's start is the edit point itself, derived from the stored V
//     values (never by walking back along matching lines: lines just before
//     the edit point can match on the shifted diagonal, and walking back by
//     equality would step past the true start and pick a different
//     equally-short script);
//   - the patch is built from the run list with one push per output line.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** A text's lines as the split leaves them: parts[i] is line i's content without its "\n" (every line but possibly the last ends in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const bare = parts[last] !== '';
  return { parts, bare, count: last + (bare ? 1 : 0) };
}

/**
 * The length of a common subsequence of A and B, found by a greedy walk that
 * matches equal lines and, on a mismatch, resynchronises by skipping ahead
 * (at most 64 lines) to the nearest place where the next 4 lines match in
 * both texts. A single line is no resync: a quarter of these lines repeat
 * (blank lines, braces), so the nearest copy of one line is usually the
 * wrong copy and the walk would never lock onto the long matching runs.
 * The matched pairs are a common subsequence, so with L its length,
 * n2 + m2 - 2L edits always suffice: an upper bound on the true edit
 * distance D, used only to narrow the search below, never to change its
 * answer.
 */
function greedyCommon(A, n2, B, m2) {
  const W = 64;
  const K = 4;
  let i = 0;
  let j = 0;
  let L = 0;
  while (i < n2 && j < m2) {
    if (A[i] === B[j]) {
      i++;
      j++;
      L++;
      continue;
    }
    let bj = 0;
    let ai = 0;
    if (i + K <= n2) {
      outerB: for (let s = 1; s <= W && j + s + K <= m2; s++) {
        for (let t = 0; t < K; t++) {
          if (A[i + t] !== B[j + s + t]) continue outerB;
        }
        bj = s;
        break;
      }
    }
    if (j + K <= m2) {
      outerA: for (let s = 1; s <= W && i + s + K <= n2; s++) {
        for (let t = 0; t < K; t++) {
          if (A[i + s + t] !== B[j + t]) continue outerA;
        }
        ai = s;
        break;
      }
    }
    if (bj > 0 && (ai === 0 || bj <= ai)) j += bj;
    else if (ai > 0) i += ai;
    else {
      i++;
      j++;
    }
  }
  return L;
}

/**
 * The edit-script runs of A (length n2) into B (length m2), forward order,
 * each [kind, count] with kind KEEP / DEL / INS. A and B hold interned line
 * ids, so equality is one int comparison.
 */
function middleRuns(A, n2, B, m2) {
  // The cone: a path on diagonal k at depth d can only reach the final
  // diagonal K = n2 - m2 by depth D when |k - K| <= D - d, and D <= D_hi, so
  // only diagonals with |k - K| <= D_hi - d can be on the winning path.
  // Their V values depend only on diagonals k - 1 and k + 1 at depth d - 1,
  // which are in the cone too, so restricting the search to the cone leaves
  // every V it reads exactly as the unrestricted search computes it.
  // In packed form (slot t = (k + d) / 2) the cone is tLo(d) = max(0, d + L - m2)
  // to tHi(d) = min(d, n2 - L).
  const L = greedyCommon(A, n2, B, m2);
  const D_hi = n2 + m2 - 2 * L;
  // ---- forward: V rows, packed: row d holds its d + 1 diagonals at offset
  // d * (d + 1) / 2, slot t = (k + d) / 2. A slot holds the furthest
  // old-lines-consumed x on that diagonal, or -1 when no path of d edits
  // reaches it. The two predecessors of slot t are the adjacent slots
  // t - 1 and t of the previous row.
  const needTotal = ((D_hi + 1) * (D_hi + 2)) / 2;
  let cap = needTotal < 65536 ? 65536 : needTotal > 33554432 ? 33554432 : needTotal;
  let vs = new Int32Array(cap);
  let x = 0;
  let y = 0;
  while (x < n2 && y < m2 && A[x] === B[y]) {
    x++;
    y++;
  }
  vs[0] = x;
  let D = 0;
  if (x < n2 || y < m2) {
    const tHiMax = n2 - L;
    outer: for (let d = 1; d <= D_hi; d++) {
      const base = (d * (d + 1)) / 2;
      const need = base + d + 1;
      if (need > cap) {
        let ncap = cap;
        while (ncap < need) ncap *= 2;
        const nv = new Int32Array(ncap);
        nv.set(vs);
        vs = nv;
        cap = ncap;
      }
      const prevBase = ((d - 1) * d) / 2;
      let tLo = d + L - m2;
      if (tLo < 0) tLo = 0;
      let tHi = tHiMax;
      if (tHi > d) tHi = d;
      for (let t = tLo, k = 2 * tLo - d; t <= tHi; t++, k += 2) {
        const vr = t > 0 ? vs[prevBase + t - 1] : -1;
        const va = t < d ? vs[prevBase + t] : -1;
        const canRemove = vr >= 0 && vr < n2;
        const canAdd = va >= 0 && va <= m2 + k;
        if (!canRemove && !canAdd) {
          vs[base + t] = -1;
          continue;
        }
        // The deletion's candidate reaches vr + 1 into the old text, the
        // insertion's reaches va; the deletion wins ties, as the rule says.
        let xx;
        if (canRemove && (!canAdd || vr + 1 >= va)) xx = vr + 1;
        else xx = va;
        let yy = xx - k;
        while (xx < n2 && yy < m2 && A[xx] === B[yy]) {
          xx++;
          yy++;
        }
        vs[base + t] = xx;
        if (xx >= n2 && yy >= m2) {
          D = d;
          break outer;
        }
      }
    }
    if (D === 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // ---- backtrack: from (n2, m2) at d = D, undo one snake and one edit per
  // step. The snake's start is the edit point itself, which the forward pass
  // chose from the stored V row: vr + 1 for a deletion, va for an insertion.
  const runs = [];
  let curKind = -1;
  let curCount = 0;
  const pushN = (kind, count) => {
    if (count <= 0) return;
    if (kind === curKind) {
      curCount += count;
      return;
    }
    if (curCount > 0) runs.push([curKind, curCount]);
    curKind = kind;
    curCount = count;
  };
  let xx = n2;
  let yy = m2;
  let d = D;
  let k = n2 - m2;
  while (d > 0) {
    const prevBase = ((d - 1) * d) / 2;
    const t = (k + d) / 2;
    const vr = t > 0 ? vs[prevBase + t - 1] : -1;
    const va = t < d ? vs[prevBase + t] : -1;
    const canRemove = vr >= 0 && vr < n2;
    const canAdd = va >= 0 && va <= m2 + k;
    let xs;
    let isDel;
    if (canRemove && (!canAdd || vr + 1 >= va)) {
      isDel = true;
      xs = vr + 1;
    } else {
      isDel = false;
      xs = va;
    }
    const ys = xs - k;
    pushN(KEEP, xx - xs);
    if (isDel) {
      pushN(DEL, 1);
      xx = xs - 1;
      yy = ys;
      k--;
    } else {
      pushN(INS, 1);
      xx = xs;
      yy = ys - 1;
      k++;
    }
    d--;
  }
  // The initial snake, from (0, 0) to the end of row 0's run.
  pushN(KEEP, xx);
  if (curCount > 0) runs.push([curKind, curCount]);
  runs.reverse();
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, parts, i, isBare) {
  return isBare ? op + parts[i] + '\n%\n' : op + parts[i] + '\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const ta = tokenize(input.old);
  const tb = tokenize(input.new);
  const n = ta.count;
  const m = tb.count;

  // Intern every distinct line once; the search then compares small ints.
  // The key is the line's content as the split leaves it, so no string is
  // built for the key. A bare last line (no "\n") is a different line from
  // the same content with one, so the bare lines of both texts intern in
  // their own map, sharing the counter so the two id spaces stay disjoint.
  const ids = new Map();
  const bareIds = new Map();
  const a = new Int32Array(n);
  const b = new Int32Array(m);
  const aBare = ta.bare ? n - 1 : -1;
  const bBare = tb.bare ? m - 1 : -1;
  let next = 0;
  for (let i = 0; i < n; i++) {
    const map = i === aBare ? bareIds : ids;
    const s = ta.parts[i];
    let id = map.get(s);
    if (id === undefined) {
      id = next++;
      map.set(s, id);
    }
    a[i] = id;
  }
  for (let j = 0; j < m; j++) {
    const map = j === bBare ? bareIds : ids;
    const s = tb.parts[j];
    let id = map.get(s);
    if (id === undefined) {
      id = next++;
      map.set(s, id);
    }
    b[j] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  if (n2 > 0 || m2 > 0) {
    const mid = middleRuns(a.subarray(prefix, n - suffix), n2, b.subarray(prefix, m - suffix), m2);
    for (let i = 0; i < mid.length; i++) runs.push(mid[i]);
  }
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) out.push(written('=', ta.parts, at, at === aBare));
      for (let i = 0; i < c.dels; i++) out.push(written('-', ta.parts, c.o + i, c.o + i === aBare));
      for (let i = 0; i < c.ins; i++) out.push(written('+', tb.parts, c.p + i, c.p + i === bBare));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', ta.parts, at, at === aBare));
  }
  return out.join('');
}

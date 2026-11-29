// Rubik's Cube solver: Kociemba's two-phase algorithm, written from scratch.
//
// Phase 1 drives the cube into the subgroup <U, D, R2, F2, L2, B2> (all
// corners and edges oriented, the four middle-slice edges inside the slice).
// Phase 2 solves inside that subgroup. Both phases are iterative-deepening
// depth-first searches guided by pruning tables that are built at startup
// by breadth-first search over small coordinates. The search is budgeted
// in nodes counted, never in seconds, so two runs answer identically.
//
// Coordinates (all move tables are built from the cube definition below):
//   phase 1: corner twist (3^7), edge flip (2^11), slice-edge positions
//            (choose 12,4); pruning on (twist,slice) and (flip,slice).
//   phase 2: corner permutation (8!), permutation of the eight U/D edges
//            (8!), permutation of the four slice edges (4!); pruning on
//            (corners,slice-perm) and (edges,slice-perm).
//
// Node 22 runs `node /bot/main.ts`. No dependencies, no network, no clock,
// no randomness. Reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR) and
// writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// --------------------------------------------------------------- cube model
//
// Facelet order is Kociemba's: faces U, R, F, D, L, B, nine facelets each,
// row by row as the face is seen from outside with U up (F at the bottom
// of U's picture, F at the top of D's). A corner is named by its three
// faces, an edge by its two; the solved cube is U*9 R*9 F*9 D*9 L*9 B*9.
//
// Corner slots: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge slots:   0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB,
//               8 FR, 9 FL, 10 BL, 11 BR.
// A cubie state is cp[8], co[8], ep[12], eo[12]: which cubie sits in each
// slot and how it is turned. A move lists, for each slot, which slot's
// cubie moves there, plus the twist added at that slot.

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++)
  for (const s of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + s);
// move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).

// The six quarter turns, in U R F D L B order. Each entry: for every
// destination slot, the source slot and the orientation added there.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Facelet index of each corner's / edge's stickers, in the order of the
// colour names below. cornerFacelet[i][j] is the facelet holding corner i's
// j-th colour when the corner is untwisted, and similarly for edges.
const facelet = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [facelet('U', 9), facelet('R', 1), facelet('F', 3)],
  [facelet('U', 7), facelet('F', 1), facelet('L', 3)],
  [facelet('U', 1), facelet('L', 1), facelet('B', 3)],
  [facelet('U', 3), facelet('B', 1), facelet('R', 3)],
  [facelet('D', 3), facelet('F', 9), facelet('R', 7)],
  [facelet('D', 1), facelet('L', 9), facelet('F', 7)],
  [facelet('D', 7), facelet('B', 9), facelet('L', 7)],
  [facelet('D', 9), facelet('R', 9), facelet('B', 7)],
];
const EDGE_FACELET = [
  [facelet('U', 6), facelet('R', 2)],
  [facelet('U', 8), facelet('F', 2)],
  [facelet('U', 4), facelet('L', 2)],
  [facelet('U', 2), facelet('B', 2)],
  [facelet('D', 6), facelet('R', 8)],
  [facelet('D', 2), facelet('F', 8)],
  [facelet('D', 4), facelet('L', 8)],
  [facelet('D', 8), facelet('B', 8)],
  [facelet('F', 6), facelet('R', 4)],
  [facelet('F', 4), facelet('L', 6)],
  [facelet('B', 6), facelet('L', 4)],
  [facelet('B', 4), facelet('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube: cp/co (8 corners), ep/eo (12 edges). Identity by default.
function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Apply one basic quarter turn (face 0..5) to cube c, in place.
function applyBasic(c, face) {
  const m = BASIC[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[m.cp[i]]; co[i] = (c.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[m.ep[i]]; eo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
// Apply move m (0..17) to cube c, in place.
function applyMove(c, m) {
  const face = (m / 3) | 0, power = m % 3;
  for (let k = 0; k <= power; k++) applyBasic(c, face);
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet string -> cubie cube. Returns null on an invalid string.
function fromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  const c = identityCube();
  // Corners: each slot's three facelets hold one corner's three colours.
  // The slot's first facelet is its U/D facelet; the index holding the
  // cubie's U/D colour is its twist.
  for (let j = 0; j < 8; j++) {
    const letters = [s[CORNER_FACELET[j][0]], s[CORNER_FACELET[j][1]], s[CORNER_FACELET[j][2]]];
    let cubie = -1;
    for (let i = 0; i < 8; i++) {
      const cols = CORNER_COLOR[i];
      if ((letters[0] === cols[0] || letters[0] === cols[1] || letters[0] === cols[2]) &&
          (letters[1] === cols[0] || letters[1] === cols[1] || letters[1] === cols[2]) &&
          (letters[2] === cols[0] || letters[2] === cols[1] || letters[2] === cols[2]) &&
          letters.slice().sort().join('') === cols.split('').sort().join('')) { cubie = i; break; }
    }
    if (cubie < 0) return null;
    c.cp[j] = cubie;
    for (let n = 0; n < 3; n++) {
      if (letters[n] === CORNER_COLOR[cubie][0]) { c.co[j] = n; break; }
    }
  }
  // Edges: each slot's two facelets hold one edge's two colours; the
  // first facelet holds the cubie's first colour iff it is unflipped.
  for (let j = 0; j < 12; j++) {
    const a = s[EDGE_FACELET[j][0]], b = s[EDGE_FACELET[j][1]];
    let cubie = -1;
    for (let i = 0; i < 12; i++) {
      if (a === EDGE_COLOR[i][0] && b === EDGE_COLOR[i][1]) { cubie = i; c.eo[j] = 0; break; }
      if (a === EDGE_COLOR[i][1] && b === EDGE_COLOR[i][0]) { cubie = i; c.eo[j] = 1; break; }
    }
    if (cubie < 0) return null;
    c.ep[j] = cubie;
  }
  return c;
}

// Cubie cube -> facelet string (inverse of fromFacelets, for tests).
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// --------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}
// Lehmer code of a permutation p of 0..n-1.
function lehmer(p) {
  let code = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    code += smaller * FACT[p.length - 1 - i];
  }
  return code;
}
function unlehmer(code, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const r = (code / f) | 0;
    code -= r * f;
    p[i] = avail.splice(r, 1)[0];
  }
  return p;
}

// --------------------------------------------------------------- coordinates
// twist: co[0..6] as a base-3 number (co[7] is forced by the zero sum).
function twistOf(c) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}
function twistToCube(v) {
  const c = identityCube();
  let parity = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; parity += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (parity % 3)) % 3;
  return c;
}
// flip: eo[0..10] as bits (eo[11] is forced by even parity).
function flipOf(c) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipToCube(v) {
  const c = identityCube();
  let parity = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; parity += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = parity % 2;
  return c;
}
// slicePos: combination rank of the positions holding the four slice
// edges (ep values 8..11), 0..494, ranked so the solved cube is 0:
// positions p0<p1<p2<p3 rank as C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4),
// and the value stored is 494 minus that rank.
function slicePosOf(c) {
  let idx = 0, seen = 0;
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] >= 8) { idx += cnk(i, seen + 1); seen++; if (seen === 4) break; }
  }
  return 494 - idx;
}
function slicePosToCube(v) {
  const c = identityCube();
  // Unrank 494 - v into positions p0<p1<p2<p3, largest first.
  let x = 494 - v;
  const pos = [];
  let max = 11;
  for (let k = 3; k >= 0; k--) {
    let p = max;
    while (cnk(p, k + 1) > x) p--;
    pos.unshift(p);
    x -= cnk(p, k + 1);
    max = p - 1;
  }
  const ud = [0, 1, 2, 3, 4, 5, 6, 7];
  let u = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.indexOf(i) >= 0) c.ep[i] = 8 + pos.indexOf(i);
    else c.ep[i] = ud[u++];
  }
  return c;
}
// slicePerm: order of the four slice edges within the slice, 0..23.
function slicePermOf(c) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) seq.push(c.ep[i] - 8);
  return lehmer(seq);
}
function slicePermToCube(v) {
  const c = identityCube();
  const order = unlehmer(v, 4);
  const sliceSlots = [8, 9, 10, 11];
  for (let i = 0; i < 4; i++) c.ep[sliceSlots[i]] = 8 + order[i];
  return c;
}
// cornerPerm: Lehmer code of cp, 0..40319.
function cornerPermOf(c) { return lehmer(c.cp); }
function cornerPermToCube(v) {
  const c = identityCube();
  c.cp = unlehmer(v, 8);
  return c;
}
// edgePerm: Lehmer code of the eight U/D edges (ep values 0..7) read over
// the eight non-slice positions, 0..40319. Only meaningful inside phase 2,
// where U/D edges never leave U/D positions.
function edgePermOf(c) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] < 8) seq.push(c.ep[i]);
  return lehmer(seq);
}
function edgePermToCube(v) {
  const c = identityCube();
  const order = unlehmer(v, 8);
  const udSlots = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 8; i++) c.ep[udSlots[i]] = order[i];
  return c;
}

// --------------------------------------------------------------- move tables
// moveTable(get, set, size, moves): table[v*18 + m] = value after move m.
function buildMoveTable(get, set, size, moves) {
  const t = new Uint16Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = set(v);
    for (const m of moves) {
      const c = cloneCube(base);
      applyMove(c, m);
      t[v * 18 + m] = get(c);
    }
  }
  return t;
}
const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase 2's moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const MOVES2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE_PERM = 24, N_PERM8 = 40320;

let TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CP_MOVE, EP_MOVE, SP_MOVE;
let PRUNE_TWIST_SLICE, PRUNE_FLIP_SLICE, PRUNE_CP_SP, PRUNE_EP_SP;

function buildTables() {
  TWIST_MOVE = buildMoveTable(twistOf, twistToCube, N_TWIST, ALL_MOVES);
  FLIP_MOVE = buildMoveTable(flipOf, flipToCube, N_FLIP, ALL_MOVES);
  SLICE_MOVE = buildMoveTable(slicePosOf, slicePosToCube, N_SLICE, ALL_MOVES);
  CP_MOVE = buildMoveTable(cornerPermOf, cornerPermToCube, N_PERM8, ALL_MOVES);
  EP_MOVE = buildMoveTable(edgePermOf, edgePermToCube, N_PERM8, MOVES2);
  SP_MOVE = buildMoveTable(slicePermOf, slicePermToCube, N_SLICE_PERM, MOVES2);

  PRUNE_TWIST_SLICE = buildPrune(TWIST_MOVE, N_TWIST, SLICE_MOVE, N_SLICE, ALL_MOVES);
  PRUNE_FLIP_SLICE = buildPrune(FLIP_MOVE, N_FLIP, SLICE_MOVE, N_SLICE, ALL_MOVES);
  PRUNE_CP_SP = buildPrune(CP_MOVE, N_PERM8, SP_MOVE, N_SLICE_PERM, MOVES2);
  PRUNE_EP_SP = buildPrune(EP_MOVE, N_PERM8, SP_MOVE, N_SLICE_PERM, MOVES2);
  PRUNE_EP_SP = buildPrune(EP_MOVE, N_PERM8, SP_MOVE, N_SLICE_PERM, MOVES2, 0, 0);
}

// Breadth-first distances from (startA, startB) over pairs (a,b),
// indexed a*nB + b. tableA/tableB are move tables of the two coordinates.
function buildPrune(tableA, nA, tableB, nB, moves, startA, startB) {
  const total = nA * nB;
  const dist = new Int8Array(total);
  dist.fill(-1);
  const start = (startA || 0) * nB + (startB || 0);
  dist[start] = 0;
  const queue = new Int32Array(total);
  let head = 0, tail = 1;
  queue[0] = start;
  let depth = 0;
  while (head < tail) {
    depth++;
    const levelEnd = tail;
    while (head < levelEnd) {
      const idx = queue[head++];
      const a = (idx / nB) | 0, b = idx % nB;
      const aBase = a * 18, bBase = b * 18;
      for (const m of moves) {
        const nidx = tableA[aBase + m] * nB + tableB[bBase + m];
        if (dist[nidx] < 0) { dist[nidx] = depth; queue[tail++] = nidx; }
      }
    }
  }
  return dist;
}

// --------------------------------------------------------------- search
// Move order rules: after a move of face `last`, the next move may not be
// the same face, and of an opposite pair (U/D, R/L, F/B) only the lower
// face may follow the higher one. last = 6 means "no move yet".
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // opposite face of face f
function nextMoves(last, pool) {
  const out = [];
  for (const m of pool) {
    const f = (m / 3) | 0;
    if (f === last) continue;
    if (last < 6 && f === OPPOSITE[last] && f > last) continue;
    out.push(m);
  }
  return out;
}
const NEXT1 = [];
const NEXT2 = [];
for (let last = 0; last <= 6; last++) {
  NEXT1.push(nextMoves(last, ALL_MOVES));
  NEXT2.push(nextMoves(last, MOVES2));
}

// Shared search state: a node budget shared by the two phases of one cube.
function makeBudget(total) {
  return { left: total, stop: false };
}
function spend(budget, n) {
  budget.left -= n;
  if (budget.left <= 0) budget.stop = true;
}

// Phase 1: iterative deepening over (twist, flip, slice). Collects up to
// maxSolutions distinct move sequences that reach (0,0,0), shortest first
// (depth grows from the lower bound). Returns {solutions, exhausted} where
// exhausted says the budget ran out before the depth finished.
function searchPhase1(twist, flip, slice, budget, maxSolutions, maxDepth) {
  const solutions = [];
  const lower = Math.max(
    PRUNE_TWIST_SLICE[twist * N_SLICE + slice],
    PRUNE_FLIP_SLICE[flip * N_SLICE + slice]);
  const path = new Array(24);
  for (let depth = lower; depth <= maxDepth; depth++) {
    const found = dfs1(twist, flip, slice, depth, 6, path, 0, budget, solutions, maxSolutions);
    if (found || budget.stop) break;
    if (solutions.length >= maxSolutions) break;
  }
  return solutions;
}
function dfs1(twist, flip, slice, depth, last, path, plen, budget, solutions, maxSolutions) {
  if (budget.stop) return false;
  spend(budget, 1);
  if (budget.stop) return false;
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === 0) {
      solutions.push(path.slice(0, plen));
      return solutions.length >= maxSolutions;
    }
    return false;
  }
  const est = Math.max(
    PRUNE_TWIST_SLICE[twist * N_SLICE + slice],
    PRUNE_FLIP_SLICE[flip * N_SLICE + slice]);
  if (est > depth) return false;
  const moves = NEXT1[last];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path[plen] = m;
    const done = dfs1(
      TWIST_MOVE[twist * 18 + m],
      FLIP_MOVE[flip * 18 + m],
      SLICE_MOVE[slice * 18 + m],
      depth - 1, (m / 3) | 0, path, plen + 1, budget, solutions, maxSolutions);
    if (done || budget.stop) return done;
  }
  return false;
}

// Phase 2: iterative deepening over (cornerPerm, edgePerm, slicePerm)
// with the 10 subgroup moves. Returns the first (hence shortest) solution found up to maxDepth, or null. The heuristic is the
// max of three exact coordinate distances, so it never overestimates.
function phase2Est(cp, ep, sp) {
  const a = PRUNE_CP_SP[cp * N_SLICE_PERM + sp];
  const b = PRUNE_EP_SP[ep * N_SLICE_PERM + sp];
  return a > b ? a : b;
}
function searchPhase2(cp, ep, sp, budget, maxDepth) {
  const lower = phase2Est(cp, ep, sp);
  const path = new Array(24);
  for (let depth = lower; depth <= maxDepth; depth++) {
    const sol = dfs2(cp, ep, sp, depth, 6, path, 0, budget);
    if (sol !== null) return sol;
    if (budget.stop) return null;
  }
  return null;
}
function dfs2(cp, ep, sp, depth, last, path, plen, budget) {
  if (budget.stop) return null;
  spend(budget, 1);
  if (budget.stop) return null;
  if (depth === 0) {
    if (cp === 0 && ep === 0 && sp === 0) return path.slice(0, plen);
    return null;
  }
  if (phase2Est(cp, ep, sp) > depth) return null;
  const moves = NEXT2[last];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path[plen] = m;
    const sol = dfs2(
      CP_MOVE[cp * 18 + m],
      EP_MOVE[ep * 18 + m],
      SP_MOVE[sp * 18 + m],
      depth - 1, (m / 3) | 0, path, plen + 1, budget);
    if (sol !== null || budget.stop) return sol;
  }
  return null;
}

// Solve one cube. Budgets are node counts, fixed per cube, so the run is
// deterministic. Returns an array of move numbers, or null.
//
// Strategy: collect many shortest phase-1 routes (at the minimal depth
// and one deeper — a longer phase 1 often pays for itself with a much
// shorter phase 2), then try phase 2 on each with a per-attempt node cap
// so one hard state cannot eat the cube's whole share. Once a total is
// known, phase 2 only searches for something strictly shorter.
function solveCube(start, nodeBudget) {
  const budget = makeBudget(nodeBudget);
  const twist = twistOf(start), flip = flipOf(start), slice = slicePosOf(start);
  if (twist === 0 && flip === 0 && slice === 0) {
    const p2 = searchPhase2(cornerPermOf(start), edgePermOf(start), slicePermOf(start), budget, 18);
    if (p2 !== null) return p2;
  }
  let best = tryPhase1Routes(start, twist, flip, slice, budget, 13, 10000);
  if (best !== null && best.length <= 14) return best;
  if (best === null) {
    // Nothing yet: one more pass with deeper phase-1 routes, fresh budgets.
    const budget2 = makeBudget(5000000);
    best = tryPhase1Routes(start, twist, flip, slice, budget2, 14, 10000, 5000000);
  }
  return best;
}

// Collect phase-1 routes up to maxDepth1 (at the minimal depth and one
// deeper), try phase 2 on each, and return the shortest total found.
// Routes are tried most promising first: by phase-1 length plus the
// phase-2 lower bound of the state they reach. Route enumeration has its
// own node budget, so a huge phase-1 tree cannot starve phase 2.
function tryPhase1Routes(start, twist, flip, slice, budget, maxDepth1, maxRoutes, enumNodes) {
  const enumBudget = makeBudget(enumNodes || 16000000);
  const p1s = searchPhase1(twist, flip, slice, enumBudget, maxRoutes, maxDepth1);
  const cands = [];
  for (const p1 of p1s) {
    const mid = cloneCube(start);
    for (const m of p1) applyMove(mid, m);
    const mcp = cornerPermOf(mid), mep = edgePermOf(mid), msp = slicePermOf(mid);
    cands.push({ p1, mcp, mep, msp, bound: p1.length + phase2Est(mcp, mep, msp) });
  }
  cands.sort((a, b) => (a.bound - b.bound) || (a.p1.length - b.p1.length));
  let best = null;
  for (const cand of cands) {
    const { p1, mcp, mep, msp } = cand;
    if (best !== null && best.length <= 14) break;
    if (best !== null && cand.bound >= best.length) continue;
    const cap = Math.min(budget.left, 4000000);
    if (cap <= 0) break;
    const attempt = makeBudget(cap);
    const maxD2 = best === null ? 18 : best.length - p1.length - 1;
    const p2 = searchPhase2(mcp, mep, msp, attempt, maxD2);
    budget.left -= (cap - attempt.left);
    if (budget.left <= 0) budget.stop = true;
    if (p2 !== null) {
      const total = p1.concat(p2);
      if (best === null || total.length < best.length) best = total;
    }
    if (budget.stop) break;
  }
  return best;
}

// --------------------------------------------------------------- entry point
const NODES_PER_CUBE = 20000000;

function main() {
  buildTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    let text = '\n';
    try {
      const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
      const cube = fromFacelets(facelets);
      if (cube !== null) {
        const moves = solveCube(cube, NODES_PER_CUBE);
        if (moves !== null) text = moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n';
      }
    } catch (e) {
      text = '\n';
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), text, 'utf8');
  }
}

main();

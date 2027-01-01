// Grid Thief's puzzle engine: makes puzzles, solves them the way a person would, and sorts them by the hardest technique they need.
// Shared by the server and the app.
const Engine = (() => {
  // Grid shapes. 6x4 is six across and four down: rows and boxes hold 1 to 6, columns just can't repeat.
  const SHAPE = { '9x9': [9, 9, 3, 3], '6x6': [6, 6, 3, 2], '6x4': [6, 4, 3, 2] };   // across, down, box across, box down
  const GEO = {};
  for (const [size, [w, h, bw, bh]] of Object.entries(SHAPE)) {
    const all = [...Array(w * h).keys()], row = (i) => Math.floor(i / w), col = (i) => i % w, box = (i) => Math.floor(row(i) / bh) * (w / bw) + Math.floor(col(i) / bw);
    const peers = all.map((i) => all.filter((k) => k !== i && (row(k) === row(i) || col(k) === col(i) || box(k) === box(i))));
    const group = (kind, count, of, full) => [...Array(count).keys()].map((n) => ({ kind, full, at: all.filter((i) => of(i) === n) }));
    const units = [...group('row', h, row, true), ...group('col', w, col, h === w), ...group('box', all.length / w, box, true)];
    GEO[size] = { size, w, h, bw, bh, n: w, all, peers, units, sees: peers.map((p) => { const s = new Uint8Array(all.length); for (const k of p) s[k] = 1; return s; }), row: all.map(row), col: all.map(col), box: all.map(box) };
  }
  const CLUES = {                                       // digits given at the start, for Easy to Expert
    '9x9': { Easy: 42, Medium: 34, Hard: 29, Expert: 25 },
    '6x6': { Easy: 20, Medium: 16, Hard: 13, Expert: 10 },
    '6x4': { Easy: 14, Medium: 12, Hard: 10, Expert: 8 }
  };
  const rnd = (n) => Math.floor(Math.random() * n);
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const bits = (m) => { let n = 0; for (; m; m &= m - 1) n++; return n; };
  const digit = (m) => 31 - Math.clz32(m);

  // Counts solutions up to `limit`; with `keep`, leaves the first one found in the board.
  function solve(b, limit, keep, G = GEO['9x9']) {
    let best = -1, options = null;
    for (const i of G.all) {
      if (b[i]) continue;
      let used = 0;
      for (const k of G.peers[i]) used |= 1 << b[k];
      const c = [];
      for (let d = 1; d <= G.n; d++) if (!(used & (1 << d))) c.push(d);
      if (!c.length) return 0;
      if (!options || c.length < options.length) { best = i; options = c; if (c.length === 1) break; }
    }
    if (best < 0) return 1;
    let found = 0;
    for (const d of keep ? shuffle(options) : options) {
      b[best] = d;
      found += solve(b, limit - found, keep, G);
      if (keep && found) return found;
      b[best] = 0;
      if (found >= limit) break;
    }
    return found;
  }

  // ---------- solving like a person ----------
  // Easiest first. The order and the groups follow the technique lists Jordan solves by.
  const TECHNIQUES = [
    'Hidden Single',
    'Naked Single', 'Pointing', 'Naked Pair',
    'Claiming', 'Naked Triple', 'Hidden Pair', 'X-Wing',
    'Simple Colors (3)', 'Naked Quad', 'XY-Wing', 'Swordfish',
    'Hidden Triple', 'Simple Colors (5)', 'W-Wing', 'Jellyfish', 'Finned X-Wing', 'XYZ-Wing', 'X-Chain (3)',
    'Hidden Quad', 'Sashimi X-Wing', 'XY-Chain (3)', 'Simple Colors (7)', 'Finned Swordfish', 'X-Chain (5)',
    'Sashimi Swordfish', 'Finned Jellyfish', 'Sashimi Jellyfish', 'XY-Chain (4+)'
  ];
  const T = Object.fromEntries(TECHNIQUES.map((name, i) => [name, i]));
  const sets = (a, k, f) => {                            // tries every group of k; stops at the first that works
    const go = (from, s) => { if (s.length === k) return f(s); for (let i = from; i <= a.length - (k - s.length); i++) { s.push(a[i]); if (go(i + 1, s)) return true; s.pop(); } return false; };
    return go(0, []);
  };

  // Each technique looks at the notes `c` (one bit per possible digit) and returns true once it has crossed something out.
  const FIND = {
    locked: (from) => (G, c, cut) => {
      for (const u of G.units) if (u.full && (u.kind === 'box') === (from === 'box')) for (let d = 1; d <= G.n; d++) {
        const w = u.at.filter((i) => c[i] >> d & 1);
        if (w.length > 1) for (const v of G.units) if (v !== u && w.every((i) => v.at.includes(i)) && cut(v.at.filter((i) => !w.includes(i)), 1 << d)) return true;
      }
      return false;
    },
    naked: (k) => (G, c, cut) => G.units.some((u) => {
      const open = u.at.filter((i) => c[i]);
      return open.length > k && sets(open.filter((i) => bits(c[i]) <= k), k, (s) => { const m = s.reduce((a, i) => a | c[i], 0); return bits(m) === k && cut(open.filter((i) => !s.includes(i)), m); });
    }),
    hidden: (k) => (G, c, cut) => G.units.some((u) => {
      if (!u.full) return false;
      const at = [];
      for (let d = 1; d <= G.n; d++) { const w = u.at.filter((i) => c[i] >> d & 1); if (w.length && w.length <= k) at.push({ d, w }); }
      return sets(at, k, (s) => { const w = new Set(s.flatMap((x) => x.w)); return w.size === k && cut([...w], ~s.reduce((a, x) => a | 1 << x.d, 0)); });
    }),
    // Fish: k lines whose places for a digit fit in k crossing lines. A fin is what's left over, all in one box.
    // Sashimi: a line is incomplete without its fin.
    fish: (k, fin) => (G, c, cut) => {
      for (let d = 1; d <= G.n; d++) for (const kind of ['row', 'col']) {
        const cross = kind === 'row' ? G.col : G.row;
        const lines = G.units.filter((u) => u.kind === kind && u.full).map((u) => u.at.filter((i) => c[i] >> d & 1)).filter((w) => w.length > 1 && w.length <= (fin ? k + 2 : k));
        if (sets(lines, k, (s) => {
          const base = s.flat(), over = [...new Set(base.map((i) => cross[i]))];
          if (!fin) return over.length === k && cut(G.all.filter((i) => over.includes(cross[i]) && !base.includes(i)), 1 << d);
          if (over.length <= k || over.length > k + 2) return false;
          return sets(over, k, (cover) => {
            const fins = base.filter((i) => !cover.includes(cross[i]));
            if (fins.some((i) => G.box[i] !== G.box[fins[0]])) return false;
            const body = s.map((w) => w.filter((i) => cover.includes(cross[i])).length);
            if (body.includes(0) || body.includes(1) !== (fin === 'sashimi')) return false;
            return cut(G.all.filter((i) => cover.includes(cross[i]) && !base.includes(i) && fins.every((f) => G.sees[f][i])), 1 << d);
          });
        })) return true;
      }
      return false;
    },
    xyWing: (G, c, cut) => {
      const two = G.all.filter((i) => bits(c[i]) === 2);
      return two.some((p) => { const near = two.filter((i) => G.sees[p][i]); return sets(near, 2, ([q, r]) => {
        const z = c[q] & c[r];
        return bits(z) === 1 && !(z & c[p]) && (c[q] | c[r]) === (c[p] | z) && cut(G.all.filter((i) => G.sees[q][i] && G.sees[r][i]), z);
      }); });
    },
    xyzWing: (G, c, cut) => G.all.some((p) => bits(c[p]) === 3 && sets(G.peers[p].filter((i) => bits(c[i]) === 2 && !(c[i] & ~c[p])), 2, ([q, r]) => {
      const z = c[q] & c[r];
      return bits(z) === 1 && cut(G.peers[p].filter((i) => G.sees[q][i] && G.sees[r][i]), z);
    })),
    // Two matching pairs, joined by a line where one of their digits has only two places.
    wWing: (G, c, cut) => sets(G.all.filter((i) => bits(c[i]) === 2), 2, ([p, q]) => {
      if (c[p] !== c[q] || G.sees[p][q]) return false;
      for (let d = 1; d <= G.n; d++) if (c[p] >> d & 1) for (const u of G.units) if (u.full) {
        const w = u.at.filter((i) => c[i] >> d & 1);
        if (w.length !== 2 || w.includes(p) || w.includes(q)) continue;
        if ((G.sees[p][w[0]] && G.sees[q][w[1]]) || (G.sees[p][w[1]] && G.sees[q][w[0]])) if (cut(G.all.filter((i) => G.sees[p][i] && G.sees[q][i]), c[p] & ~(1 << d))) return true;
      }
      return false;
    }),
    // One digit, hopping between squares. Strong: a line or box with only two places for it.
    // Simple Colors uses strong links only; an X-Chain swaps strong and weak. Either end must hold the digit.
    chain: (links, weak) => (G, c, cut) => {
      for (let d = 1; d <= G.n; d++) {
        const has = G.all.filter((i) => c[i] >> d & 1), strong = new Map(has.map((i) => [i, new Set()]));
        for (const u of G.units) if (u.full) { const w = u.at.filter((i) => c[i] >> d & 1); if (w.length === 2) { strong.get(w[0]).add(w[1]); strong.get(w[1]).add(w[0]); } }
        const go = (path) => {
          const end = path[path.length - 1], done = path.length - 1;
          if (done === links) return path[0] < end && cut(has.filter((i) => !path.includes(i) && G.sees[path[0]][i] && G.sees[end][i]), 1 << d);
          for (const k of weak && done % 2 ? has.filter((i) => G.sees[end][i]) : strong.get(end)) if (!path.includes(k) && go([...path, k])) return true;
          return false;
        };
        if (has.some((i) => strong.get(i).size && go([i]))) return true;
      }
      return false;
    },
    // Hop between squares with two notes. Whichever way it goes, one end holds the digit.
    xyChain: (least, most) => (G, c, cut) => {
      const two = G.all.filter((i) => bits(c[i]) === 2);
      for (let links = least; links <= most; links++) for (const start of two) for (let d = 1; d <= G.n; d++) if (c[start] >> d & 1) {
        const z = 1 << d;
        let left = 4000;
        const go = (path, on) => {
          const end = path[path.length - 1];
          if (path.length - 1 === links) return on === z && cut(G.all.filter((i) => !path.includes(i) && G.sees[start][i] && G.sees[end][i]), z);
          if (--left < 0) return false;
          for (const k of two) if (c[k] & on && G.sees[end][k] && !path.includes(k) && go([...path, k], c[k] & ~on)) return true;
          return false;
        };
        if (go([start], c[start] & ~z)) return true;
      }
      return false;
    }
  };
  const STEPS = [null, null, FIND.locked('box'), FIND.naked(2), FIND.locked('line'), FIND.naked(3), FIND.hidden(2), FIND.fish(2),
    FIND.chain(3), FIND.naked(4), FIND.xyWing, FIND.fish(3),
    FIND.hidden(3), FIND.chain(5), FIND.wWing, FIND.fish(4), FIND.fish(2, 'finned'), FIND.xyzWing, FIND.chain(3, true),
    FIND.hidden(4), FIND.fish(2, 'sashimi'), FIND.xyChain(3, 3), FIND.chain(7), FIND.fish(3, 'finned'), FIND.chain(5, true),
    FIND.fish(3, 'sashimi'), FIND.fish(4, 'finned'), FIND.fish(4, 'sashimi'), FIND.xyChain(4, 9)];

  // Solves with the easiest technique that works at each step. Says which were used, the hardest, how often notes were needed
  // and how much was still blank when they first were. `ok` is false if it would take guessing. Stops early past `max`.
  function study(puzzle, G = GEO['9x9'], max = STEPS.length - 1, answer) {
    const b = Array.from(puzzle), c = b.map((v, i) => { if (v) return 0; let m = (2 << G.n) - 2; for (const k of G.peers[i]) m &= ~(1 << b[k]); return m; });
    const blank = b.filter((v) => !v).length, used = {};
    let left = blank, hardest = 0, notes = 0, stall = 0;
    const put = (i, m) => { b[i] = digit(m); c[i] = 0; left--; if (answer && answer[i] !== b[i]) throw new Error('wrong digit'); for (const k of G.peers[i]) c[k] &= ~m; };
    const cut = (at, m) => { let hit = false; for (const i of at) if (c[i] & m) { if (answer && m >> answer[i] & 1) throw new Error('crossed out the answer: ' + TECHNIQUES[now]); c[i] &= ~m; hit = true; } return hit; };
    let now = 0;
    const single = () => {
      for (const u of G.units) if (u.full) for (let d = 1; d <= G.n; d++) { let at = -1, n = 0; for (const i of u.at) if (c[i] >> d & 1) { at = i; n++; } if (n === 1) { put(at, 1 << d); return 0; } }
      for (const i of G.all) if (c[i] && !(c[i] & (c[i] - 1))) { put(i, c[i]); return 1; }
      return -1;
    };
    while (left) {
      let s = single();
      for (now = 2; s < 0 && now <= max; now++) if (STEPS[now](G, c, cut)) { s = now; break; }
      if (s < 0) return { ok: false, used, hardest, notes, stall };
      used[TECHNIQUES[s]] = (used[TECHNIQUES[s]] || 0) + 1;
      if (s > hardest) hardest = s;
      if (s > T.Pointing && s !== T.Claiming) { notes++; stall = stall || left / blank; }
    }
    return { ok: true, used, hardest, notes, stall };
  }

  // The next digit a person could work out from this board. `gone` remembers which notes have been crossed out so far, so the
  // same trick is never worked twice. Returns the square, how many squares could be filled right now, and the techniques it took
  // to get there. Null means the listed techniques aren't enough.
  function nextMove(board, gone, G) {
    const c = board.map((v, i) => { if (v) return 0; let m = ((2 << G.n) - 2) & ~gone[i]; for (const k of G.peers[i]) m &= ~(1 << board[k]); return m; }), tricks = [];
    const cut = (at, m) => { let hit = false; for (const i of at) if (c[i] & m) { c[i] &= ~m; gone[i] |= m; hit = true; } return hit; };
    for (;;) {
      const can = new Map();                              // square -> what the last step takes
      for (const i of G.all) if (c[i] && !(c[i] & (c[i] - 1))) can.set(i, [digit(c[i]), 'naked']);
      for (const kind of ['row', 'col', 'box']) for (const u of G.units) if (u.full && u.kind === kind) for (let d = 1; d <= G.n; d++) {
        let at = -1, n = 0;
        for (const i of u.at) if (c[i] >> d & 1) { at = i; n++; }
        if (n === 1) can.set(at, [d, kind === 'box' ? 'box' : 'line']);     // boxes are the easiest to see
      }
      if (can.size) {
        const all = [...can], boxes = all.filter(([, x]) => x[1] === 'box'), [i, [d, how]] = (boxes.length ? boxes : all)[rnd((boxes.length ? boxes : all).length)];
        return { i, d, how, open: can.size, blank: c.filter(Boolean).length, tricks };
      }
      let s = 2;
      while (s < STEPS.length && !STEPS[s](G, c, cut)) s++;
      if (s === STEPS.length) return null;
      tricks.push(s);
    }
  }

  // ---------- making puzzles ----------
  // What each level may need. `from` is the least the hardest step must be; `notes` is how often you need your notes,
  // and `blank` how much is still empty the first time you do.
  const A = (name) => T[name];
  const RULES = {
    '9x9': { Easy: { to: 1 }, Medium: { to: 1 }, Hard: { to: A('Pointing') }, Expert: { to: A('Hidden Pair') },
      Master: { from: A('Naked Pair'), to: A('Swordfish'), notes: 3, blank: 0.6 }, Legend: { from: A('Hidden Triple'), notes: 3, blank: 0.6 } },
    '6x6': { Easy: { to: 1 }, Medium: { to: 1 }, Hard: { to: 1 }, Expert: { to: A('Hidden Pair') },
      Master: { from: A('Naked Pair'), to: A('Swordfish'), notes: 2, blank: 0.5 }, Legend: { from: A('Hidden Triple'), notes: 1, blank: 0.5 } },
    '6x4': { Easy: { to: 1 }, Medium: { to: 1 }, Hard: { to: 1 }, Expert: { to: 1 },
      Master: { from: A('Pointing'), to: A('Pointing') }, Legend: { from: A('Naked Pair'), notes: 1, blank: 0.5 } }
  };
  const LEVELS = ['Easy', 'Medium', 'Hard', 'Expert', 'Master', 'Legend'];
  const fits = (r, rule) => r.ok && r.hardest <= (rule.to === undefined ? 99 : rule.to) && r.hardest >= (rule.from || 0) && r.notes >= (rule.notes || 0) && r.stall >= (rule.blank || 0);

  // One try at a puzzle. Returns null if it didn't come out at the right level.
  function attempt(level, size = '9x9') {
    const G = GEO[size], rule = RULES[size][level], goal = CLUES[size][level] || 0, solution = Array(G.all.length).fill(0);
    solve(solution, 1, true, G);
    const puzzle = solution.slice();
    let clues = puzzle.length;
    for (const i of shuffle(G.all.slice())) {
      if (clues <= goal) break;
      puzzle[i] = 0;
      if (solve(puzzle.slice(), 2, false, G) === 1) clues--; else puzzle[i] = solution[i];
    }
    if (clues > goal + 1 && goal) return null;
    let r = study(puzzle, G, rule.to);
    // Too hard? Give a digit back and look again.
    if (!goal && rule.to) for (const i of shuffle(G.all.filter((k) => !puzzle[k])).slice(0, 5)) { if (r.ok) break; puzzle[i] = solution[i]; clues++; r = study(puzzle, G, rule.to); }
    return fits(r, rule) ? { size, puzzle, solution, clues, toFill: puzzle.length - clues, hardest: TECHNIQUES[r.hardest], used: r.used } : null;
  }

  // Same logic, new look: swaps digits, rows within a band, bands, and the same for columns.
  function reshuffle(text, G) {
    const lines = (count, group) => shuffle([...Array(count / group).keys()]).flatMap((b) => shuffle([...Array(group).keys()]).map((k) => b * group + k));
    const rows = lines(G.h, G.bh), cols = lines(G.w, G.bw), map = [0, ...shuffle([...Array(G.n).keys()].map((d) => d + 1))];
    const out = G.all.map((i) => +text[rows[Math.floor(i / G.w)] * G.w + cols[i % G.w]]).map((d) => map[d]);
    if (G.w !== G.h || rnd(2)) return out;               // turn some on their side
    return G.bw === G.bh ? G.all.map((i) => out[(i % G.w) * G.w + Math.floor(i / G.w)]) : out;
  }
  function fromText(text, size) {
    const G = GEO[size], puzzle = reshuffle(text, G), solution = puzzle.slice();
    solve(solution, 1, true, G);
    const clues = puzzle.filter(Boolean).length;
    return { size, puzzle, solution, clues, toFill: puzzle.length - clues };
  }

  // Made ahead of time: SPARE is only used when a fresh puzzle would keep you waiting. RARE holds Legend puzzles with fish so
  // unusual that a phone could take minutes to find one, so one Legend in RARE_ODDS comes from there.
  const SPARE = {
    '9x9': { Master: '800302600000000000090600070084007500000008130175260000030020806400000090760010400 000010073067080009094000005050400020006007000000069300000020008000800900020005060 080000100509001000006000005070860002830010070000300050100004080900256000000030000 804050067020000900000003050700000000502004180000006000406005809007408000000200400 520006847008402000600000001052000000000080003000627000070000900200705000340000065 105000020004020900009080000000860000610900070000007500000004003800000005756000400 700000240004870053060000000003000009010009320040120000050000000600700005009531600 050800200006000010070300840062001000010040000003058000700000020000007500000960300 001000000940000807607250009700003060000000000004009700060400002018670005000090080 001006005030700000004000002103608090080000050460190000000500000200060070007320509 001000000000690457000050000010300590000020070925700003000400000003008100504000030 000010807708300000020000001300006089600700000000843000009000106040072300000900008 002300060105000437000080200006000000040200600070006013000000320003025100004000008 500009003000020740006001209000000000308005006005000900130000508000017000400600000 000500040009030006003200000080000900000000072401700050000906005170005000090043008 200040980680700000003000700700650004004380007000010200000000000030000026090000540 300051000000906020400000070000000410000030000802060009039000007640000800750000600 040002370053007010000000000000030008002000605386500000160000000078020501005801060 700010309009000060000500018005200006028603001000000000000432000000000902004000070 500002000000000302490060005000007260001006007030080000020038000000900040109040000 004000006020095087870400000608000100000507800015000000050008021200034000009000000 080500090300002004009003570526000000000000038000400000000008000001370002000206100 300000000010020000008005000000807005072000608605040900000080300090600207001273080 502300010301048000087200000200005000005060908000010060000000087700030200030000001 000000461800040000010750020050004710000570000030000050902030000076020003080000900 050400308902008050040790000003000870020503901000082000005010000000200600007006030 080100609050000100000002080300040000060008000000030007000300908500027000070006350 085070000000058002000000000500000400273004080000100250039006000400290070700005006 095038070040005000008010090000700300030050060001060007006080004004370009500002080 900301000800000470400070006000095017000000000005800023230000600000000005000104000 080402009970000000002000050020040000005200078000890000000000800148300700700000061 030608500000300000020001040000003100001504230700000050009000008500000903080069410 009420070000000000007605008700000100010000400036800000000040090060000005208709001 000050080000009003700003190060000017800001050000028000001000000900060400278090060 000080020000090703020300408034720000900001000060000800310000000500000900000047060 009008000000050710004207500000500400000004000006090030000801007900400103708000000 090200000000000082007406000082000006400000500309002048030650000000003900050010000 040008000900100400000000705006009000087600200405720000004000020200000087000070601 000957200000800065200000400400068000300490870000000000080001090900020000050000600 009070000000008309460000010002000700890000000040560003000007005000680100050040090', Legend: '005030020000000030006000700039500160000090000000008007400000210010900005082010093 070000400200510000005090062930000100100030620040000038800060000000400000000008076 090000020031000800060000790000000000400302905059710000300200100000000052500071080 000009070006020000008100003780060000600040000020087906000000080004600200132000400 000005203400070090500008000000900030096000001210000040000601500020000000700540000 000800302450130007000000000300000501800060000097003600030700096900000140060080000 028001300000003984000000000900020430000904200000300060000600040710000800209100000 700001000630400000000900017050006400004530000090000800007045902000819006000000000 580090200002000050006005000030000000060080030000460500090000001000004370000100082 012700900000000451084009000008100000001800709390500000000002000060000508009000006 500309000007054008800100000050090000263000000001700040300000080002030900000000470 090072080000000000003060100000008001001900378050630000004000710070000002106500000 005000960800200000000007040000000800107000320380401070700609030060300015004000000 002300000800000950003000401509480006030009000000700000000600010900800305005031060 030200700600050000008070060000000009200000854700900000860020005000010000091007400 000000000027004000008090000000000029700006400305700080000240003050010600001008000 064850009700009050020074006051000000980000200070000400000060010090000000002007800 000060000040500000000100768600050019015000074080010000008090601304000000900820000 030000900260000800800072000701500030080000040000706080900080504000000000040320010 400100076000500200680000000009000000800000192050710400000000089000400500003000040 200350098100000570600000100306400000000500000800210007009004050000190024000000000 000000060005083001200000000900601700700002000016057800800000623092006570000000000 205130000300008100000040006000006040600010039002500080000071000000400000004000203 009600000300000400060002080000000030000270000578001060001900600000703009600108072 000000700001700005000530018120400630070000000000050002403000000010004820006100400 000003000003608020090207180700000600000030000002000790080002000607805000040100000 080400000670000823001000007900280500000090700000506000000040002000000060720060480 900000000014080000200000004000830050500700802630000900000200008005000700060509000 210030004090005010500000900000007000459620070008400100020000006000060040300050281 000000009000530200000708003070004050802600740590080002060000007900000805080000600 008000000200003817500900003000705600400600730050000000000020004300009002000010069 000907000800002003001050700090803400002000001100700000020030070000004930000000500 003000000047100060000769030002600000000000050004003807009007001200040300100000420 000020000700005100420063000000000540000050700061004030000000900640000000100806007 106080000050400060000000000800039000300000002000107000000000004700208096200640103 000001690300480000000000000800075006000000005010002700600010000038700100750690003 000608900005003000386040200090000756000000000004005300008100030630000802000086000 008020007001007980000300000060500094040008060100006000500000003072100400016000000 000002700300010208054900003680000090007408000000006000100060030590000170000000002 720030800000109070005000000000300500600000004200910060900050000003400001060020008' },
    '6x6': { Master: '500102000060000600204500050000002000 053401400300140000000000000005060004 300000024000000006600023010040003000 030160501020000300300040604000000000 030000004300000600053040400000010050 100300000060030004000030000400046050 000063000200000310000502305000026000 400030000401000006600100020300050000 020500065002400001001000000050000300 053000600000000524000100201600000002 000000002005000006500300103020005001 000004016030200000050000030052000001 000006302100005010010400020000000024 006040010000064500020000005006000003 120000500000000060000405053100600030 050000304005003040500000000063200000 050001000000300105000020201400060000 041000000000030005006010200360000000 000600006040200005000010020000501000 600004050200010500400000000000000612', Legend: '410002000000000010160200000000003051 206000040060000050000003504000300015 005000020400000043000160014000300000 050160000000000000400050530200010500 000100050004002000600000020051040300 010500200003000640000005001060620000 300000051200000003200600040000005040 005030003502061003000000000000400600 003002010000000000000340050010002600 004205000060300002040500050000003400 600001200000000030001604000400005000 500000004005203010000036000000010600 042000006003210000000010000560000004 001000500003002004400010060400000030 052300100020000042000500001000040060 020000600040006150000600000020003001 004530000004000600600000016400500100 100000040001002000001023003610000300 000000000256040300200040000001051000 000061600000060002005000400030050200' },
    '6x4': { Master: '200041100026310062006003 063100050630005310100040 005630060020103005500300 104052002040050400403001 006405504600030260600503 045020302005003001201040 620050030060260045400026 103605056103001302300500 410320230100500001140530 020300013052042003035040 060103100064401006005040 430062006300300021120030 060304300160006040054003 530100010503200601001320 100060560013350001020500 650003304050003420200500 040015051042400003013024 602013310600200006506021 105060062500001650500130 050106160500630001400030', Legend: '006040003002301064040301 003005560100400501050042 300041010306205010160005 042015005240500021010060 002030050001403060065400 005031030506200004064005 020060360012002051150030 002001400300051006604050 204503530024002040600300 005204024060501006060501 002605056320035100020030 003610010040600200042160 200045050300406010010006 200300050004320010014203 036210010603150002062500 014206620040050004200105 001500300006020605005024 020063003420100040050200 402300530040100450004601 601045040610050034003060' }
  };
  const RARE = '400800000870010942006000100060700000000003010340081700000930206980002000030047800 708910004060004027020000090000100009000006010040807300004638001600000000089070200 800000200320070146000000007000080694004001000060209800000400301400002060691037000 090003820000040700002006400000600307040098060000400000007000090010070000984230000 040000000007920401001306020000003004600000090009780002008430207904000300000000000 000000070020480100100072000004000001030020600086090400670001308003800000010030907 108200470090017300002000000007040008806000103010000000603070810200068937000000000 000410700060928000010000080000009000900000104280170600007000046600390810000700009 802430610610800034000001200003008000207000400180040070020090060300600790000100003 106700090790403000000000701008004000900600800000030947000028006800100320060300004 000005700002009000600000850020040091709001000080020000000100007048000020201000008 000408000000000000840006003004600001000000940900001508000500070103000050060900200 008000060050020009020790050004000000800030600760900004003800107670004020000000000 506200300390000000000000080000002030000000004009607200200900508080000040041000006 000600000800000002020090530708200900004803200032070040000000059000040070057300000 050000008001306000003042005600080000000701200100005006020000510000000000040000089 000031000700500000000060005000020000501700402062000503053000001070400900000100000 060000590000050467400090000020009010600200300000160000500002000070000935001300070 200030090005000000490007012028001000009000305340000000002070000000000031000018040 030060079002040010900007400000709000003000020061005003000100800000004000029003040 067002083092080000040000700009030000081904030020015006000006900000000000038009070 003005700002009000600000850020040091700001000080920070000100000048000020270000008 060000590002050467400090000020009010600200350000160000500002000070000935001300000 200000008000356000003042000600080001400700200100005006020000517010000000040000089 200000090005000000400057010028001000009040305300000020002070000000900031007508006 000031000700500000000060005000020060501700402002000003053000001070400900000100000 516040300308070002000306000007402030000000804009080000270900010000701000000000006 300600700800001000020000530708200900004800200030070045000000059000040000057380000 000008000000000400845006003004600001600000900900041008000500070103000050060900200 000031000700500000000060005007020060501700400002010003053000021000400900000000000 000031000700500000000060805000000060501700002002000003053000001070450900000100000 000031000700540006010060095040000060501700002000000003053000000000002900090170600 000408000000000000840006003004600001600000900900001508000500070103000050060900200 060000590102050400000700100000009016000040300050100000530970000070000900001000002 300000920500370100080900000000010000100000003003502060002090007000450000004000050 060000590102050400000700000000009016000040300050100000530970001070000900001000002 060000590102050400000700100000009006000240300050100000530970000070000900001000002 000408000006000000840006003004600001600000900900001508000500076103000050000900200 002000000070100008100500000310080005050000076000950000008074100000006000600800403 002000000075100008103500000310080005000000076000950000000074100000006000600800403 007000083092080000040060700000030000081904030000005006000006900000000000038049070 060000090102050400000700000000009016000040350050100000530900001070004900001000002 600000200009040006000007095000020000500790402002010503053000000176000900090003000 001004090005020000493057012508091070000000005340000000002073008000000030000010040 060000590102050400000700100000009006010040300050100000530970000070000900001000002 005001040000008306010060005840005000000790000060000070053000701000400900200000000 000040010100060030005097000004005906020074001000000000048000000000001095000820040 000700020000000001000008453061400000200035000000186005000000107076000090400003000 000000010100060030005097000004005906020074001000000000048000000000401095000820040 000040010100060030405097000000005906020074001000000000048000000000001095000820040 000040010100060030405097000000005906020070301000000000048000000000001095000820040 004070608001300004000802000600000750000760093000000000020000510010038000040000000 712006000000270003000400000006030002050000900021507300034000156007003008000000000 000001690000800000800000503070300400010080020203040006700400030064900001009000000 030060200000080100006007903050090000000002014600400000160800000092000000008520007 009030002072500060000000050000800403010000000306140008850200700000000000200007000 000000200170023800000000007000000100090000000246700090000060340780040020600012005 000390000000100008002070060000000200004050070536000009040020900000800700603000080 060950002024000069800000000080000010400710003007080040602340051030060000000000020 000100007540000010000400090000000034010090002209003600075000000360010500100360000 000400030705000100000082000000000000620003041000104600000000300012097008007005400 043000582026004003000000000000080000000150604009406000005000300372540806600000007 000460001020050700005800006500000300000100902090208000200000007003080005006000200 075040001000207000000008000016305040020000000000002009807050013092000450000000080 000045002601000050020009010000000005103700960092000100000087000006000030300410000 000000930060000005070030010600004000002080009710002063000400000005069100090010700 030060200000080100006007903050090000000002014600400000100800000092000000040520007 100704000000090001700008450060400830200030000000106005000000147006000090009003000 000005700002009003600000850020040090709000000084020005000100007048000020201000008 000000007540000010000400090000001034010090002209003600075000000360010500100360000 000000007540000010000400090000001004003090002209003600075000003060010500100360000 040600700800001000020000530008200900004800200030070040000000009900040008057080000 000901000020500006004067000007020060501700400002010003053000021000450900000000000 000031000700500000010060805047025060001700400002000003453000721000000900000000000 000040010100000730400097060000205980020074001050000000940000000000001005000800040 000060200000940310900007000050709000003000000060280703006000000080004000020870640 075040001000207000000008004016305000020000000000002009807050013092000050000000080 009605701800030002600000000060000003004800000002970005000000050010040000007080106 000001207700508000300060005000020160500700000000000003050089001070400900200000000 060950000024000069800000004080400017000710003007080040002300051030060000040000020 004070038000306000000042100690000050000700203007905040300600000000008400040000080 107000480002000100000060000050030000080900000003700006000300900006001040038049070';
  const RARE_ODDS = 5;

  const ready = {};                                      // fresh puzzles waiting to be played
  const shelf = (level, size) => ready[size + level] || (ready[size + level] = []);
  function makePuzzle(level, size = '9x9', patience = 250) {
    if (level === 'Legend' && size === '9x9' && RARE && !rnd(RARE_ODDS)) return fromBank(RARE, level, size);
    if (shelf(level, size).length) return shelf(level, size).shift();
    const spare = SPARE[size] && SPARE[size][level], stop = Date.now() + patience;
    for (let n = 0; !spare || n === 0 || Date.now() < stop; n++) { const p = attempt(level, size); if (p) return p; }
    return fromBank(spare, level, size);
  }
  // A ready-made puzzle with a new look. Turning one around can change how often it needs notes, so it's graded again every time.
  function fromBank(text, level, size) {
    const all = text.split(' ');
    for (let n = 0, p; ; n++) { p = fromText(all[rnd(all.length)], size); if (n > 60 || fits(study(p.puzzle, GEO[size]), RULES[size][level])) return p; }
  }
  // Does a little work toward the next puzzles. Call it when nothing else is going on; returns false once the shelves are full.
  const WANT = ['Master', 'Legend'].flatMap((l) => ['9x9', '6x6', '6x4'].map((s) => [l, s]));
  function prepare(each = 2) {
    const need = WANT.filter(([l, s]) => shelf(l, s).length < each);
    if (!need.length) return false;
    const [l, s] = need[rnd(need.length)], stop = Date.now() + 25;
    do { const p = attempt(l, s); if (p) { shelf(l, s).push(p); break; } } while (Date.now() < stop);
    return true;
  }

  // ---------- recipes ----------
  // The master above makes and grades every sudoku. A variant only says what's different about it, here and nowhere else:
  //   sizes    the grids it runs through          laps     repeat that size as often as the host picks
  //   hide     what's buried in it (see HIDDEN)   symbols  Symboku
  // To add a variant, add its recipe, then run check_generator.js.
  const ONE = { sizes: ['9x9'] };
  const RECIPES = {
    solo: { standard: ONE, '6x6': { sizes: ['6x6'] }, '6x4': { sizes: ['6x4'] },
      'symboku-9x9': { sizes: ['9x9'], symbols: true }, 'symboku-6x6': { sizes: ['6x6'], symbols: true }, 'symboku-6x4': { sizes: ['6x4'], symbols: true } },
    race: { standard: ONE, pyramid: { sizes: ['9x9', '6x6', '6x4', '6x6', '9x9'] }, marathon: { sizes: ['9x9'], laps: true }, holes: { sizes: ['9x9'], hide: 'holes' }, mines: { sizes: ['9x9'], hide: 'mines' } },
    vs: { thief: ONE, heist: ONE, blitz: ONE, quake: { sizes: ['9x9'], hide: 'quake' }, holes: { sizes: ['9x9'], hide: 'holes' }, mines: { sizes: ['9x9'], hide: 'mines' } }
  };
  // How many are buried, what one costs, and the multipliers among the other squares. Multipliers are for VS only.
  const HIDDEN = {
    quake: { count: 5, cost: 5, multipliers: [2, 2, 2, 2, 2, 3, 3, 3, 5], ms: 3000 },
    holes: { count: 7, vsCount: 6, cost: 0, multipliers: [2, 2, 2, 2, 2, 10], jackpots: [5, 5, 5], size: '6x4' },     // fall in, solve a 6x4 to get out; one is Symboku, three pay 5x in VS once you climb out
    mines: { count: 9, cost: 1, multipliers: [2, 2, 2, 2, 2, 5, 5, 5, 10] }      // blows away the filled squares around it
  };
  const sizesFor = (mode, variant, laps = 1) => { const R = RECIPES[mode][variant]; return R.laps ? Array(laps).fill(R.sizes[0]) : R.sizes; };
  function bury(mode, variant, puzzle) {                 // picks the squares; null if this variant hides nothing
    const H = HIDDEN[RECIPES[mode][variant].hide]; if (!H) return null;
    const open = shuffle([...puzzle.keys()].filter((i) => !puzzle[i])), traps = open.splice(0, (mode === 'vs' && H.vsCount) || H.count), multi = Array(puzzle.length).fill(1);
    if (mode === 'vs') {                                 // a Race has no points, only obstacles
      for (const m of H.multipliers) multi[open.pop()] = m;
      const lucky = shuffle(traps.slice());
      for (const m of H.jackpots || []) multi[lucky.pop()] = m;       // some traps pay out
    }
    return { traps, multi };
  }
  // Sprints: an easy sudoku, already played until only a few squares are left.
  const SPRINT_LEVELS = {
    Easy: { more: 0.625, pace: 2.4, quakes: 1, mines: 2, holes: 1, lives: 3, each: true }, Medium: { more: 0.75, pace: 2.2, quakes: 2, mines: 2, holes: 1, lives: 3 }, Hard: { more: 0.875, pace: 2, quakes: 2, mines: 2, holes: 1, lives: 3 },
    Expert: { more: 1, pace: 1.8, quakes: 2, mines: 2, holes: 1, lives: 1 }, Master: { more: 1, pace: 1.35, quakes: 2, mines: 2, holes: 1, lives: 1 }
  };
  const SPRINTS = [                             // the kinds of round: [name, size, squares left on Expert, seconds to look it over, seconds a square, extras]
    ['9x9', '9x9', 8, 8, 2.8], ['6x4', '6x4', 7, 3, 1.7], ['6x6', '6x6', 10, 4, 1.8],
    ['Symboku', '9x9', 8, 9, 3.4, { symbols: true }], ['Symboku 6x4', '6x4', 7, 4, 2, { symbols: true }],
    ['Earthquake', '9x9', 8, 8, 2.8, { trap: 'quakes', wait: 2 }], ['Landmines', '9x9', 8, 8, 2.8, { trap: 'mines', wait: 12 }], ['Watch Your Step', '9x9', 8, 8, 2.8, { trap: 'holes', wait: 0 }]
  ];
  const SPRINT_HOLE = ['Hole', '6x4', 7, 3, 1.7];
  function sprintRound(level, kind) {
    const [name, size, left, look, each, extra = {}] = kind, L = SPRINT_LEVELS[level], { puzzle, solution } = makePuzzle('Easy', size);
    const blank = [...puzzle.keys()].filter((i) => !puzzle[i]), open = shuffle(blank).slice(0, Math.min(Math.round(left * L.more), blank.length - 2)), count = L[extra.trap] || 0;
    return { name, size, puzzle, solution, open, board: solution.map((d, i) => (open.includes(i) ? 0 : d)), trap: extra.trap, count, at: shuffle(open.slice()).slice(0, count), symbols: !!extra.symbols, secs: (look + open.length * each) * L.pace + count * (extra.wait || 0) };
  }
  return { RECIPES, HIDDEN, sizesFor, bury, SPRINT_LEVELS, SPRINTS, SPRINT_HOLE, sprintRound, nextMove, GEO, CLUES, LEVELS, TECHNIQUES, RULES, solve, study, shuffle, attempt, fromText, makePuzzle, prepare, ready };
})();
if (typeof module !== 'undefined') module.exports = Engine;
// Run as a background worker, it makes Master and Legend puzzles ahead of time without slowing the game down.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) self.onmessage = ({ data: [level, size] }) => { let p = null; while (!p) p = Engine.attempt(level, size); self.postMessage([level, size, p]); };

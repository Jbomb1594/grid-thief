// Grid Thief game server: makes codes, deals puzzles and referees every tap.
// Run with: npm install && npm start
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const LOCK_MS = +(process.env.LOCK_MS || 5000);       // keypad lock after a wrong digit
const COUNTDOWN_MS = +(process.env.COUNTDOWN_MS || 3500);
const MAX_MISTAKES = 3;                               // this many wrong digits and you lose
const LINE_POINTS = 3;                                // bonus for finishing a row, column or box
const IDLE_MS = 10 * 60 * 1000;                       // forget a match nobody is connected to
const MAX_ROOMS = 1000;
// The robot solves the puzzle for real, one step at a time, and takes as long over each step as a person would.
// Scanning is slower the fewer squares can be filled; a digit hiding in a row or column is harder to spot than one in a box; and
// every trick (a pair, a wing, a fish) costs time to find, more for the harder ones. Fitted to Jordan's own times.
const THINK = { base: 2.7, look: 0.36, power: 1.2, line: 4, naked: 8, trick: 8, most: 40 };     // seconds
const FIT = { Easy: 0.9, Medium: 0.78, Hard: 1.46, Expert: 1.53, Master: 1.53, Legend: 1.53 };                   // fine tuning, so Fast is an even match for him
const DELAY = 2;                                       // the one dial for every robot at once: 2 is half speed, 1 is full speed
const ROBOT = { Slow: 1.9, Normal: 1.45, Fast: 1, Insane: 0.68 };
const INSANE_HARD = 0.58;                              // Insane past Easy, where his times vary more: quicker than his best
const QUICKEST = { Slow: 3.5, Normal: 2.7, Fast: 1.9, Insane: 1.1 };      // seconds: nobody places digits faster than this, however easy
const STEAL = { Slow: 25, Normal: 40, Fast: 55, Insane: 70 };             // how often it goes for a bonus square, in 100
// Sharing a grid, or racing with traps, changes the pace. One number for each mode and difficulty, so Fast is a close game everywhere.
const TUNE = {                                        // Master and Legend use Expert's
  vs: {
    thief: { Easy: 0.8, Medium: 0.88, Hard: 1.19, Expert: 1.47 },
    heist: { Easy: 0.96, Medium: 1.1, Hard: 1.56, Expert: 2.36 },
    blitz: { Easy: 0.78, Medium: 0.89, Hard: 0.95, Expert: 0.9 },
    quake: { Easy: 1.47, Medium: 1.27, Hard: 1.17, Expert: 1.36 },
    holes: { Easy: 1.22, Medium: 1.29, Hard: 1.44, Expert: 2.02 },
    mines: { Easy: 1.15, Medium: 1.15, Hard: 1.19, Expert: 1.41 }
  },
  race: {
    holes: { Easy: 1.02, Medium: 1.09, Hard: 1.37, Expert: 1.62 },
    mines: { Easy: 1.02, Medium: 1.01, Hard: 1.21, Expert: 1.12 }
  }
};
const SHARED = { Slow: 1.2, Normal: 1.2, Fast: 1, Insane: 0.8 };           // on a grid you share, your digits help it along
const tuned = (room) => { const t = (TUNE[room.mode] || {})[room.variant] || {}; return (t[room.level] || t.Expert || 1) * (room.mode === 'vs' ? SHARED[room.speed] : 1); };
const robotPace = (speed, level) => FIT[level] * (speed === 'Insane' && level !== 'Easy' ? INSANE_HARD : ROBOT[speed]);
const ROBOT_SCALE = +(process.env.ROBOT_SCALE || 1);
const VARIANTS = { race: ['standard', 'pyramid', 'marathon', 'holes', 'mines'], vs: ['thief', 'heist', 'blitz', 'quake', 'holes', 'mines'] };
const PYRAMID = ['9x9', '6x6', '6x4', '6x6', '9x9'];
const BLITZ_MS = +(process.env.BLITZ_MS || 180000);     // Blitz lasts three minutes
// Modes with hidden squares: how many traps, what one costs, and the multipliers hidden among the rest.
const TRAPS = {
  quake: { count: 5, cost: 5, multipliers: [2, 2, 2, 2, 2, 3, 3, 3, 5], ms: 3000 },
  holes: { count: 7, vsCount: 6, cost: 0, multipliers: [2, 2, 2, 2, 2, 10], jackpots: [5, 5, 5] },     // fall in, solve a 6x4 to get out; one is Symboku, three pay 5x in VS once you climb out
  mines: { count: 9, cost: 1, multipliers: [2, 2, 2, 2, 2, 5, 5, 5, 10] }      // blows away the filled squares around it
};
const AROUND = [...Array(81).keys()].map((i) => [...Array(81).keys()].filter((k) => k !== i && Math.abs((k % 9) - (i % 9)) < 2 && Math.abs(Math.floor(k / 9) - Math.floor(i / 9)) < 2));
// ---------- sudoku ----------
const { GEO, shuffle, solve, makePuzzle, prepare, nextMove, LEVELS } = require('./engine');
const boxOf = (i) => Math.floor(i / 27) * 3 + Math.floor((i % 9) / 3);
const LINES = [];
for (let n = 0; n < 9; n++) {
  const all = [...Array(81).keys()];
  LINES.push({ name: 'a row', at: all.filter((i) => Math.floor(i / 9) === n) });
  LINES.push({ name: 'a column', at: all.filter((i) => i % 9 === n) });
  LINES.push({ name: 'a box', at: all.filter((i) => boxOf(i) === n) });
}
// ---------- matches ----------
const WORDS = 'KITE MOTH FERN LAMP WOLF PLUM SAND FROG BELL CROW MINT DUSK HAWK JADE LIME NEST OPAL PINE REEF SEAL TIDE VINE WREN YARN ACRE BOLT CLAY DOVE ECHO FLAX GULL HERB IRIS KELP LARK MAZE NOVA ONYX PEAR QUAY ROOK SAGE TEAL URN VALE WAND YEW ZINC'.split(' ');
const rooms = new Map();
const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 14) || 'Player';

function newCode() {
  let code;
  do code = WORDS[crypto.randomInt(WORDS.length)] + crypto.randomInt(10, 100); while (rooms.has(code));
  return code;
}
const newPlayer = (name, ws) => ({ name: cleanName(name), token: crypto.randomBytes(16).toString('hex'), ws, wins: 0, again: false });

// Race can run through several puzzles. Later ones are made while people play, so nobody waits for them.
const sizesFor = (room) => (room.variant === 'pyramid' ? PYRAMID : Array(room.variant === 'marathon' ? room.laps : 1).fill('9x9'));
function stageAt(room, k) {
  while (room.made.length <= k) room.made.push(makePuzzle(room.level, room.sizes[room.made.length]));
  return room.made[k];
}
const stageOf = (room, p) => stageAt(room, Math.min(p.stage || 0, room.sizes.length - 1));
function makeAhead(room) {
  if (room.made.length >= room.sizes.length || !rooms.has(room.code) || room.phase === 'done') return;
  const game = room.game;
  setTimeout(() => { if (room.game === game && room.phase !== 'done') { stageAt(room, room.made.length); makeAhead(room); } }, 150);
}
const progress = (room, p) => {
  if (!room.made || !room.made.length) return 0;
  const total = room.sizes.length, k = Math.min(p.stage || 0, total);
  return k === total ? 100 : Math.floor(((k + (p.here || 0) / room.made[k].toFill) / total) * 100);
};

// VS shares one grid; in a Race each player has their own, with the same squares hidden in it.
const fieldOf = (room, p) => (room.mode === 'vs' ? room : p);

function snapshot(room, me) {
  const now = Date.now(), dealt = room.puzzle && room.phase !== 'lobby' && room.phase !== 'count';
  const p = room.players[me], here = dealt ? p.hole || stageOf(room, p) : null, field = fieldOf(room, p), traps = dealt && TRAPS[room.variant];
  return {
    t: 'state', me, code: room.code, mode: room.mode, variant: room.variant, laps: room.laps, level: room.level, phase: room.phase, game: room.game,
    startIn: Math.max(0, (room.startAt || 0) - now),
    elapsed: (room.endAt || now) - (room.startAt || now),
    lock: Math.max(0, (p.lockUntil || 0) - now),
    size: here ? here.size : '9x9', stage: p.hole ? 'hole' + p.hits : p.stage || 0, hole: !!p.hole, symbols: !!(p.hole && p.hole.symbols), trap: !!TRAPS[room.variant], stages: room.sizes ? room.sizes.length : 1,
    timeLeft: room.variant === 'blitz' && room.startAt ? Math.max(0, room.startAt + BLITZ_MS - (room.endAt || now)) : null, timeUp: !!room.timeUp,
    puzzle: here ? here.puzzle.join('') : null,
    board: dealt ? (p.hole || field).board.join('') : null,
    own: dealt && room.mode === 'vs' && !p.hole ? room.own.join('') : null,
    quake: Math.max(0, (p.quakeUntil || 0) - now), multi: traps ? field.multi.map((m, i) => (field.board[i] && !room.players.some((q) => q.hole && q.hole.at === i) ? m : 1)) : null, cracks: traps ? field.cracks : [],
    speed: room.speed, news: room.news, winner: room.winner, left: !!room.left, forfeit: !!room.forfeit, out: room.out,
    players: room.players.map((q) => ({
      name: q.name, bot: !!q.bot, online: q.bot || !!q.ws, wins: q.wins, again: q.again, score: q.score || 0, mistakes: q.mistakes || 0, hits: q.hits || 0, inHole: !!q.hole, stolen: q.stolen || 0, shaking: (q.quakeUntil || 0) > now, squares: q.squares || 0, lines: q.lines || 0,
      stage: q.stage || 0, percent: progress(room, q)
    }))
  };
}
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const tell = (room) => { room.touched = Date.now(); room.players.forEach((p, i) => send(p.ws, snapshot(room, i))); };

function deal(room) {
  Object.assign(room, { sizes: sizesFor(room), made: [], timeUp: false });
  const { puzzle, solution } = stageAt(room, 0);
  Object.assign(room, {
    puzzle, solution, board: puzzle.slice(), own: Array(81).fill(0),
    phase: 'count', startAt: Date.now() + COUNTDOWN_MS, endAt: null, winner: null, left: false, forfeit: false, out: -1, news: null, game: room.game + 1
  });
  for (const p of room.players) Object.assign(p, { board: puzzle.slice(), stage: 0, here: 0, stolen: 0, hits: 0, hole: null, quakeUntil: 0, score: 0, mistakes: 0, squares: 0, lines: 0, lockUntil: 0, again: !!p.bot });
  const T = TRAPS[room.variant];
  if (T) {
    const open = shuffle([...puzzle.keys()].filter((i) => !puzzle[i])), traps = open.splice(0, (room.mode === 'vs' && T.vsCount) || T.count), multi = Array(81).fill(1);
    if (room.mode === 'vs') {                                         // a Race has no points, only obstacles
      for (const m of T.multipliers) multi[open.pop()] = m;
      const lucky = shuffle(traps.slice());
      for (const m of T.jackpots || []) multi[lucky.pop()] = m;       // some traps pay out
    }
    for (const field of room.mode === 'vs' ? [room] : room.players) Object.assign(field, { traps: new Set(traps), multi: multi.slice(), cracks: [] });
    room.symbolHole = traps[0];
  }
  room.timer = setTimeout(() => { room.phase = 'play'; tell(room); robotNext(room);
    if (room.variant === 'blitz') room.timer = setTimeout(() => { room.timeUp = true; finish(room, leader(room)); tell(room); }, BLITZ_MS);
  }, COUNTDOWN_MS);
  tell(room);
  makeAhead(room);
}
const leader = (room) => { const [a, b] = room.players; return a.score === b.score ? -1 : a.score > b.score ? 0 : 1; };
function finish(room, winner) {
  clearTimeout(room.timer); clearTimeout(room.robot);
  room.phase = 'done'; room.winner = winner; room.endAt = Date.now();
  if (winner >= 0) room.players[winner].wins++;
}

// ---------- robot ----------
const minds = new WeakMap();                           // the notes a robot has crossed out so far, for each puzzle
const mindOf = (here) => minds.get(here) || minds.set(here, here.puzzle.map(() => 0)).get(here);
const thinkTime = (m) => Math.min(THINK.most, THINK.base + THINK.look * Math.pow(m.blank / m.open, THINK.power) * (m.how === 'box' ? 1 : THINK[m.how])) + m.tricks.reduce((s, t) => s + THINK.trick * (1 + t / 6), 0);
function robotPlan(room) {
  const vs = room.mode === 'vs', bot = room.players[1], board = (bot.hole || fieldOf(room, bot)).board, here = bot.hole || stageOf(room, bot), G = GEO[here.size];
  const pick = (a) => a[crypto.randomInt(a.length)], open = [...board.keys()].filter((i) => !board[i]);
  if (!open.length) return null;
  const steals = vs && !TRAPS[room.variant] ? open.filter((i) => LINES.some((l) => l.at.includes(i) && l.at.every((k) => k === i || board[k]))) : [];
  if (room.variant === 'heist') {                                // the biggest haul first
    const haul = (k) => loot(room, 1, LINES.filter((l) => l.at.includes(k) && l.at.every((x) => x === k || board[x]))).length, best = Math.max(0, ...steals.map(haul));
    steals.splice(0, steals.length, ...steals.filter((k) => haul(k) === best));
  }
  if (steals.length && crypto.randomInt(100) < STEAL[room.speed]) return { i: pick(steals), here, seconds: THINK.base + 1.5 };
  const mind = mindOf(here).slice(), m = nextMove(board, mind, G);
  if (m) return { i: m.i, here, mind, seconds: thinkTime(m), stuck: m.tricks.length > 0 };
  return { i: pick(open), here, seconds: THINK.most, stuck: true };
}
// `kept` is thinking already done, when the board changed before the robot finished.
function robotNext(room, kept = 0) {
  clearTimeout(room.robot);
  if (room.phase !== 'play' || !room.players[1].bot) return;
  const bot = room.players[1], plan = robotPlan(room), now = Date.now();
  if (!plan) return;
  const shared = tuned(room);
  const ms = Math.max(plan.seconds * robotPace(room.speed, room.level) * shared, QUICKEST[room.speed] * shared) * DELAY * (750 + crypto.randomInt(500)) * ROBOT_SCALE;
  room.plan = Object.assign(plan, { from: now - kept });
  room.robot = setTimeout(() => { robotMove(room); robotNext(room); }, Math.max(ROBOT_SCALE * 700, ms - kept) + Math.max(0, (bot.quakeUntil || 0) - now, (bot.lockUntil || 0) - now));
}
function robotMove(room) {
  if (room.phase !== 'play' || !room.players[0].ws) return;      // it waits while you are disconnected
  const bot = room.players[1], { i, here, mind } = room.plan, G = GEO[here.size];
  if (here !== (bot.hole || stageOf(room, bot)) || (bot.hole || fieldOf(room, bot)).board[i]) return;   // you got there first
  if (mind) minds.set(here, mind);
  const right = here.solution[i];
  place(room, 1, i, bot.mistakes < MAX_MISTAKES - 1 && crypto.randomInt(100) < 3 ? (right % G.n) + 1 : right);   // now and then it slips
}

// Heist: a score is the squares you own right now. Finishing a line takes your rival's squares in it.
const loot = (room, me, lines) => [...new Set(lines.flatMap((l) => l.at))].filter((k) => room.own[k] === 2 - me);
function heist(room, me, i, closed) {
  const taken = loot(room, me, closed);
  room.own[i] = me + 1;
  for (const k of taken) room.own[k] = me + 1;
  room.players[me].stolen += taken.length;
  room.players.forEach((q, n) => { q.score = room.own.filter((o) => o === n + 1).length; });
  room.news = { who: me, gain: 1 + taken.length, stole: taken.length, lines: closed.map((l) => l.name) };
  if (room.board.every(Boolean)) finish(room, leader(room));
  tell(room);
}

// A square was filled in a mode with hidden traps and multipliers.
function spring(room, me, i, field) {
  const p = room.players[me], T = TRAPS[room.variant], last = room.variant === 'holes' && field.traps.has(i) && field.board.every(Boolean);
  if (last) field.multi[i] = 1;                         // the game ends here, so there's no climbing out: a hole in the last square is a plain square
  const hit = field.traps.delete(i) && !last ? room.variant : '';
  const worth = room.mode === 'race' ? 0 : field.multi[i], gain = hit === 'holes' ? 0 : room.mode === 'race' ? 0 : hit && T.cost ? -T.cost : worth;   // a hole pays when you climb out, not when you fall in
  let cleared = 0;
  p.score += gain;
  if (room.mode === 'vs') room.own[i] = me + 1;
  if (hit) { p.hits++; field.cracks.push(i); }
  if (hit === 'quake') {                                // the ground shakes for whoever stepped on it
    p.quakeUntil = Date.now() + T.ms;
    setTimeout(() => { if (room.phase === 'play') tell(room); }, T.ms + 30);
  }
  if (hit === 'holes') {
    const h = makePuzzle(room.level, '6x4');
    p.hole = { ...h, board: h.puzzle.slice(), symbols: i === room.symbolHole, at: i, worth };
  }
  if (hit === 'mines') for (const k of AROUND[i]) if (field.board[k] && !room.puzzle[k]) {
    field.board[k] = 0; field.multi[k] = 1; cleared++;   // can be filled again, but a multiplier only pays once
    field.cracks = field.cracks.filter((x) => x !== k);
    if (room.mode === 'vs') room.own[k] = 0; else p.here--;
  }
  room.news = { who: me, gain, lines: [], hit, cleared };
}

function place(room, me, i, d, stage) {
  const p = room.players[me], field = fieldOf(room, p), board = (p.hole || field).board;
  if (room.phase !== 'play' || (stage !== undefined && stage !== (p.hole ? 'hole' + p.hits : p.stage))) return;
  const here = p.hole || stageOf(room, p), G = GEO[here.size];
  if (!Number.isInteger(i) || i < 0 || i >= G.all.length || !Number.isInteger(d) || d < 1 || d > G.n) return;
  // Someone got there first, or the keypad is still locked: just resend the truth.
  if (Date.now() < Math.max(p.lockUntil || 0, p.quakeUntil || 0) || board[i]) return send(p.ws, snapshot(room, me));
  if (here.solution[i] !== d) {
    p.lockUntil = Date.now() + LOCK_MS;
    send(p.ws, { t: 'wrong', i, d, lock: LOCK_MS });
    if (!p.hole && ++p.mistakes >= MAX_MISTAKES) { room.out = me; finish(room, 1 - me); }
    return tell(room);
  }
  board[i] = d;
  if (me === 0 && room.mode === 'vs' && !p.hole && room.players[1].bot && room.plan && (room.plan.stuck || room.plan.i === i)) setTimeout(() => robotNext(room, room.plan.i === i ? 0 : Date.now() - room.plan.from));   // you took its square, so it looks again; or your digit unstuck it
  if (p.hole) {                                       // squares down here don't score
    if (board.every(Boolean)) {
      const { at, worth } = p.hole;
      p.hole = null; p.score += worth;                // out at last: now you've earned that square
      if (room.mode === 'vs') room.news = { who: me, gain: worth, lines: [], hit: 'out', at };
    }
    return tell(room);
  }
  p.squares++; p.here++;
  const closed = room.mode === 'race' ? [] : LINES.filter((l) => l.at.includes(i) && l.at.every((k) => board[k]));
  p.lines += closed.length;
  if (TRAPS[room.variant]) spring(room, me, i, field);
  else if (room.mode === 'vs') {
    if (room.variant === 'heist') return heist(room, me, i, closed);
    const gain = 1 + closed.length * LINE_POINTS;
    p.score += gain;
    room.own[i] = me + 1;
    room.news = { who: me, gain, lines: closed.map((l) => l.name) };
  }
  if (board.every(Boolean)) {
    if (TRAPS[room.variant]) p.hole = null;
    if (room.mode === 'vs') finish(room, leader(room));
    else if (++p.stage >= room.sizes.length) finish(room, me);
    else Object.assign(p, { board: stageOf(room, p).puzzle.slice(), here: 0, mistakes: 0, lockUntil: 0 });   // on to the next puzzle, with a clean slate
  }
  tell(room);
}

function drop(room, me) {   // the player chose to leave
  const p = room.players[me];
  p.ws = null;
  if (room.phase === 'lobby' && me === 1) { room.players.pop(); return tell(room); }
  if (room.phase === 'play' || room.phase === 'count') { room.forfeit = true; finish(room, 1 - me); return close(room, me); }
  close(room, me);
}
function close(room, leaver) {
  clearTimeout(room.timer); clearTimeout(room.robot);
  room.left = true;
  tell(room);
  const other = room.players[1 - leaver];
  if (room.phase === 'lobby' && other) send(other.ws, { t: 'gone', why: 'The match was closed.' });
  if (rooms.get(room.code) === room) rooms.delete(room.code);
}

setInterval(() => {
  for (const [code, room] of rooms) {
    if (room.players.some((p) => p.ws)) room.touched = Date.now();
    else if (Date.now() - room.touched > IDLE_MS) { clearTimeout(room.timer); clearTimeout(room.robot); rooms.delete(code); }
  }
}, 30000).unref();

// ---------- web server ----------
const FILES = { '/engine.js': ['engine.js', 'text/javascript; charset=utf-8'], '/': ['index.html', 'text/html; charset=utf-8'], '/manifest.json': ['manifest.json', 'application/manifest+json'], '/icon-192.png': ['icon-192.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'] };
const server = http.createServer((req, res) => {
  const file = FILES[req.url.split('?')[0]];
  if (!file) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(__dirname, file[0]), (err, data) => {
    if (err) { res.writeHead(500); return res.end('Missing file: ' + file[0]); }
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 1024 });
wss.on('connection', (ws) => {
  let room = null, misses = 0;
  const seat = () => (room ? room.players.findIndex((p) => p.ws === ws) : -1);
  const sit = (r, me) => { room = r; send(ws, { t: 'seat', code: r.code, token: r.players[me].token }); tell(r); };
  const no = (why) => send(ws, { t: 'gone', why });
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    const me = seat();
    if (m.t === 'ping') return send(ws, { t: 'pong' });

    if (me < 0) {
      if (m.t === 'create') {
        if (rooms.size >= MAX_ROOMS) return no('The server is full. Try again in a few minutes.');
        const mode = m.mode === 'vs' ? 'vs' : 'race';
        const r = { code: newCode(), mode, variant: VARIANTS[mode].includes(m.variant) ? m.variant : VARIANTS[mode][0], laps: 3, level: 'Medium', speed: 'Normal', phase: 'lobby', game: 0, players: [newPlayer(m.name, ws)], touched: Date.now() };
        rooms.set(r.code, r);
        return sit(r, 0);
      }
      const r = rooms.get(cleanCode(m.code));
      if (m.t === 'join') {
        if (misses >= 20) return no('Too many tries. Reopen the app and check the code.');
        if (!r) { misses++; return no('No match has that code. Check it with your friend.'); }
        if (r.players.length > 1) return no(r.players[1].bot ? 'That match is against a robot. Ask your friend for a new code.' : 'That match already has two players.');
        r.players.push(newPlayer(m.name, ws));
        return sit(r, 1);
      }
      if (m.t === 'rejoin') {
        const k = r ? r.players.findIndex((p) => p.token === m.token) : -1;
        if (k < 0) return no('');
        const old = r.players[k].ws;
        r.players[k].ws = ws;
        if (old && old !== ws) old.close();
        return sit(r, k);
      }
      return;
    }

    if (m.t === 'place') place(room, me, m.i, m.d, m.stage);
    else if (m.t === 'end' && room.phase === 'play') { room.forfeit = true; finish(room, 1 - me); tell(room); }   // give up, but stay for a rematch
    else if (m.t === 'level' && me === 0 && room.phase === 'lobby' && LEVELS.includes(m.level)) { room.level = m.level; tell(room); }
    else if (m.t === 'robot' && me === 0 && room.phase === 'lobby') {
      if (m.on && room.players.length === 1) room.players.push({ ...newPlayer('Robot', null), bot: true });
      else if (!m.on && room.players[1] && room.players[1].bot) room.players.pop();
      tell(room);
    } else if (m.t === 'speed' && me === 0 && room.phase === 'lobby' && Object.hasOwn(ROBOT, m.speed)) { room.speed = m.speed; tell(room); }
    else if (m.t === 'start' && me === 0 && room.phase === 'lobby' && room.players.length === 2) deal(room);
    else if (m.t === 'laps' && me === 0 && room.phase === 'lobby' && [3, 5, 7, 9].includes(m.laps)) { room.laps = m.laps; tell(room); }
    else if (m.t === 'again' && room.phase === 'done' && !room.left) {
      room.players[me].again = true;
      if (room.players.every((p) => p.again)) deal(room); else tell(room);
    } else if (m.t === 'leave') { const r = room; room = null; drop(r, me); }
  });
  ws.on('close', () => {
    const me = seat();
    if (me >= 0) { room.players[me].ws = null; tell(room); }
  });
});
// Between matches, get fresh Master and Legend puzzles ready.
setInterval(() => { if (![...rooms.values()].some((r) => r.phase === 'play' || r.phase === 'count')) prepare(); }, 400).unref();
setInterval(() => wss.clients.forEach((ws) => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 15000).unref();

if (require.main === module) server.listen(PORT, () => console.log('Grid Thief is running on port ' + PORT));
module.exports = { server, rooms, makePuzzle, solve };

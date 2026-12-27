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
const ROBOT = { Slow: 16, Normal: 10, Fast: 6 };        // robot: average seconds per square
const ROBOT_SCALE = +(process.env.ROBOT_SCALE || 1);
const CLUES = { Easy: 42, Medium: 34, Hard: 29, Expert: 25 };

// ---------- sudoku ----------
const boxOf = (i) => Math.floor(i / 27) * 3 + Math.floor((i % 9) / 3);
const LINES = [];
for (let n = 0; n < 9; n++) {
  const all = [...Array(81).keys()];
  LINES.push({ name: 'a row', at: all.filter((i) => Math.floor(i / 9) === n) });
  LINES.push({ name: 'a column', at: all.filter((i) => i % 9 === n) });
  LINES.push({ name: 'a box', at: all.filter((i) => boxOf(i) === n) });
}
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// Counts solutions up to `limit`; with `keep`, leaves the first one found in the board.
function solve(b, limit, keep) {
  const row = Array(9).fill(0), col = Array(9).fill(0), box = Array(9).fill(0);
  b.forEach((d, i) => { if (d) { const m = 1 << d; row[Math.floor(i / 9)] |= m; col[i % 9] |= m; box[boxOf(i)] |= m; } });
  const go = () => {
    let best = -1, options = null;
    for (let i = 0; i < 81; i++) {
      if (b[i]) continue;
      const used = row[Math.floor(i / 9)] | col[i % 9] | box[boxOf(i)], c = [];
      for (let d = 1; d < 10; d++) if (!(used & (1 << d))) c.push(d);
      if (!c.length) return 0;
      if (!options || c.length < options.length) { best = i; options = c; if (c.length === 1) break; }
    }
    if (best < 0) return 1;
    let found = 0;
    const r = Math.floor(best / 9), c = best % 9, x = boxOf(best);
    for (const d of keep ? shuffle(options) : options) {
      const m = 1 << d;
      b[best] = d; row[r] |= m; col[c] |= m; box[x] |= m;
      found += go();
      if (keep && found) return found;
      b[best] = 0; row[r] &= ~m; col[c] &= ~m; box[x] &= ~m;
      if (found >= limit) break;
    }
    return found;
  };
  return go();
}

function makePuzzle(level) {
  let best = null;
  for (let tries = 0; tries < 12; tries++) {
    const solution = Array(81).fill(0);
    solve(solution, 1, true);
    const puzzle = solution.slice();
    let clues = 81;
    for (const i of shuffle([...Array(81).keys()])) {
      if (clues <= CLUES[level]) break;
      const was = puzzle[i];
      puzzle[i] = 0;
      if (solve(puzzle.slice(), 2) === 1) clues--; else puzzle[i] = was;
    }
    if (!best || clues < best.clues) best = { puzzle, solution, clues };
    if (best.clues <= CLUES[level]) break;
  }
  return best;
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

function snapshot(room, me) {
  const now = Date.now(), dealt = room.puzzle && room.phase !== 'lobby' && room.phase !== 'count';
  const p = room.players[me];
  return {
    t: 'state', me, code: room.code, mode: room.mode, level: room.level, phase: room.phase, game: room.game,
    startIn: Math.max(0, (room.startAt || 0) - now),
    elapsed: (room.endAt || now) - (room.startAt || now),
    lock: Math.max(0, (p.lockUntil || 0) - now),
    puzzle: dealt ? room.puzzle.join('') : null,
    board: dealt ? (room.mode === 'vs' ? room.board : p.board).join('') : null,
    own: dealt && room.mode === 'vs' ? room.own.join('') : null,
    speed: room.speed, news: room.news, winner: room.winner, left: !!room.left, forfeit: !!room.forfeit, out: room.out,
    players: room.players.map((q) => ({
      name: q.name, bot: !!q.bot, online: q.bot || !!q.ws, wins: q.wins, again: q.again, score: q.score || 0, mistakes: q.mistakes || 0, squares: q.squares || 0, lines: q.lines || 0,
      percent: room.toFill ? Math.floor(((q.squares || 0) / room.toFill) * 100) : 0
    }))
  };
}
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const tell = (room) => { room.touched = Date.now(); room.players.forEach((p, i) => send(p.ws, snapshot(room, i))); };

function deal(room) {
  const { puzzle, solution } = makePuzzle(room.level);
  Object.assign(room, {
    puzzle, solution, board: puzzle.slice(), own: Array(81).fill(0), toFill: puzzle.filter((d) => !d).length,
    phase: 'count', startAt: Date.now() + COUNTDOWN_MS, endAt: null, winner: null, left: false, forfeit: false, out: -1, news: null, game: room.game + 1
  });
  for (const p of room.players) Object.assign(p, { board: puzzle.slice(), score: 0, mistakes: 0, squares: 0, lines: 0, lockUntil: 0, again: !!p.bot });
  room.timer = setTimeout(() => { room.phase = 'play'; tell(room); robotNext(room); }, COUNTDOWN_MS);
  tell(room);
}
function finish(room, winner) {
  clearTimeout(room.timer); clearTimeout(room.robot);
  room.phase = 'done'; room.winner = winner; room.endAt = Date.now();
  if (winner >= 0) room.players[winner].wins++;
}

// ---------- robot ----------
function robotNext(room) {
  clearTimeout(room.robot);
  if (room.phase !== 'play' || !room.players[1].bot) return;
  room.robot = setTimeout(() => { robotMove(room); robotNext(room); }, ROBOT[room.speed] * ROBOT_SCALE * (600 + crypto.randomInt(800)));
}
function robotMove(room) {
  if (room.phase !== 'play' || !room.players[0].ws) return;      // it waits while you are disconnected
  const vs = room.mode === 'vs', board = vs ? room.board : room.players[1].board;
  const pick = (a) => a[crypto.randomInt(a.length)];
  const open = [...board.keys()].filter((i) => !board[i]);
  const options = (i) => { const seen = new Set(LINES.filter((l) => l.at.includes(i)).flatMap((l) => l.at.map((k) => board[k]))); return 9 - [...seen].filter(Boolean).length; };
  const steals = vs ? open.filter((i) => LINES.some((l) => l.at.includes(i) && l.at.every((k) => k === i || board[k]))) : [];
  const fewest = Math.min(...open.map(options));
  const i = steals.length && crypto.randomInt(100) < 55 ? pick(steals) : pick(open.filter((k) => options(k) === fewest));
  const right = room.solution[i];
  place(room, 1, i, room.players[1].mistakes < MAX_MISTAKES - 1 && crypto.randomInt(100) < 3 ? (right % 9) + 1 : right);   // now and then it slips
}

function place(room, me, i, d) {
  const p = room.players[me], board = room.mode === 'vs' ? room.board : p.board;
  if (room.phase !== 'play' || !Number.isInteger(i) || i < 0 || i > 80 || !Number.isInteger(d) || d < 1 || d > 9) return;
  // Someone got there first, or the keypad is still locked: just resend the truth.
  if (Date.now() < (p.lockUntil || 0) || board[i]) return send(p.ws, snapshot(room, me));
  if (room.solution[i] !== d) {
    p.lockUntil = Date.now() + LOCK_MS;
    send(p.ws, { t: 'wrong', i, d, lock: LOCK_MS });
    if (++p.mistakes >= MAX_MISTAKES) { room.out = me; finish(room, 1 - me); }
    return tell(room);
  }
  board[i] = d;
  p.squares++;
  const closed = LINES.filter((l) => l.at.includes(i) && l.at.every((k) => board[k]));
  p.lines += closed.length;
  if (room.mode === 'vs') {
    const gain = 1 + closed.length * LINE_POINTS;
    p.score += gain;
    room.own[i] = me + 1;
    room.news = { who: me, gain, lines: closed.map((l) => l.name) };
  }
  if (board.every(Boolean)) {
    const [a, b] = room.players;
    finish(room, room.mode === 'race' ? me : a.score === b.score ? -1 : a.score > b.score ? 0 : 1);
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
const FILES = { '/': ['index.html', 'text/html; charset=utf-8'], '/manifest.json': ['manifest.json', 'application/manifest+json'], '/icon-192.png': ['icon-192.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'] };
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
        const r = { code: newCode(), mode: m.mode === 'vs' ? 'vs' : 'race', level: 'Medium', speed: 'Normal', phase: 'lobby', game: 0, players: [newPlayer(m.name, ws)], touched: Date.now() };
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

    if (m.t === 'place') place(room, me, m.i, m.d);
    else if (m.t === 'end' && room.phase === 'play') { room.forfeit = true; finish(room, 1 - me); tell(room); }   // give up, but stay for a rematch
    else if (m.t === 'level' && me === 0 && room.phase === 'lobby' && Object.hasOwn(CLUES, m.level)) { room.level = m.level; tell(room); }
    else if (m.t === 'robot' && me === 0 && room.phase === 'lobby') {
      if (m.on && room.players.length === 1) room.players.push({ ...newPlayer('Robot', null), bot: true });
      else if (!m.on && room.players[1] && room.players[1].bot) room.players.pop();
      tell(room);
    } else if (m.t === 'speed' && me === 0 && room.phase === 'lobby' && Object.hasOwn(ROBOT, m.speed)) { room.speed = m.speed; tell(room); }
    else if (m.t === 'start' && me === 0 && room.phase === 'lobby' && room.players.length === 2) deal(room);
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
setInterval(() => wss.clients.forEach((ws) => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 15000).unref();

if (require.main === module) server.listen(PORT, () => console.log('Grid Thief is running on port ' + PORT));
module.exports = { server, rooms, makePuzzle, solve };

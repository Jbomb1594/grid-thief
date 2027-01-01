// Run after any change to the generator, and whenever a variant is added:  node check_generator.js [puzzles per kind]
// Judges every puzzle with its own separate solver, then goes through every recipe in engine.js: Solo, Sprints, Race and VS.
const E=require('./engine.js'),S=require('./server.js'),WS=require('ws');
const N=+process.argv[2]||60;let bad=0;const fail=(...a)=>{bad++;if(bad<15)console.log('  PROBLEM',...a)};
function count(P,size){const[w,h]=size.split('x').map(Number),n=w,bw=3,bh=size==='9x9'?3:2;const g=[...P],full=(1<<(n+1))-2;let c=0;
 const ok=(i)=>{let m=full;const x=i%w,y=(i-x)/w;for(let k=0;k<w*h;k++){const a=k%w,b=(k-a)/w;if(k!==i&&g[k]&&(a===x||b===y||((a/bw|0)===(x/bw|0)&&(b/bh|0)===(y/bh|0))))m&=~(1<<g[k])}return m};
 const pop=m=>{let q=0;while(m){m&=m-1;q++}return q};
 (function go(){if(c>1)return;let best=-1,bm=0,bp=99;for(let i=0;i<w*h;i++)if(!g[i]){const m=ok(i),p=pop(m);if(p<bp){bp=p;best=i;bm=m}if(!p)return}if(best<0){c++;return}for(let d=1;d<=n;d++)if(bm>>d&1){g[best]=d;go();g[best]=0}})();return c}
function judge(tag,size,level,q){const p=[...q.puzzle].map(Number),s=[...q.solution].map(Number),[w,h]=size.split('x').map(Number);
 if(p.length!==w*h)return fail(tag,'wrong size',p.length);if(s.some(x=>!x))fail(tag,'answer has gaps');if(p.some((x,i)=>x&&x!==s[i]))fail(tag,'clue disagrees with answer');
 if(count(p,size)!==1)fail(tag,'not exactly one answer',p.join(''));if(count(s,size)!==1)fail(tag,'answer breaks the rules');
 const r=E.study(p,E.GEO[size]),R=E.RULES[size][level];if(!r.ok)fail(tag,'needs guessing',p.join(''));
 else if(r.hardest>(R.to??99)||r.hardest<(R.from||0)||r.notes<(R.notes||0))fail(tag,'wrong level, hardest',E.TECHNIQUES[r.hardest],p.join(''))}
(async()=>{
 for(const size of Object.keys(E.GEO))for(const level of E.LEVELS){const ms=[],seen=new Set;for(let i=0;i<N;i++){const t=process.hrtime.bigint();let q,k=0;do{q=E.attempt(level,size);k++}while(!q);ms.push(Number(process.hrtime.bigint()-t)/1e6);judge(size+' '+level+' fresh',size,level,q);seen.add(q.puzzle.join(''))}
  for(let i=0;i<Math.min(N,40);i++)judge(size+' '+level+' as played',size,level,E.makePuzzle(level,size,0));
  ms.sort((a,b)=>a-b);console.log(size.padEnd(4),level.padEnd(7),'different',seen.size+'/'+N,'| ms: middle',ms[N>>1].toFixed(1),'95%',ms[N*.95|0].toFixed(0),'worst',ms[N-1].toFixed(0),'| over 250ms',ms.filter(x=>x>250).length)}
 if(process.env.ONLY==='gen'){console.log(bad?bad+' PROBLEMS':'ALL GOOD');process.exit()}
 for(const [id,R] of Object.entries(E.RECIPES.solo)){const b0=bad;let n=0;for(const size of R.sizes)for(const level of E.LEVELS)for(let i=0;i<5;i++){n++;judge('solo '+id+' '+level,size,level,E.makePuzzle(level,size))}console.log('solo ',id.padEnd(12),'puzzles',n,bad===b0?'ok':'PROBLEMS')}
 for(const kind of [...E.SPRINTS,E.SPRINT_HOLE]){const b0=bad;let n=0;for(const level in E.SPRINT_LEVELS)for(let i=0;i<N;i++){n++;const q=E.sprintRound(level,kind),tag='sprint '+kind[0]+' '+level,left=q.board.filter(x=>!x).length;judge(tag,q.size,'Easy',q);
  if(left!==q.open.length||left<2||left>kind[2]+1)fail(tag,'squares left',left);if(count(q.board,q.size)!==1)fail(tag,'started board has more than one answer');
  if(q.trap&&!E.SPRINT_LEVELS[level][q.trap])fail(tag,'no count for',q.trap);if(q.at.length!==q.count||new Set(q.at).size!==q.count||q.at.some(x=>q.board[x]))fail(tag,'hidden squares wrong',q.at);if(!(q.secs>0))fail(tag,'no time')}
  console.log('sprint',kind[0].padEnd(16),'rounds',n,bad===b0?'ok':'PROBLEMS')}
 for(const mode of['race','vs'])for(const v in E.RECIPES[mode]){const R=E.RECIPES[mode][v];if(R.hide&&!E.HIDDEN[R.hide])fail(mode,v,'hides something unknown:',R.hide)}
 const VAR={race:Object.keys(E.RECIPES.race),vs:Object.keys(E.RECIPES.vs)};S.server.listen(4981);
 const wait=ms=>new Promise(r=>setTimeout(r,ms)),open=()=>new Promise(r=>{const w=new WS('ws://localhost:4981');w.on('message',d=>{const x=JSON.parse(d);if(x.t==='seat')w.code=x.code});w.on('open',()=>r(w))});
 const say=async(w,o)=>{w.send(JSON.stringify(o));await wait(15)};
 for(const mode in VAR)for(const variant of VAR[mode]){let deals=0,holes=0;const b0=bad;for(const level of E.LEVELS){const a=await open(),b=await open();await say(a,{t:'create',mode,variant,name:'A'});await say(b,{t:'join',code:a.code,name:'B'});await say(a,{t:'level',level});await say(a,{t:'start'});
   const r=S.rooms.get(a.code);for(let k=0;k<100&&r.phase!=='play';k++)await wait(100);const tag=mode+' '+variant+' '+level;if(r.phase!=='play'){fail(tag,'never started');continue}
   if(r.level!==level)fail(tag,'got level',r.level);
   r.made.forEach((q,i)=>{deals++;judge(tag,r.sizes[i],level,q)});
   for(const f of[r,...r.players])if(f.traps){const q=r.made[0];for(const t of f.traps)if(q.puzzle[t])fail(tag,'trap on a starting digit')}
   const H=E.HIDDEN[E.RECIPES[mode][variant].hide];if(H)for(const f of mode==='vs'?[r]:r.players){const want=(mode==='vs'&&H.vsCount)||H.count;if(!f.traps||f.traps.size!==want)fail(tag,'hidden',f.traps&&f.traps.size,'not',want)}
   if(variant==='holes'){const p=r.players[0],f=mode==='vs'?r:p;for(const t of[...f.traps].slice(0,2)){await say(a,{t:'place',i:t,d:r.made[0].solution[t],stage:p.stage});if(!p.hole){fail(tag,'no hole at',t);break}await wait(30);holes++;judge(tag+' hole','6x4',level,p.hole);p.hole=null}}
   a.close();b.close();await wait(20)}
  console.log(mode.padEnd(5),variant.padEnd(9),'puzzles',deals,holes?'holes '+holes:'',bad===b0?'ok':'PROBLEMS')}
 console.log(bad?bad+' PROBLEMS':'ALL GOOD');process.exit(bad?1:0)})();

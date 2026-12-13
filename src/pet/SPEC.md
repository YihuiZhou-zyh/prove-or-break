# 智宠擂台 Pet Arena: product + technical spec (single source of truth)

## Product in one breath
You hatch a cute AI pet. It has a tiny neural-network brain. You tap "train" and watch it get visibly smarter
(it starts clumsy, learns to chase, shove, dodge). Then it wrestles other pets sumo-style on a round ring: push the
other one out. Winning earns pbUSD. Anyone (kids, parents, grandparents) understands it without reading.
NO security / hacking / smart-contract-exploit content anywhere. No jargon in the game UI.

## Why it is a blockchain / Bittensor product
- The whole match is a deterministic simulation: (brain A, brain B, seed) -> exactly one result, on any machine.
- So a result can be VERIFIED by replaying it. Validators replay matches; nobody can fake a win.
- Bittensor mapping: pet brain = the miner's model (agent). Training = the miner's work. Tournament among submitted
  brains, replayed by validators = evaluation. Ranking -> weights -> emissions. "Proof of Intelligence" literally:
  the smarter brain wins more matches.
- Every action is a transaction on chain (demo: simulated ledger): hatch, train, enter match, result, reward, top-up, withdraw.
- Money: pbUSD stablecoin, minted 1:1 from stablecoins bridged from BNB Chain / Base / Robinhood Chain, or from fiat
  top-up (bank card / mobile pay) via a licensed partner. Gasless (paymaster). Playing is free. Only fee: 0.3% on withdrawal.
  pbUSD buys extra training energy / cosmetics; rewards come from emissions and sponsor prize pools, never from other players' stakes.
- Skills + prompt: the owner steers the agent with a one-line personality prompt (preset styles) and skill cards.
- Demo honesty: chain ledger, bridge, pbUSD, fiat, paymaster are simulated in the web demo; the simulation, training,
  replay verification and (in subnet/) the miner/validator code are real computation.

## Determinism rule (critical: JS and Python must agree bit for bit)
sim.js may use ONLY: + - * / on doubles, Math.sqrt, Math.abs, Math.min, Math.max, Math.floor, comparisons, integer
bit ops for the RNG/hash. FORBIDDEN: Math.sin/cos/tan/atan2/exp/log/pow/tanh/hypot/random, Date, typed-array
float32, any iteration order that depends on object key order. Activation = softsign x/(1+|x|).

## sim.js  (UMD: `window.PetSim` in the browser, `module.exports` in Node; no DOM)
```
PetSim.VERSION                      string
PetSim.TICK_HZ = 30, PetSim.MAX_TICKS = 900        // 30 s
PetSim.RING_R, PetSim.PET_R                          // world units; ring centred at (0,0)
PetSim.rng(seed:int) -> () => number in [0,1)        // mulberry32
PetSim.hash(str) -> 8-hex string                     // FNV-1a 32-bit
PetSim.SKILLS = [{id:'dash',name:'冲撞',...},{id:'brace',name:'稳住',...},{id:'feint',name:'闪身',...}]
PetSim.STYLES = [{id:'brave',name:'勇往直前',prompt:'...'},{id:'steady',name:'稳扎稳打',prompt:'...'},{id:'tricky',name:'灵活走位',prompt:'...'}]
PetSim.BOTS   = [{id, name, level}]                  // scripted sparring partners, level 1..N (N>=6), strictly harder
PetSim.GENOME_LEN
PetSim.newGenome(seed:int) -> number[]               // a clumsy newborn
PetSim.genomeHash(genome) -> 8-hex

// A fighter:
//   {kind:'net', genome:number[], skills:string[]}   an AI pet
//   {kind:'bot', id:string}                           a scripted sparring partner
//   {kind:'human'}                                    live input supplied to step(); recorded in state.tape
//   {kind:'tape', inputs:Array<[ax,ay,btn]>}          replay of recorded human input
PetSim.newMatch(fighterA, fighterB, seed:int) -> state
PetSim.step(state, humanInput?: {ax:number, ay:number, btn:number}) -> state     // mutates; one tick
   state.t, state.done, state.winner (0|1; no draws: on timeout the pet closer to the centre wins)
   state.pets[i] = {x,y,vx,vy, facing:{x,y}, stamina(0..1), act:'idle'|'dash'|'brace'|'feint'|'stun', actT, out:boolean}
   state.events = [{type:'bump'|'dash'|'brace'|'feint'|'edge'|'out', i, power, x, y}]  // only this tick's events, for fx/sfx
   state.think[i] = {inputs:number[], outputs:number[], want:{x,y}, mood:'chase'|'push'|'dodge'|'recover'|'center'} // what the AI "sees and wants" this tick, for visualising intelligence (null for bot/human)
PetSim.runMatch(fighterA, fighterB, seed) -> {winner, ticks, digest}   // digest = hash over the final state; headless, fast (>= 300 matches/s for net vs net in Node)
PetSim.verify(record:{a,b,seed,winner,ticks,digest}) -> boolean        // replays and compares

// Training (evolution strategy; incremental so the UI can animate it):
PetSim.newTrainer(genome, {style, skills, seed}) -> trainer
PetSim.trainStep(trainer) -> {gen, fitness, improved:boolean, level}   // ONE generation, <= ~40 ms on a laptop; deterministic given the trainer seed
   trainer.genome (current best), trainer.gen
PetSim.level(fighter) -> integer 0..N          // how far up the BOTS ladder it gets (deterministic, cached by genome hash)
PetSim.rivals -> [{id,name,level,fighter}]     // pre-trained AI pets for the arena ladder (genomes embedded as literals), one per level
```
Game feel requirements for the sim: 1 match typically ends in 5-20 s; momentum-based shoving (mass, friction),
stamina-limited skills, pets cannot leave except by being pushed or misjudging; exciting near-edge saves possible.
Learning requirement: from newGenome, training must be RELIABLE and VISIBLE: within ~40 generations beat level 1,
keep climbing with more generations; style changes behaviour visibly (brave charges, steady holds centre, tricky circles).

## Deviations / additions (sim.js, written by the sim agent)
- `state.winner` is `-1` until `state.done`; then 0|1. `state.reason` = `'out'|'time'`.
- `newMatch(a, b, seed, opts?)` / `runMatch(a, b, seed, opts?)`: optional `opts.mirror=true` starts from the exact point-reflected
  layout (used to prove side symmetry: `runMatch(B, A, s, {mirror:true})` flips the winner of `runMatch(A, B, s)`). A record may carry `mirror:true`; `verify` honours it.
- `PetSim.digest(state)` exported. digest = FNV-1a of `"winner|ticks|fx(x0)|fx(y0)|fx(vx0)|fx(vy0)|fx(x1)|fx(y1)|fx(vx1)|fx(vy1)"`, fx(v)=Math.floor(v*1e6) as a decimal integer.
- Human input: `{ax, ay}` = stick direction in WORLD coordinates (ring centred at 0,0, +x right, +y as the front end maps it), clamped to [-1,1] and quantised to 0.001; `btn` bitmask 1=dash, 2=brace, 4=feint. `state.tape` stores the quantised `[ax, ay, btn]` per tick.
- Pets: extra fields `mass`, `cdDash/cdBrace/cdFeint` (ticks), `actLen`, `dirX/dirY` (dash direction). `act` phases: a skill's first `windup` ticks (see `SKILLS[i].windup`) are the readable telegraph; `actT` counts ticks into the action. A dash that hits nothing ends in `'stun'` (overshoot).
- `SKILLS[i]` also has `desc, cost, cooldown, windup, active`. `BOTS` has 8 levels (`desc` field too); higher bots are slightly bigger/stronger bodies.
- `state.stats[i]` = per-pet counters (dash, brace, feint, whiffCaused, hits, sumR, sumD, sumTan, n) used by the trainer.
- `rivals[i]` also has `style`. `trainer` also has `level, sigma, fitness, style, skills, fame`.
- `PetSim.NET = {inputs:14, hidden:10, outputs:5}`; outputs = [thrust forward, thrust sideways (in the pet→opponent frame), dash, brace, feint]. `think[i].inputs` order: bias, dist/R, own pos (fwd, side)/R, own vel (fwd, side)/8, opp vel (fwd, side)/8, own edge margin, opp edge margin, own stamina, opp stamina, opp dash(+1)/stun(-1), opp brace(+1)/feint(-1).
- **petsim-1.1.0 (free-text prompt, additive):** `PetSim.parsePrompt(text) -> {goals, understood:[{words, effect, key, delta, all}], unknown}`.
  `goals` keys (each in [-1,1], in this order: `PetSim.GOAL_KEYS`): `aggression, center, caution, evasion, dash, brace, feint`; Chinese labels in `PetSim.GOAL_NAMES`.
  One `understood` entry per matched phrase (in sentence order); `key/delta` = its strongest effect, `all` = every key it changed.
  Simplified/Traditional Chinese, Cantonese-style (唔好/多啲/小心啲), simple English; negation (不要/别/唔好/don't/no/never... strong; 少/别太/less mild) and intensifiers (多/多用/更/more...).
  `PetSim.PROMPT_EXAMPLES` (8 sentences). `STYLES[i].goals` = `parsePrompt(STYLES[i].prompt).goals` (preset prompt texts were reworded so they parse to the preset).
  `newTrainer(genome, {goals, skills, seed})`: `goals` takes precedence over `style` (then `trainer.style === 'custom'`); `trainer.goals` holds the normalised vector that drives all shaping terms. Negative skill weights penalise any use; positive weights reward effective use (dash that connects, brace that absorbs a hit, feint against a dash / making the opponent whiff), capped so spamming is not rewarded.
- **petsim-1.1.0 behaviour changes:** match physics are unchanged (every 1.0.0 match record still verifies). `newGenome(seed)` changed: the newborn's skill-trigger output biases start at -0.6 (were -1.2) so skills can be discovered; the trainer's shaping changed. Regenerated `test/sim.fixtures.json` (`version` field) is the reference.

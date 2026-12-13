# Arena module contract (do not change signatures without telling the lead)

Served over http from `/arena/`. ES modules. `engine.js` (copied in at build) is a classic script that sets `window.PoB`.
Import map in index.html: `three` -> `./vendor/three.module.min.js`, `three/addons/` -> `./vendor/addons/`.
Nothing may load from another host (audience is in mainland China). No model/texture/audio downloads: everything procedural.

## Owner: gameplay agent -> index.html, game.js (and any extra game modules it creates, prefixed `g_`)
## Owner: presentation agent -> audio.js, hud.js, hud.css
## Shared, read-only: tasks.js, engine.js, vendor/

## audio.js
export function createAudio(): {
  unlock(): void                       // call inside the first user gesture
  sfx(name: string, opts?: {volume?: number, pitch?: number}): void
    // names: swing, swingHeavy, hit, hitHeavy, dodge, hurt, enemyDie, step, rune, runeFail,
    //        shieldCrack, breakBoom, bossRoar, bossSlam, uiMove, uiSelect, pickup, victory, defeat
  music(state: 'none'|'menu'|'combat'|'boss'|'vulnerable'|'victory'|'defeat'): void   // crossfades
  setMuted(m: boolean): void
  readonly muted: boolean
}
Unknown names must be ignored silently. Must never throw (no AudioContext -> all no-ops).

## hud.js
export function createHUD(root: HTMLElement, handlers: {
  onStart(): void, onRestart(): void, onResume(): void, onToggleMute(): void,
  onRune(actionId: string): void        // rune button clicked/tapped
}): {
  showTitle(info: {best: number}): void           // title screen with start button + controls list + links
  showPause(): void
  hideOverlays(): void
  setPlayer(p: {hp, hpMax, stamina, staminaMax}): void
  setBoss(b: null | {name, subtitle, hp, hpMax, shielded: boolean, shieldLabel: string}): void
  setRunes(r: null | {title: string, rule: string,
                      actions: Array<{id, key, label, icon}>,   // key = keyboard digit shown on the button
                      sequence: Array<{id, label, ok: boolean}>, // steps cast so far
                      hint: string | null}): void                // action id to highlight
  setObjective(text: string): void
  setScore(n: number): void
  setCombo(n: number): void
  toast(text: string, kind?: 'info'|'good'|'bad'): void
  damageNumber(x: number, y: number, amount: number, kind?: 'hit'|'crit'|'hurt'): void   // screen px
  letterbox(on: boolean): void                     // cinematic black bars, HUD fades while on
  bossIntro(info: {name, subtitle}): Promise<void> // name card, resolves after ~2.6s
  flash(color?: string, ms?: number): void         // full-screen flash (shield break)
  showResult(r: {win: boolean, score, timeSec, breaks, best, rank: string}): void  // restart button + links
}
Links on title/result: `../docs/` (机制说明) and `../` (首页). UI text is Simplified Chinese.

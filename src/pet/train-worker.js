// 智宠擂台 — training worker: runs PetSim.trainStep off the main thread so the page never freezes.
// Protocol: {cmd:'start', genome, style, skills, seed} -> {type:'ready', level}
//           {cmd:'step'} -> {type:'step', gen, fitness, improved, level, genome}
/* global importScripts, PetSim */
importScripts('sim.js');
var tr = null;
self.onmessage = function (e) {
  var m = e.data || {};
  try {
    if (m.cmd === 'start') {
      var o = { style: m.style, skills: m.skills || [], seed: m.seed | 0 };
      if (m.goals) o.goals = m.goals;
      tr = PetSim.newTrainer(m.genome, o);
      self.postMessage({ type: 'ready', level: tr.level });
    } else if (m.cmd === 'step' && tr) {
      var r = PetSim.trainStep(tr);
      self.postMessage({ type: 'step', gen: r.gen, fitness: r.fitness, improved: r.improved, level: r.level, genome: tr.genome });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};

"use strict";

// Salon privé Classique : « Prêt » et « Lancer » restent visibles en bas des petits écrans.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const css = read("private-lobby-v4.css");
const js = read("private-lobby-v4.js");

// Règles CSS (sélecteur -> déclarations), sans les commentaires.
function rules(source) {
  const out = [];
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push([m[1].trim(), m[2]]);
  return out;
}
const all = rules(css);
const find = selector => all.filter(([sel]) => sel.split(",").map(s => s.trim()).includes(selector)).map(([, body]) => body).join(";");

test("la barre d'action Classique colle en bas et respecte la zone de sécurité iPhone", () => {
  const bar = find("main.plv4.is-classic .plv4-actions");
  assert.match(bar, /position:\s*sticky/);
  assert.match(bar, /bottom:\s*max\([^;]*env\(safe-area-inset-bottom\)/);
  assert.match(bar, /z-index:\s*5/);
  // Le fond descend sous la barre jusqu'au bord de l'écran (zone de la barre d'accueil).
  const backdrop = find("main.plv4.is-classic .plv4-actions::after");
  assert.match(backdrop, /bottom:\s*calc\(-1 \* max\([^;]*safe-area-inset-bottom/);
  assert.match(backdrop, /opacity:\s*0/);
  assert.match(backdrop, /pointer-events:\s*none/);
  assert.match(find("main.plv4.is-classic .plv4-actions.is-floating::after"), /opacity:\s*1/);
});

test("le salon Classique n'est pas un conteneur de défilement (sinon sticky sans effet)", () => {
  // style.css pose `.screen{overflow:hidden}` : il faut `clip` sur le salon Classique.
  assert.match(find("main.plv4.is-classic"), /overflow:\s*clip/);
});

test("le salon Bombe n'est pas touché", () => {
  for (const [sel, body] of all) {
    if (!/position:\s*sticky|is-floating|overflow:\s*clip/.test(body + sel)) continue;
    assert.doesNotMatch(sel, /is-bomb|#ptbBomb/, sel);
    if (/plv4-actions|main\.plv4\b/.test(sel)) assert.match(sel, /is-classic/, sel);
  }
  assert.match(js, /if \(cfg\.variant === "classic"\) watchFloatingActions\(\);/);
});

test("la barre n'affiche son fond que lorsque le bas du salon est sous l'écran", () => {
  const start = js.indexOf("let floatingWatched");
  const end = js.indexOf("async function copyCode(");
  assert.ok(start > 0 && end > start);
  const listeners = [];
  const bar = { classes: new Set(), classList: { toggle(name, on) { on ? bar.classes.add(name) : bar.classes.delete(name); } } };
  let mainBottom = 900;
  const main = { querySelector: s => (s === ".plv4-actions" ? bar : null), getBoundingClientRect: () => ({ bottom: mainBottom }) };
  const ctx = {
    window: { innerHeight: 667, addEventListener: (...a) => listeners.push(a) },
    document: {
      querySelector: s => (s === "main.plv4.is-classic" ? main : null),
      addEventListener: (...a) => listeners.push(a)
    },
    requestAnimationFrame: fn => fn()
  };
  vm.runInNewContext(js.slice(start, end) + ";this.watch = watchFloatingActions; this.update = updateFloatingActions;", ctx);

  ctx.watch();
  assert.ok(bar.classes.has("is-floating"), "contenu plus long que l'écran : la barre flotte");
  mainBottom = 667;
  ctx.update();
  assert.ok(!bar.classes.has("is-floating"), "bas du salon atteint : barre à sa place, sans fond");

  // Rendus successifs : un seul jeu d'écouteurs (pas d'accumulation).
  ctx.watch(); ctx.watch();
  assert.equal(listeners.filter(([type]) => type === "scroll").length, 1);
  assert.equal(listeners.filter(([type]) => type === "resize").length, 1);
});

test("« Prêt » et « Lancer » restent dans la barre d'action", () => {
  const footer = js.slice(js.indexOf('<footer class="plv4-actions">'), js.indexOf("</footer>"));
  assert.match(footer, /id="plReady"/);
  assert.match(footer, /id="startBtn"/);
  assert.match(footer, /plv4-start-hint/);
});

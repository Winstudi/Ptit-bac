"use strict";

// Roue du tirage (mode Classique) : taille et position fixes, lettre
// annoncée seulement à l'arrêt, sons calés sur le mouvement.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const partie = read("partie.js");
const css = read("letter-wheel-v2.css");
const app = read("app.js");
const wheel = partie.slice(partie.indexOf("letter-wheel-v1.js"), partie.indexOf("\n/* ==== answer-screen-v1.js"));

function extract(source, name) {
  const start = source.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`));
  assert.ok(start >= 0, `${name} introuvable`);
  let depth = 0;
  for (let i = source.indexOf(") {", start) + 2; i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(name);
}

test("roue : une seule largeur, quel que soit l'état du tirage", () => {
  assert.doesNotMatch(css, /is-drawn/);
  const widths = css.match(/\.pbw1-wheel-zone\s*\{[^}]*width:min\([^;]+;/g) || [];
  assert.equal(widths.length, 1, "une seule règle de largeur pour la roue");
  assert.match(css, /\.lw2-bottom\s*\{[^}]*height:calc\(/, "zone du bas à hauteur fixe");
  assert.match(css, /\.lw2-chooser-copy\s*\{[^}]*min-height:calc\(/, "texte du haut à hauteur réservée");
});

test("roue : la classe de l'écran ne change pas pendant le tirage (pas d'animation d'entrée rejouée)", () => {
  assert.match(wheel, /<main class="pbw1-screen letter-prototype lw2">/);
  assert.match(wheel, /<div class="lw2-bottom">/);
});

test("roue : la lettre n'est annoncée qu'à l'immobilisation", () => {
  const ctx = { escapeHtml: s => String(s) };
  vm.runInNewContext(extract(wheel, "wheelCopy") + ";this.wheelCopy = wheelCopy;", ctx);
  assert.doesNotMatch(ctx.wheelCopy("M", false, true, "Ju"), /M/);
  assert.doesNotMatch(ctx.wheelCopy("M", false, false, "Ju"), /Lettre tirée/);
  assert.match(ctx.wheelCopy("M", true, true, "Ju"), /Lettre tirée : M !/);
  assert.match(ctx.wheelCopy("M", true, false, "Ju"), /Ju valide la lettre/);
  assert.match(wheel, /const revealed =\s*!!selectedLetter &&\s*runtime\.lastVersion === version;/);
  const landing = wheel.slice(wheel.indexOf("runtime.lastVersion = version;"));
  assert.match(landing.slice(0, 80), /revealLetter\(letter\)/, "annonce sur la frame d'arrêt");
});

test("roue : un tic par séparation de lettre, le clac à l'instant exact de l'arrêt", () => {
  const starts = [];
  const ctx = {
    SEGMENT: 360 / 26,
    Math, Number,
    gameAudioContext: { state:"running", currentTime:10, outputLatency:0.02 },
    wheelAudioClips: () => ({ tick:"tick", stop:"stop" }),
    stopScheduledGameAudio: () => starts.push("reset"),
    scheduleGameAudio: (clip, when) => starts.push([clip, when]),
    WHEEL_SPIN_VOLUME: 0.68,
    WHEEL_MIN_TICK_GAP: 0.018,
  };
  vm.runInNewContext(extract(wheel, "scheduleWheelSound") + ";this.f = scheduleWheelSound;", ctx);
  const delay = ctx.f(0, 1440 + 100, 3500);
  assert.equal(starts[0], "reset", "les sons précédents sont coupés (relance)");
  const sounds = starts.slice(1);
  const stop = sounds.filter(s => s[0] === "stop");
  assert.equal(stop.length, 1);
  assert.ok(Math.abs(stop[0][1] - (10.05 + 3.5)) < 1e-9, "clac à la fin exacte de l'animation");
  const ticks = sounds.filter(s => s[0] === "tick").map(s => s[1]);
  assert.ok(ticks.length > 40 && ticks.length <= 117);
  for (let i = 1; i < ticks.length; i++) assert.ok(ticks[i] - ticks[i - 1] >= 0.018 - 1e-9);
  assert.ok(ticks.at(-1) < 10.05 + 3.5);
  assert.ok(Math.abs(delay - 70) < 1e-6, "départ visuel = avance + latence de sortie");
  starts.length = 0;
  assert.equal(ctx.f(0, 0, 1), null, "mouvement réduit : pas de son");
});

test("son partagé : Web Audio déverrouillé au geste, sources arrêtables", () => {
  for (const name of ["unlockGameSounds", "scheduleGameAudio", "stopScheduledGameAudio", "registerGameAudioBuffer"]) {
    assert.match(app, new RegExp(`function ${name}\\(`));
  }
  assert.match(extract(wheel, "stopSpinSound"), /stopScheduledGameAudio\(\)/);
});

"use strict";

// Stabilisation du mode Classique : sons, horloge serveur, réponses des
// étapes de préparation, état « Valider » persistant, nettoyage.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const app = read("app.js");
const partie = read("partie.js");
const salons = read("salons.js");
const server = read("server.js");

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

test("horloge serveur : un message lent ne fait plus reculer les comptes à rebours", () => {
  let now = 1_000_000;
  const ctx = { session: {}, Date: { now: () => now }, Math, Number };
  vm.runInNewContext(
    `const serverClockSamples = []; const SERVER_CLOCK_WINDOW_MS = 60000;
     ${extract(app, "syncServerClock")} this.sync = syncServerClock;`, ctx);
  // Décalage réel : +2000 ms. Messages reçus après 80 ms puis 900 ms de trajet.
  ctx.sync({ serverNow: now + 2000 - 80 });
  now += 1000;
  ctx.sync({ serverNow: now + 2000 - 900 });
  assert.equal(ctx.session.serverTimeOffsetMs, 1920, "on garde l'échantillon le plus rapide");
  // Horloge du téléphone changée (> 5 s) : on repart du nouvel échantillon.
  now += 1000;
  ctx.sync({ serverNow: now + 60_000 });
  assert.equal(ctx.session.serverTimeOffsetMs, 60_000);
});

test("sons : déverrouillage silencieux (muted), plus de « volume 0.001 » audible sur iPhone", () => {
  const unlock = extract(app, "unlockGameSounds");
  assert.match(unlock, /audio\.muted = true;/);
  assert.match(unlock, /if \(entry\.playing !== token\) return;/, "ne coupe pas un vrai son lancé entre-temps");
  assert.match(app, /\["touchend", "click", "keydown"\]\.forEach/);
  assert.doesNotMatch(partie, /volume = 0\.001|unlockFinalAudio|audioUnlockAttempted/);
  assert.match(partie, /playGameSound\(FINAL_VICTORY_SOUND/);
});

test("roue : le son démarre avec l'animation, pas au clic (plus de décalage réseau)", () => {
  assert.doesNotMatch(partie, /startSpinSoundFromGesture|primeSpinAudio|spinAudioStartedAt/);
  const animate = extract(partie, "animateToLetter");
  assert.match(animate, /playSpinSound\(\s*duration \/ 1000\s*\)/);
  assert.match(partie, /unlockGameSounds\(\);\s*zone\.classList\.add\(\s*"is-requesting"/);
});

test("compte à rebours 3-2-1 : son préchargé et calé sur le temps déjà écoulé", () => {
  assert.doesNotMatch(salons, /new Audio\("\/ptitbac-countdown-neon\.mp3"\)/);
  assert.match(salons, /playGameSound\(COUNTDOWN_SOUND, \{ volume:COUNTDOWN_VOLUME, offsetMs:elapsed \}\)/);
  assert.match(salons, /playGameSound\("\/ptitbac-countdown-neon\.mp3", \{ volume:0\.78, offsetMs:elapsed \}\)/);
});

test("préparation : chaque étape reçoit une réponse, reconnexion puis renvoi si besoin", () => {
  for (const event of ["game:confirmCategories", "game:spinLetter", "game:confirmLetter"]) {
    assert.match(server, new RegExp(`socket\\.on\\("${event}", \\(payload, cb\\) => \\{\\s*const reply = stepReply\\(cb\\);`), event);
  }
  assert.match(server, /const NOT_MEMBER = \{ ok:false, code:"not_member"/);
  const helper = extract(app, "emitGameStep");
  assert.match(helper, /res\?\.code === "not_member" && !retried/);
  assert.match(helper, /emit\("room:reconnect"/);
  assert.match(salons, /emitGameStep\("game:confirmCategories"/);
  assert.match(partie, /emitGameStep\("game:spinLetter"/);
  assert.match(partie, /emitGameStep\("game:confirmLetter"/);
});

test("« Garder ces catégories » : l'état en cours survit aux nouveaux rendus", () => {
  assert.match(salons, /let pendingCategoryConfirm = null;/);
  assert.match(salons, /\$\{pendingCategoryConfirm === drawKey \? "is-confirming" : ""\}/);
  assert.match(salons, /if \(pendingCategoryConfirm === drawKey\) return;/);
});

test("nettoyage : plus de patch Quick après rendu, plus de lancement sans compte à rebours", () => {
  assert.doesNotMatch(salons, /ensureQuickLetterReroll|ensureQuickCategoryReroll|bindQuickCategoryControls|ptb-quick-reroll-restored/);
  assert.doesNotMatch(salons, /function playerRow\(|function emptyPlayerRow\(/);
  assert.doesNotMatch(server, /socket\.on\("game:start"/);
  assert.match(server, /socket\.on\("lobby:startCountdown"/);
  for (const file of ["partie.css", "salons.css", "style.css", "design-v2.css", "bandeaux.css"]) {
    assert.doesNotMatch(read(file), /\.cat-v2[\s.{:,]|\.validation-v122|\.finished-v122|\.category-pick-screen|\.letter-pick-screen|\.recap-top/, file);
  }
});

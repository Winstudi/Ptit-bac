"use strict";

// Écran « Résultats finaux » (mode Classique) : podium, classement final,
// gains sans trophées, boutons « Rejouer » (revanche serveur) et « Accueil ».
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const partie = read("partie.js");
const screen = partie.slice(
  partie.indexOf("/* ==== final-screen-v1.js ==== */"),
  partie.indexOf("/* ==== en-têtes des écrans de partie ==== */")
);
const css = read("final-screen-v2.css");
const progression = read("progression-client.js");

function extract(source, name) {
  const start = source.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`));
  assert.ok(start >= 0, `${name} introuvable`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} non terminée`);
}

const session = { playerId: "p1" };
const helpers = vm.runInNewContext(
  `const points = player => Number(player?.score) || 0;
   const finalView = { rematchError: "" };
   ${extract(screen, "rankPlayers")}
   ${extract(screen, "joinNames")}
   ${extract(screen, "rematchView")}
   ({ rankPlayers, joinNames, rematchView, finalView })`,
  { session }
);

test("maquette : en-tête, annonce, podium, classement, gains, deux boutons", () => {
  for (const marker of [
    "PARTIE TERMINÉE", "remporte la partie !", "Classement final", "Tes gains",
    "Expérience gagnée", "Retour à l’accueil", '<span class="lw2-mode">CLASSIQUE</span>',
    'id="finBack"', 'id="finReplay"', 'id="finHome"', "fs2-crown"
  ]) assert.ok(screen.includes(marker), marker);
});

test("classement : règle existante, égalités au même rang, aucun joueur inventé", () => {
  const ranked = helpers.rankPlayers([
    { id: "a", name: "Zoé", score: 2 }, { id: "b", name: "Ju", score: 5 },
    { id: "c", name: "Clara", score: 5 }, { id: "d", name: "Tom", score: 1 }
  ]);
  assert.deepEqual(Array.from(ranked, e => [e.player.name, e.rank]), [["Clara", 1], ["Ju", 1], ["Zoé", 3], ["Tom", 4]]);
  assert.equal(helpers.rankPlayers([{ id: "a", score: 3 }]).length, 1);
  assert.equal(helpers.joinNames(["Ju", "Clara"]), "Ju et Clara");
  assert.equal(helpers.joinNames(["Ju", "Clara", "Tom"]), "Ju, Clara et Tom");
  assert.match(screen, /"Égalité ! " \+ joinNames\(winnerNames\) \+ " remportent la partie !"/);
  // Podium : 2e à gauche, 1er au centre, 3e à droite, seulement les joueurs présents.
  assert.match(screen, /\[\[top\[1\], "left"\], \[top\[0\], "center"\], \[top\[2\], "right"\]\]/);
  assert.match(screen, /top\.length === 2 \? \[\[top\[1\], "left"\], \[top\[0\], "center"\]\]/);
  // Classement complémentaire à partir de la 4e place.
  assert.match(screen, /ranked\.length > 3 \? ranked\.slice\(3\) : ranked/);
});

test("plus aucun trophée dans l'écran ni dans les gains", () => {
  assert.doesNotMatch(screen, /troph/i);
  assert.doesNotMatch(progression, /gainedTrophies|is-trophy|Trophées gagnés/);
  assert.doesNotMatch(css, /troph/i);
});

test("gains : données de PtitBacProgression, plus de retouche du DOM après rendu", () => {
  assert.match(screen, /window\.PtitBacProgression\?\.finalRewards\?\.\(state\)/);
  assert.match(progression, /function finalRewards\(roomState\)/);
  assert.match(progression, /startsWith\(`game-xp:\$\{roomState\.code\}:`\)/, "seulement les gains de cette partie");
  assert.doesNotMatch(progression, /patchFinal|decorateResultPlayers|\.final-mobile/);
});

test("bouton Rejouer : états affichés à partir de l'état serveur", () => {
  const base = { accepted: [], acceptedCount: 0, total: 4 };
  assert.equal(helpers.rematchView({ rematch: { status: "idle", ...base } }).title, "Rejouer");
  const joined = helpers.rematchView({ rematch: { status: "open", id: "v", accepted: ["p1", "p2", "p3"], acceptedCount: 3, total: 4 } });
  assert.equal(joined.title, "Tu participes à la revanche !");
  assert.equal(joined.sub, "3/4 joueurs prêts à rejouer");
  assert.equal(joined.disabled, true);
  assert.equal(joined.timer, true);
  const other = helpers.rematchView({ rematch: { status: "open", id: "v", accepted: ["p2"], acceptedCount: 1, total: 4 } });
  assert.match(other.sub, /^1\/4 joueur prêt à rejouer/);
  assert.equal(other.disabled, undefined);
  assert.equal(helpers.rematchView({ rematch: { status: "launching", accepted: ["p1"] } }).title, "Préparation de la nouvelle partie…");
  helpers.finalView.rematchError = "Tu n’as plus de vie pour une partie rapide.";
  assert.equal(helpers.rematchView({ rematch: { status: "done", ...base } }).sub, "Tu n’as plus de vie pour une partie rapide.");
  helpers.finalView.rematchError = "";
});

test("Rejouer envoie rematch:join une seule fois ; compte à rebours à l'heure du serveur", () => {
  assert.match(screen, /socket\.timeout\(8000\)\.emit\("rematch:join", \{ code:state\.code, playerId:session\.playerId \}/);
  assert.match(screen, /replay\.getAttribute\("aria-disabled"\) === "true" \|\| finalView\.joining/);
  assert.match(screen, /const offset = \(Number\(state\.serverNow\) \|\| Date\.now\(\)\) - Date\.now\(\);/);
  assert.match(screen, /socket\.on\("rematch:error"/);
  assert.doesNotMatch(screen, /game:rematchReady|game:restart|finQuick|startQuickPlay/);
});

test("Accueil et retour : sortie confirmée du salon terminé (retire aussi de la revanche)", () => {
  assert.match(screen, /emit\("room:leave", \{ code:state\.code, playerId:session\.playerId \}/);
  assert.match(screen, /document\.getElementById\("finHome"\)\.onclick = leave;/);
  assert.match(screen, /document\.getElementById\("finBack"\)\.onclick = leave;/);
});

test("pas de défilement de page, pas de styles forcés, ancien écran retiré", () => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /!important/);
  assert.match(code, /container:\s*fs2screen\s*\/\s*size/);
  for (const file of ["partie.css", "avatar-system-v2.css", "wallet.css"]) {
    assert.doesNotMatch(read(file), /final-mobile|\.fin-podium|\.fin-row|ptb-final|fsv1Restart/, file);
  }
  assert.match(read("index.html"), /final-screen-v2\.css/);
  assert.match(read("frontend-assets.cjs"), /final-screen-v2\.css/);
  assert.ok(JSON.parse(read("public-files.json")).includes("/final-screen-v2.css"));
});

test("salon privé : texte dédié et arrivée dans le nouveau salon privé", () => {
  const view = helpers.rematchView({ mode: "private", rematch: { status: "idle", accepted: [] } });
  assert.equal(view.sub, "Nouveau salon privé avec ces joueurs");
  assert.equal(helpers.rematchView({ mode: "private", rematch: { status: "launching", accepted: ["p1"] } }).sub, "Création du nouveau salon privé");
  assert.equal(helpers.rematchView({ mode: "quick", rematch: { status: "idle", accepted: [] } }).sub, "Nouvelle partie publique avec ces joueurs");
  assert.match(screen, /socket\.on\("rematch:moved"/);
  assert.match(screen, /saveSession\(res\.code, res\.playerId\);\s*session\.state = res\.state;\s*render\(\);/);
  assert.match(screen, /if \(payload\?\.left\) \{/);
});

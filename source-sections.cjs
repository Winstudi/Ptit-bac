"use strict";

/**
 * Aide pour les tests et ci-check : les modules frontend historiques sont
 * regroupés dans quelques fichiers (salons.js, partie.js, amis.js, salons.css,
 * partie.css, amis.css, profil.css). Chaque ancien module y garde un en-tête
 * « ==== nom ==== » : section() renvoie uniquement son contenu.
 */

const fs = require("node:fs");
const path = require("node:path");

const OWNERS = Object.freeze({
  "lobby-screen-v4.js": "salons.js",
  "quick-lobby-v1.js": "salons.js",
  "category-selection-v2.js": "salons.js",
  "letter-wheel-v1.js": "partie.js",
  "answer-screen-v1.js": "partie.js",
  "round-intro-v1.js": "partie.js",
  "waiting-screen-v1.js": "partie.js",
  "validation-screen-v1.js": "partie.js",
  "scoreboard-screen-v1.js": "partie.js",
  "final-screen-v1.js": "partie.js",
  "friends-client.js": "amis.js",
  "chat-client.js": "amis.js",
  "lobby-screen-v4.css": "salons.css",
  "quick-lobby-v1.css": "salons.css",
  "category-selection-v2.css": "salons.css",
  "category-chooser-card-v1.css": "salons.css",
  "letter-wheel-fx-v1.css": "partie.css",
  "letter-wheel-v1.css": "partie.css",
  "round-intro-v1.css": "partie.css",
  "answer-screen-v1.css": "partie.css",
  "waiting-screen-v1.css": "partie.css",
  "validation-screen-v1.css": "partie.css",
  "scoreboard-screen-v1.css": "partie.css",
  "final-screen-v1.css": "partie.css",
  "gameplay-flow.css": "partie.css",
  "category-prototype.css": "partie.css",
  "friends.css": "amis.css",
  "chat.css": "amis.css",
  "profile-screen-v2.css": "profil.css",
  "profile-redesign-v1.css": "profil.css"
});

const MARKER = /^\/\* ==== (.+?) ==== \*\/$/gm;

function readRoot(name) {
  return fs.readFileSync(path.join(__dirname, name), "utf8");
}

/** Liste ordonnée des sections d'un fichier regroupé. */
function sections(file) {
  const source = readRoot(file);
  const marks = [...source.matchAll(MARKER)];
  return marks.map((match, index) => ({
    name: match[1],
    start: match.index,
    content: source.slice(
      match.index + match[0].length,
      index + 1 < marks.length ? marks[index + 1].index : source.length
    )
  }));
}

/** Contenu d'un ancien module, où qu'il soit désormais rangé. */
function section(name) {
  const owner = OWNERS[name];
  if (!owner) return readRoot(name);
  const found = sections(owner).find(item => item.name === name);
  if (!found) throw new Error(`${name} introuvable dans ${owner}`);
  return found.content;
}

module.exports = { OWNERS, sections, section };

"use strict";

// Nettoyage avant bêta : pas d'ancien point d'entrée Socket.IO oublié,
// pas de retour des fonctions et événements supprimés.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const index = read("index.html");
const clientFiles = [...index.matchAll(/src="\/([^"?]+\.js)/g)].map(m => m[1]).filter(f => fs.existsSync(path.join(__dirname, f)));
const clientCode = clientFiles.map(read).join("\n");
const serverFiles = fs.readdirSync(__dirname).filter(f => /\.js$/.test(f) && !clientFiles.includes(f));

// Événements que le serveur écoute sans client de l'application, volontairement.
const SERVER_ONLY = new Set([
  "connection", "disconnect", "disconnecting", "error",
  "economy:rewardedAdDev" // réservé au développement (bloqué en production par socket-security.js)
]);

test("chaque événement écouté par le serveur est envoyé par un client actuel", () => {
  const orphans = [];
  for (const file of serverFiles) {
    const source = read(file);
    for (const [, event] of source.matchAll(/socket\.on\(\s*["']([\w:\-]+)["']/g)) {
      if (SERVER_ONLY.has(event)) continue;
      if (!clientCode.includes(`"${event}"`) && !clientCode.includes(`'${event}'`)) orphans.push(`${file}: ${event}`);
    }
  }
  assert.deepEqual(orphans, [], "ancien point d'entrée Socket.IO sans client");
});

test("les anciens événements supprimés ne reviennent pas", () => {
  const server = serverFiles.map(read).join("\n");
  for (const event of ["quick:ready", "admin:addCoins", "cosmetics:sync"]) {
    assert.doesNotMatch(server, new RegExp(`socket\\.on\\(\\s*["']${event}["']`), event);
  }
});

test("les fonctions mortes supprimées ne reviennent pas", () => {
  const server = read("server.js");
  for (const name of ["saveWallets", "setWalletBalance", "rewardSharesForCount", "shuffled"]) {
    assert.doesNotMatch(server, new RegExp(`function ${name}\\(`), name);
  }
  assert.doesNotMatch(read("progression-client.js"), /function lockIconMarkup\(/);
});

test("chaque script et style chargé par index.html existe", () => {
  for (const [, file] of index.matchAll(/(?:src|href)="\/([^"?]+\.(?:js|css))/g)) {
    if (file.startsWith("socket.io/")) continue;
    assert.ok(fs.existsSync(path.join(__dirname, file)), file);
  }
});

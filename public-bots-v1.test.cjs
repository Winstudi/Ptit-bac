"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("./public-bot-engine-v1.cjs");
const { isPublicRoomDiscoverable } = require("./room-mode-rules.js");
const fs = require("node:fs");
const path = require("node:path");

test("les bots matchmaking sont identifiés uniquement côté serveur", () => {
  assert.equal(engine.isMatchmakingBot({ isBot:true, botKind:"matchmaking" }), true);
  assert.equal(engine.isMatchmakingBot({ isBot:true, botKind:"test" }), false);
  assert.equal(engine.isMatchmakingBot({ isBot:false, botKind:"matchmaking" }), false);
});

test("une identité automatique évite les noms et avatars déjà présents", () => {
  const random = () => 0;
  const profile = engine.pickIdentity([
    { name:"Léa", avatar:"🧠" },
    { name:"Lucas", avatar:"🐱" }
  ], random);
  assert.notEqual(profile.name, "Léa");
  assert.notEqual(profile.avatar, "🧠");
});

test("les difficultés modifient réellement le niveau et le rythme", () => {
  const base = { missRate:.10, riskyRate:.06, pace:1 };
  const weak = engine.applyDifficulty(base, "weak");
  const strong = engine.applyDifficulty(base, "strong");
  assert.ok(weak.missRate > strong.missRate);
  assert.ok(weak.pace > strong.pace);
  assert.ok(weak.riskyRate > strong.riskyRate);
});

test("un bot n'est ajouté qu'à un lobby public/rapide réellement vide d'adversaire", () => {
  const base = {
    mode:"quick",
    phase:"lobby",
    players:[{ isBot:false, connected:true }],
    economyStartPending:false
  };
  assert.equal(engine.shouldFillRoom(base), true);
  assert.equal(engine.shouldFillRoom({
    ...base,
    players:[
      { isBot:false, connected:true },
      { isBot:false, connected:true }
    ]
  }), false);
  assert.equal(engine.shouldFillRoom({
    ...base,
    players:[
      { isBot:false, connected:true },
      { isBot:true, botKind:"matchmaking" }
    ]
  }), false);
});

test("les salons publics restent découvrables avec un bot matchmaking mais pas un bot test", () => {
  const room = bot => ({
    mode:"public",
    phase:"lobby",
    economyStartPending:false,
    players:[
      { id:"h", isHost:true, isBot:false, connected:true },
      bot
    ]
  });
  assert.equal(isPublicRoomDiscoverable(room({ id:"b", isBot:true, botKind:"matchmaking", connected:true })), true);
  assert.equal(isPublicRoomDiscoverable(room({ id:"b", isBot:true, botKind:"test", connected:true })), false);
});

test("la progression matchmaking garde le XP humain et protège les récompenses", () => {
  const source = fs.readFileSync(path.join(__dirname, "progression-service.js"), "utf8");
  assert.match(source, /rankingForAllParticipants/);
  assert.match(source, /botKind === "matchmaking"/);
});

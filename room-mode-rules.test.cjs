"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { VALID_ROOM_MODES, isEconomyMode, normalizeRoomMode } = require("./room-mode-rules.js");

test("deux modes de salon Classique : privé et rapide (public)", () => {
  assert.deepEqual([...VALID_ROOM_MODES].sort(), ["private", "quick"]);
});

test("seul le mode rapide (matchmaking public) active l'économie", () => {
  assert.equal(isEconomyMode("private"), false);
  assert.equal(isEconomyMode("quick"), true);
  assert.equal(isEconomyMode("public"), false, "ancien mode supprimé");
});

test("l'ancien mode « public » (salon privé rendu public) revient en privé", () => {
  assert.equal(normalizeRoomMode("public"), "private");
  assert.equal(normalizeRoomMode("quick"), "quick");
  assert.equal(normalizeRoomMode(""), "private");
});

"use strict";

// Modes de salon Classique : privé (code / invitation) ou rapide (matchmaking
// public). L'ancien mode « public » (salon privé rendu public) a été supprimé ;
// une valeur inconnue revient à « private ».
const VALID_ROOM_MODES = new Set(["private", "quick"]);
const ECONOMY_ROOM_MODES = new Set(["quick"]);

function normalizeRoomMode(value, fallback = "private") {
  const mode = String(value || "").trim().toLowerCase();
  return VALID_ROOM_MODES.has(mode) ? mode : fallback;
}

function isEconomyMode(mode) {
  return ECONOMY_ROOM_MODES.has(normalizeRoomMode(mode));
}

module.exports = {
  VALID_ROOM_MODES,
  ECONOMY_ROOM_MODES,
  normalizeRoomMode,
  isEconomyMode
};

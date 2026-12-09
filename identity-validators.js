"use strict";

/*
 * Validations d'identité communes à tout le serveur (comptes, sessions,
 * portefeuilles, pseudos). Une seule définition : les autres modules les
 * importent au lieu de recopier leurs propres expressions régulières.
 */

const WALLET_TOKEN_PATTERN = /^[a-f0-9]{48}$/i;
const SESSION_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const EMAIL_MAX_LENGTH = 254;
const PROFILE_NAME_MIN_LENGTH = 2;
const PROFILE_NAME_MAX_LENGTH = 16;
const PROFILE_AVATARS = Object.freeze(["/a1.webp", "/a2.webp", "/a3.webp", "/a4.webp", "/a5.webp"]);

/** Jeton de portefeuille valide, en minuscules ; "" sinon. */
function validWalletToken(value) {
  const token = String(value || "").trim().toLowerCase();
  return WALLET_TOKEN_PATTERN.test(token) ? token : "";
}

/** Jeton de session au bon format (64 caractères hexadécimaux). */
function validSessionToken(value) {
  return SESSION_TOKEN_PATTERN.test(String(value || "").trim());
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, EMAIL_MAX_LENGTH);
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(normalizeEmail(value));
}

/** Espaces normalisés, longueur maximale appliquée (sans minimum). */
function normalizeDisplayName(value, max = 24) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, max);
}

/** Pseudo de profil accepté (2 à 16 caractères, non réservé) ; "" sinon. */
function profileName(value) {
  const name = normalizeDisplayName(value, PROFILE_NAME_MAX_LENGTH);
  return profileNameProblem(name) ? "" : name;
}

// Noms qui feraient passer un joueur pour l'équipe du jeu.
const RESERVED_NAME_PARTS = Object.freeze(["admin", "moderat", "staff", "ptitbac", "petitbac", "officiel"]);

function nameKey(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Problème d'un pseudo de profil, en clair ; "" s'il est accepté. */
function profileNameProblem(value) {
  const name = normalizeDisplayName(value, PROFILE_NAME_MAX_LENGTH);
  if (name.length < PROFILE_NAME_MIN_LENGTH) return `Choisis un pseudo d’au moins ${PROFILE_NAME_MIN_LENGTH} caractères.`;
  const key = nameKey(name);
  if (RESERVED_NAME_PARTS.some(part => key.includes(part))) return "Ce pseudo est réservé. Choisis-en un autre.";
  return "";
}

/** Code ami : exactement 5 chiffres ; "" sinon. */
function validFriendCode(value) {
  const code = String(value || "").trim();
  return /^\d{5}$/.test(code) ? code : "";
}

module.exports = {
  WALLET_TOKEN_PATTERN,
  SESSION_TOKEN_PATTERN,
  PROFILE_NAME_MIN_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
  PROFILE_AVATARS,
  validWalletToken,
  validSessionToken,
  normalizeEmail,
  validEmail,
  normalizeDisplayName,
  profileName,
  profileNameProblem,
  validFriendCode
};

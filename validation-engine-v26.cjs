"use strict";

const REASON_CODES = Object.freeze([
  "recognized",
  "recognizable_typo",
  "subjective_reasonable",
  "category_mismatch",
  "unknown_or_invented",
  "too_vague",
  "factual_unverified",
  "other"
]);

function decisionThresholds(type) {
  if (type === "subjective") return { valid: 76, invalid: 78 };
  if (type === "lexical") return { valid: 88, invalid: 82 };
  return { valid: 82, invalid: 80 };
}

function validationSchema(name) {
  return {
    type: "json_schema",
    name,
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        results: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              id: { type: "string" },
              verdict: { type: "string", enum: ["valid", "invalid"] },
              confidence: { type: "integer", minimum: 0, maximum: 100 },
              reason_code: { type: "string", enum: [...REASON_CODES] },
              canonical_answer: { type: "string" },
              correction: { type: "string" }
            },
            required: [
              "id",
              "verdict",
              "confidence",
              "reason_code",
              "canonical_answer",
              "correction"
            ]
          }
        }
      },
      required: ["results"]
    }
  };
}

// Le budget Responses inclut aussi le raisonnement du modèle. La v2.4 était
// trop serrée (360 min / ~72 tokens par item), ce qui pouvait tronquer le JSON.
function outputTokenBudget(itemCount, review = false) {
  const count = Math.max(1, Math.floor(Number(itemCount) || 1));
  const perItem = review ? 140 : 120;
  return Math.max(900, Math.min(5200, 320 + count * perItem));
}

async function mapWithConcurrency(values, concurrency, worker) {
  const items = Array.from(values || []);
  if (!items.length) return [];

  const limit = Math.max(
    1,
    Math.min(items.length, Math.floor(Number(concurrency) || 1))
  );
  const results = new Array(items.length);
  let cursor = 0;

  async function runner() {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runner()));
  return results;
}

// Important : seules les réponses encore pending sont touchées. Une réponse
// déjà validée ou refusée par l'IA ne doit jamais devenir « non vérifiée »
// simplement parce qu'une autre réponse de la même catégorie est ambiguë.
function markPendingUnverified(
  items,
  {
    code = "validation_unresolved",
    source = "fallback",
    resetConfidence = false
  } = {}
) {
  let changed = 0;

  for (const item of items || []) {
    if (!item || item.status !== "pending") continue;

    item.status = "unverified";
    item.reason = String(code || "validation_unresolved").slice(0, 80);
    item.validationSource = String(source || "fallback").slice(0, 40);
    if (resetConfidence) item.aiConfidence = 0;
    else item.aiConfidence = Math.max(0, Number(item.aiConfidence) || 0);
    item.correction = "";
    delete item.primaryDecision;
    changed += 1;
  }

  return changed;
}

// Seuils de la seconde vérification, et décision finale combinant les deux
// passes. Avant 1.49.1, la seconde passe devait atteindre 90 % de confiance
// seule : avec un petit modèle, beaucoup de réponses évidentes finissaient
// « non vérifiées ». Désormais, deux avis concordants suffisent, et si la
// seconde passe échoue (délai), la première passe tranche quand elle est nette.
const REVIEW_THRESHOLDS = Object.freeze({
  subjective: Object.freeze({ valid: 72, invalid: 72 }),
  factual: Object.freeze({ valid: 80, invalid: 75 }),
  lexical: Object.freeze({ valid: 85, invalid: 75 })
});
const AGREEMENT_MIN = 65;
const PRIMARY_ONLY_MIN = Object.freeze({ subjective: 70, factual: 74, lexical: 80 });

function verdictOf(decision) {
  if (!decision || !["valid", "invalid", "uncertain"].includes(decision.verdict)) return null;
  return {
    verdict: decision.verdict,
    confidence: Math.max(0, Math.min(100, Math.round(Number(decision.confidence) || 0)))
  };
}

/**
 * Verdict final « valid », « invalid » ou « uncertain » (→ non vérifiée).
 * primary : avis de la 1re passe (peut être absent si elle a échoué).
 * review : avis de la 2de passe (absent si elle a échoué ou n'a pas eu lieu).
 */
function combineDecisions({ type = "factual", primary = null, review = null } = {}) {
  const kind = REVIEW_THRESHOLDS[type] ? type : "factual";
  const limits = REVIEW_THRESHOLDS[kind];
  const first = verdictOf(primary);
  const second = verdictOf(review);

  if (second) {
    if (second.verdict === "valid") {
      const strongVeto = first?.verdict === "invalid" && first.confidence >= 85 && kind !== "subjective";
      if (!strongVeto && second.confidence >= limits.valid) return "valid";
      if (first?.verdict === "valid" && first.confidence >= AGREEMENT_MIN && second.confidence >= AGREEMENT_MIN) return "valid";
    }
    if (second.verdict === "invalid") {
      if (second.confidence >= limits.invalid) return "invalid";
      if (first?.verdict === "invalid" && first.confidence >= 60 && second.confidence >= 60) return "invalid";
    }
    return "uncertain";
  }

  // Pas de seconde passe exploitable : la première tranche si elle est nette.
  if (first && first.verdict !== "uncertain" && first.confidence >= PRIMARY_ONLY_MIN[kind]) {
    return first.verdict;
  }
  return "uncertain";
}

// ---------------------------------------------------------------------------
// v3 (1.50.0) : plus jamais « non vérifiée ». Si l'IA n'a pas pu trancher
// une réponse dans le temps imparti, on applique le bénéfice du doute aux
// réponses qui ressemblent à de vrais mots, et on refuse le charabia.

const KEYBOARD_MASH = /(azer|zert|qsdf|sdfg|dfgh|fghj|ghjk|hjkl|wxcv|xcvb|qwer|wert|asdf|zxcv|uiop|yuio)/;

function plainLetters(answer) {
  return String(answer || "")
    .toLocaleLowerCase("fr")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z]/g, "");
}

/** Vrai si la réponse a l'allure d'un vrai mot (sans garantir qu'il existe). */
function looksLikeRealWord(answer) {
  const raw = String(answer || "").trim();
  const letters = plainLetters(raw);
  if (letters.length < 2 || raw.length > 60) return false;
  if (!/[aeiouy]/.test(letters)) return false;
  if (/(.)\1\1/.test(letters)) return false;
  if (/[bcdfghjklmnpqrstvwxz]{5,}/.test(letters) && !/sch/.test(letters)) return false;
  if (KEYBOARD_MASH.test(letters)) return false;
  const visible = raw.replace(/\s/g, "");
  return letters.length / Math.max(1, visible.length) >= 0.6;
}

/**
 * Tranche toutes les réponses encore « pending » sans IA.
 * Renvoie le nombre de réponses décidées.
 */
function resolvePendingWithoutAi(items, { code = "ai_unavailable" } = {}) {
  let changed = 0;
  for (const item of items || []) {
    if (!item || item.status !== "pending") continue;
    const plausible = looksLikeRealWord(item.answer);
    item.status = plausible ? "valid" : "invalid";
    item.reason = plausible ? "benefit_of_doubt" : "unknown_or_invented";
    item.validationSource = "fallback";
    item.fallbackCode = String(code || "ai_unavailable").slice(0, 80);
    item.aiConfidence = 0;
    item.correction = "";
    delete item.primaryDecision;
    changed += 1;
  }
  return changed;
}

module.exports = Object.freeze({
  looksLikeRealWord,
  resolvePendingWithoutAi,
  REVIEW_THRESHOLDS,
  combineDecisions,
  REASON_CODES,
  decisionThresholds,
  validationSchema,
  outputTokenBudget,
  mapWithConcurrency,
  markPendingUnverified
});

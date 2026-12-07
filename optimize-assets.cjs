"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const OUTPUT_DIR = path.join(ROOT, ".ptb-assets");

// Les sources PNG du dépôt sont déjà redimensionnées à une taille suffisante
// pour les écrans Retina (1.49.0). Ce build ajoute une version WebP, plus
// légère, servie automatiquement aux navigateurs qui l'acceptent.
const ASSETS = Object.freeze({
  "admin-crown.png": 384,
  "avatar-prestige.png": 640,
  "back-arrow.png": 320,
  "bombe-arrow.png": 384,
  "bombe-bomb.png": 512,
  "coin.png": 320,
  "create.png": 320,
  "difficulty.png": 384,
  "frame-flamme-cristal.png": 640,
  "frame-gaming.png": 640,
  "frame-gold-stars.png": 640,
  "frame-ice.png": 640,
  "frame-lave.png": 640,
  "frame-nature.png": 640,
  "frame-prestige.png": 640,
  "frame-purple-flame.png": 640,
  "frame-quantique.png": 640,
  "frame-ruines.png": 640,
  "friends.png": 320,
  "gem.png": 320,
  "heart.png": 320,
  "info.png": 320,
  "inventaire.png": 320,
  "join.png": 320,
  "level-background-v1.png": 1672,
  "level-bar-shell-v1.png": 768,
  "level-badge-v1.png": 256,
  "lightning.png": 320,
  "lobby-categories.png": 320,
  "lobby-clock.png": 320,
  "lobby-copy.png": 320,
  "lobby-exit.png": 320,
  "lobby-minus.png": 320,
  "lobby-plus.png": 320,
  "plus.png": 320,
  "profile-icon.png": 320,
  "ptitbac.logo.png": 640,
  "reward-bag.png": 768,
  "reward-legendary-simple-closed.png": 768,
  "reward-legendary-simple-open.png": 768,
  "reward-star-flash.png": 1024,
  "reward-star-glow.png": 1024,
  "reward-star-particles.png": 1024,
  "reward-star-rays.png": 1024,
  "reward-star-simple-closed.png": 768,
  "reward-star-simple-open.png": 768,
  "reward-star.png": 768,
  "rewards.png": 384,
  "round-flag.png": 320,
  "scoreboard-trophy.png": 384,
  "settings.png": 320,
  "shared-footer-v1.png": 1200,
  "shop.png": 320,
  "tag-game-over.png": 720,
  "tag-quantique.png": 720,
  "task.png": 320
});

function webpName(sourceName) {
  return sourceName.replace(/\.png$/i, ".webp");
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(2)} Mo`;
}

async function optimizeAssets({ sharpImpl } = {}) {
  const sharp = sharpImpl || require("sharp");
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  let inputBytes = 0;
  let outputBytes = 0;
  let converted = 0;
  let skipped = 0;

  for (const [sourceName, maxWidth] of Object.entries(ASSETS)) {
    const source = path.join(ROOT, sourceName);
    if (!fs.existsSync(source)) {
      skipped += 1;
      continue;
    }

    const target = path.join(OUTPUT_DIR, webpName(sourceName));
    const sourceStat = fs.statSync(source);

    // Réutilise le cache local quand la source n'a pas changé.
    if (fs.existsSync(target)) {
      const targetStat = fs.statSync(target);
      if (targetStat.mtimeMs >= sourceStat.mtimeMs && targetStat.size > 0) {
        inputBytes += sourceStat.size;
        outputBytes += targetStat.size;
        converted += 1;
        continue;
      }
    }

    await sharp(source, { failOn: "none", animated: false })
      .rotate()
      .resize({
        width: maxWidth,
        height: maxWidth,
        fit: "inside",
        withoutEnlargement: true
      })
      .webp({
        quality: 90,
        alphaQuality: 100,
        smartSubsample: true,
        effort: 5
      })
      .toFile(target);

    const targetStat = fs.statSync(target);
    inputBytes += sourceStat.size;
    outputBytes += targetStat.size;
    converted += 1;
  }

  const saved = Math.max(0, inputBytes - outputBytes);
  const reduction = inputBytes > 0
    ? Math.round((saved / inputBytes) * 100)
    : 0;

  console.log(
    `[Assets] ${converted} image(s) optimisée(s), ${skipped} absente(s). ` +
    `${formatBytes(inputBytes)} -> ${formatBytes(outputBytes)} (-${reduction}%).`
  );

  return { converted, skipped, inputBytes, outputBytes, reduction };
}

module.exports = {
  ASSETS,
  OUTPUT_DIR,
  webpName,
  optimizeAssets
};

if (require.main === module) {
  optimizeAssets().catch(err => {
    console.error("[Assets] Optimisation impossible:", err?.message || err);
    process.exitCode = 1;
  });
}

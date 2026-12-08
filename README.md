# P'tit Bac

Jeu de Petit Bac multijoueur pensé pour mobile : salons privés, publics et
parties rapides, roue des lettres, correction automatique des réponses,
profils, amis, chat, quêtes, boutique et coffres de récompenses.

Serveur Node.js 22 (Express + Socket.IO). Les comptes, salons et la
progression sont stockés dans PostgreSQL (Supabase, via `DATABASE_URL`).

## Lancer le projet

```bash
npm ci
npm test          # tests automatiques
npm run check     # vérification des sources et des fichiers publics
npm start         # http://localhost:3000 — /health donne l'état du serveur
```

Sans `DATABASE_URL`, le serveur démarre en mode local (fichiers JSON) pour le
développement. Sur Render, il refuse de démarrer sans base de données.

## Déploiement (Render)

`render.yaml` enchaîne : `npm ci`, tests, vérifications, génération des
bundles frontend (`cleanup-frontend-build.cjs`), vérification de production,
puis conversion WebP des images (`optimize-assets.cjs`, facultative).

Variables d'environnement du service (jamais dans le dépôt) : `DATABASE_URL`,
clés de correction automatique (`OPENAI_API_KEY`…), éventuellement
`PTITBAC_ADMIN_USER_ID` et `PTITBAC_DB_CA`.

## Organisation du code

### Client (navigateur)

| Fichier | Rôle |
| --- | --- |
| `index.html` | Page unique : liste des feuilles de style et des scripts, dans l'ordre. |
| `mobile-runtime.js`, `app.js` | Noyau client : socket, session, rendu des écrans, événements partagés `ptitbac:screen-rendered` et `ptitbac:dom-updated`. |
| `salons.js` / `salons.css` | Salons privé, public et rapide, choix des catégories, compte à rebours. |
| `partie.js` / `partie.css` | Une partie : roue des lettres, réponses, attente, validation, résultats, en-têtes. |
| `bombe.js` / `bombe.css` | Mode Bombe (écran plein écran indépendant). |
| `amis.js` / `amis.css` | Amis et chat. |
| `profil.css`, `profile-module-v1.js` | Profil. |
| `ui-runtime-v1.js` | Habillage des salons (bouton « Prêt » de la partie rapide, réglages, cartes joueurs) et état admin. |
| `bandeaux.css` | Bandeaux supérieurs et finitions des écrans. Doit rester la dernière feuille. |
| autres `*-client.js`, `*-v1.js`, `*.css` | Accueil, boutique, quêtes, inventaire, coffres, admin, messagerie. |

Les fichiers regroupés (`salons.js`, `partie.js`…) gardent un en-tête
`/* ==== nom ==== */` par ancien module. `source-sections.cjs` permet aux tests
de retrouver chaque section.

**L'ordre des fichiers dans `index.html` compte** (cascade CSS, ordre
d'exécution). En production, `cleanup-frontend-build.cjs` les regroupe en six
bundles décrits dans `frontend-assets.cjs` ; tout nouveau fichier doit y être
ajouté, ainsi que dans `public-files.json` (seuls les fichiers listés sont
téléchargeables).

Pour réagir aux changements d'écran, écouter `ptitbac:screen-rendered` /
`ptitbac:dom-updated` plutôt que créer un nouveau `MutationObserver`.

### Serveur

| Fichier | Rôle |
| --- | --- |
| `server.js` | HTTP, Socket.IO et déroulement des parties. |
| `static-assets.js` | Fichiers publics : compression Brotli/gzip et cache navigateur. |
| `db.js`, `db-migrations.js` | Connexion et schéma PostgreSQL (toutes les migrations sont ici). |
| `quick-match-v2.js`, `game-loop-rules.js`, `room-mode-rules.js` | Recherche de joueurs et règles de partie. |
| `public-bot-engine-v1.cjs` | Bots des salons publics et rapides. |
| `bomb-mode.js` | Mode Bombe : salons, mèche, vies, bots (en mémoire). |
| `answer-lexicon.cjs` | Lexique local de réponses courantes (validation instantanée). |
| `validation-engine-v26.cjs`, `validation-cache-v25.cjs` | Correction automatique des réponses et son cache. |
| `account-auth.js`, `socket-security.js`, `session-access.js` | Comptes et contrôle des messages temps réel. |
| `*-service.js`, `*-hook.js` | Portefeuille, inventaire, progression, quêtes, boutique, coffres, amis, chat, admin. |
| `economy-config.js` | Valeurs de l'économie (pièces, vies, relances). |

## Images et médias

Les PNG du dépôt sont déjà à la bonne taille pour les écrans Retina (icônes
320–384 px, cadres 640 px, coffres 768 px). Ajouter une nouvelle image à la
taille réellement affichée (×3 au maximum), puis l'inscrire dans
`optimize-assets.cjs` pour obtenir sa version WebP.

## Version

`1.61.0`. Les tests automatiques ne remplacent pas un essai multijoueur sur
le site déployé.

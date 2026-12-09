# Mise en production des lots B, C et D (refonte du compte)

Ce document décrit comment déployer les lots B (identité permanente, sessions
invité, conversion, fusion), C (e-mails) et D (appareils, données) sans perte
de données. Rien de ce qui suit ne doit être fait sans sauvegarde préalable.

## 1. Audit des migrations

Les migrations sont dans `identity-migrations.js`. Elles s'exécutent au
démarrage du serveur, après les migrations historiques, **dans la même
transaction** (`db.ensureDatabaseSchema`, verrou consultatif
`ptitbac-schema`) : si une instruction échoue, rien n'est appliqué et le
nouveau serveur ne démarre pas.

| Changement | Type | Données existantes | Verrou |
|---|---|---|---|
| `users.kind` (`guest`/`account`) + contrainte | ajout, valeur par défaut constante | comptes existants passés à `account` (UPDATE) | court (petite table) |
| `users.last_active_at`, `profile_completed`, `merged_into` | ajout | aucune modification | court |
| `users.deletion_requested_at`, `deletion_scheduled_for`, `deleted_at`, `inactive_marked_at` | ajout, vides | aucune | court |
| `ptitbac_accounts.email_verified_at` | ajout, vide | aucune | court |
| `ptitbac_auth_sessions.user_id`, `kind`, `device_label` | ajout | `user_id` rempli depuis le compte (UPDATE) | court |
| `ptitbac_auth_sessions.account_id` | `NOT NULL` retiré | aucune | court |
| `ptitbac_profile_merges`, `ptitbac_security_events`, `ptitbac_email_tokens`, `ptitbac_quest_progress_floors` | nouvelles tables | — | — |

- Aucune suppression, aucun renommage, aucune copie de données.
- Tout est idempotent (`IF NOT EXISTS`, contraintes ajoutées sous condition,
  mises à jour limitées aux lignes à corriger). Rejouées à chaque démarrage,
  les migrations **réparent** aussi les lignes écrites entre-temps par
  l'ancien code (comptes notés invités, sessions sans joueur).
- Les ajouts de colonnes avec valeur par défaut constante ne réécrivent pas
  les tables (PostgreSQL 11+).
- `rollbackIdentityMigrations` existe pour les tests ; **à ne pas utiliser en
  production** : il effacerait les sessions invité, les fusions, les liens
  e-mail et les suppressions programmées. En cas de problème, revenir à
  l'ancien code suffit (voir §5).

## 2. Sauvegarde et restauration

### Avant la migration
1. Render → la base PostgreSQL → **Recovery** → **Create export**. Attendre
   la fin, puis télécharger l'export et le garder hors de Render.
2. Noter l'heure exacte (heure de Paris) : c'est le point de retour pour la
   récupération à un instant donné (PITR).
3. Sans offre payante (base « Free ») : ni export ni PITR. Il faut alors un
   `pg_dump` depuis un ordinateur :
   ```
   pg_dump --format=custom --no-owner --no-privileges -f ptitbac-avant-BCD.dump "<adresse externe de la base>"
   pg_restore --list ptitbac-avant-BCD.dump   # vérifie que le fichier est lisible
   ```
   L'adresse de la base ne doit jamais être collée dans une discussion ni sur GitHub.

### Copie pour la répétition
- Recovery → **Point-in-Time Recovery** → **Restore Database** : crée une
  nouvelle base (la copie) à l'heure choisie. Elle est facturée tant qu'elle
  existe : la supprimer après la répétition.
- Ou restaurer l'export dans une base neuve :
  ```
  pg_restore --no-owner --no-privileges --exit-on-error -d "<adresse de la copie>" <export>
  ```

### Restauration en cas d'incident
- Préférer le PITR à l'heure notée avant la migration (nouvelle base), puis
  pointer `DATABASE_URL` du service vers cette base.
- Les données écrites après cette heure seraient perdues : n'y recourir
  qu'en cas de corruption avérée (le retour à l'ancien code ne l'exige pas).

## 3. Vérification des données

`scripts/account-data-check.cjs` (lecture seule, transaction `READ ONLY`) :
joueurs, comptes, sessions, portefeuilles, pièces, gemmes, vies, XP, parties,
victoires, trophées, objets, achats, amis, demandes, messages, récompenses,
plus des empreintes (md5) par joueur et des contrôles de cohérence (jetons
en double, comptes sans portefeuille, soldes négatifs, sessions sans joueur,
comptes notés invités, sessions actives de profils retirés, fusions en double…).

```
CHECK_DATABASE_URL=… node scripts/account-data-check.cjs snapshot > avant.json
CHECK_DATABASE_URL=… node scripts/account-data-check.cjs snapshot > apres.json
node scripts/account-data-check.cjs compare avant.json apres.json            # copie : aucun écart toléré
node scripts/account-data-check.cjs compare avant.json apres.json --en-service  # production : activité tolérée
```

`scripts/migration-rehearsal.cjs` enchaîne sur la **copie** : relevé →
migrations → relevé → migrations une 2e fois → relevé → comparaisons.

```
REHEARSAL_DATABASE_URL=<copie> REHEARSAL_COPY_CONFIRMED=oui node scripts/migration-rehearsal.cjs
```

Il refuse de tourner sans confirmation ou sur l'adresse du service.

## 4. Résultats de la répétition locale

Base jetable peuplée avec le code actuellement en production (`9e0449c`,
65 joueurs, comptes, sessions, invités, objets, achats, amis, messages),
sauvegardée par `pg_dump`, restaurée dans une copie, puis migrée :

- copie identique à l'original (toutes empreintes égales) ;
- migration : aucune donnée de joueur modifiée, 0 incohérence ;
- 2e exécution : aucun changement, aucun doublon.

## 5. Retour à l'ancien code après migration

Testé : ancien code (`9e0449c`) sur la base migrée, après activité du nouveau
code (sessions invité, conversion, fusion, suppression programmée).

- démarrage, inscription, connexion, reprise de session, accès des anciens
  invités, écriture de portefeuille : OK ;
- les sessions invité du nouveau code sont simplement ignorées ;
- au retour du nouveau code, les migrations corrigent les lignes écrites par
  l'ancien (comptes, sessions) : 0 incohérence.

Limites pendant un retour arrière (pas de corruption, mais à connaître) :
- l'ancien code ne connaît pas `merged_into` : un invité déjà fusionné
  pourrait réutiliser son ancien portefeuille archivé. D'où : **activer la
  fusion seulement quand le retour arrière n'est plus envisagé** (§6) ;
- l'ancien code ne connaît pas `deleted_at` : même raison pour la suppression.

## 6. Variables Render, dans l'ordre

| Étape | Variable | Valeur | Effet |
|---|---|---|---|
| 0 | `PTITBAC_PROFILE_MERGE`, `PTITBAC_MAIL_MODE`, `PTITBAC_MAIL_PROVIDER`, `PTITBAC_ACCOUNT_PURGE` | **absentes** | tout désactivé |
| 0 | `PTITBAC_CLIENT_IP_SOURCE` | absente (défaut `cf-connecting-ip`) | inchangé depuis le lot A |
| 1 | — | déploiement du code | actifs : sessions invité, conversion, changement de mot de passe, appareils, export |
| 2 (≥ 7 jours stables) | `PTITBAC_PROFILE_MERGE` | `1` | fusion invité → compte |
| 3 (fournisseur choisi + adaptateur écrit) | `PTITBAC_PUBLIC_URL` | `https://ptit-bac-xz7t.onrender.com` | liens des e-mails |
| 3 | clé du fournisseur | selon le fournisseur | — |
| 3 | `PTITBAC_MAIL_PROVIDER` | nom de l'adaptateur | — |
| 3 (en dernier) | `PTITBAC_MAIL_MODE` | `provider` | vérification, mot de passe oublié, changement d'adresse |
| 4 (politique de confidentialité à jour) | `PTITBAC_ACCOUNT_PURGE` | `1` | demandes de suppression, exécution à 30 jours, invités inactifs, nettoyage |

Ne jamais définir `PTITBAC_MAIL_MODE=dev-outbox` sur Render (refusé par le code).

## 7. Fonctions fermées tant que leurs conditions ne sont pas réunies

- Fusion : refusée par le serveur sans `PTITBAC_PROFILE_MERGE=1`, bouton masqué.
- E-mails : sans fournisseur enregistré, réponse « indisponible », écrans masqués.
- Suppression : refusée sans `PTITBAC_ACCOUNT_PURGE=1` (la tâche qui
  l'exécute doit tourner), bouton masqué ; aucune tâche automatique ne tourne.
- Appareils, export, changement de mot de passe : sans condition (lot B suffit).

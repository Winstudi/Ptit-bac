"use strict";

/*
 * Migrations de l'identité permanente (refonte du compte, lot B).
 *
 * Toutes additives et idempotentes : elles ajoutent des colonnes et des tables
 * autour de l'existant, ne recopient ni ne suppriment aucune donnée.
 *   - users.kind : « guest » ou « account » (déduit de l'existence d'un compte) ;
 *   - users.last_active_at, users.profile_completed, users.merged_into ;
 *   - ptitbac_auth_sessions.user_id / kind / device_label : une session par
 *     appareil, pour les invités comme pour les comptes ;
 *   - ptitbac_profile_merges : fusions invité → compte (une seule par invité) ;
 *   - ptitbac_security_events : journal de sécurité.
 *
 * rollbackIdentityMigrations retire uniquement ces ajouts. Les sessions
 * d'invités (nouvelles) sont alors supprimées : les invités retrouvent leur
 * ancien accès par jeton de portefeuille, toujours conservé côté client.
 */

async function runIdentityMigrations(pool) {
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'guest'`);
  await pool.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_kind_check') THEN
        ALTER TABLE public.users ADD CONSTRAINT users_kind_check CHECK (kind IN ('guest', 'account'));
      END IF;
    END $$`);
  await pool.query(`
    UPDATE public.users u
       SET kind = 'account'
     WHERE u.kind <> 'account'
       AND EXISTS (SELECT 1 FROM public.ptitbac_accounts a WHERE a.user_id = u.id)`);
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS last_active_at timestamptz`);
  // Profil choisi (pseudo + avatar). Vrai pour l'existant ; faux pour un nouvel invité tant qu'il n'a pas choisi.
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS profile_completed boolean NOT NULL DEFAULT true`);
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES public.users(id) ON DELETE SET NULL`);

  // E-mail vérifié (lot C) : vide tant qu'aucun fournisseur d'envoi n'est branché.
  await pool.query(`ALTER TABLE public.ptitbac_accounts ADD COLUMN IF NOT EXISTS email_verified_at timestamptz`);
  await pool.query(`ALTER TABLE public.ptitbac_auth_sessions ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES public.users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE public.ptitbac_auth_sessions ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'account'`);
  await pool.query(`ALTER TABLE public.ptitbac_auth_sessions ADD COLUMN IF NOT EXISTS device_label text NOT NULL DEFAULT ''`);
  await pool.query(`
    UPDATE public.ptitbac_auth_sessions s
       SET user_id = a.user_id
      FROM public.ptitbac_accounts a
     WHERE s.account_id = a.id
       AND s.user_id IS NULL`);
  await pool.query(`ALTER TABLE public.ptitbac_auth_sessions ALTER COLUMN account_id DROP NOT NULL`);
  await pool.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ptitbac_auth_sessions_kind_check') THEN
        ALTER TABLE public.ptitbac_auth_sessions
          ADD CONSTRAINT ptitbac_auth_sessions_kind_check CHECK (kind IN ('guest', 'account'));
      END IF;
    END $$`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ptitbac_auth_sessions_user_idx ON public.ptitbac_auth_sessions(user_id, expires_at DESC)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.ptitbac_profile_merges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source_user_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
      target_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
      policy jsonb NOT NULL DEFAULT '{}'::jsonb,
      summary jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (source_user_id <> target_user_id)
    )`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.ptitbac_security_events (
      id bigserial PRIMARY KEY,
      user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
      kind text NOT NULL,
      details jsonb NOT NULL DEFAULT '{}'::jsonb,
      ip_prefix text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ptitbac_security_events_user_idx ON public.ptitbac_security_events(user_id, created_at DESC)`);

  // Lot C — jetons e-mail (vérification, mot de passe oublié, changement d'adresse).
  // Seule l'empreinte SHA-256 du jeton est stockée.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.ptitbac_email_tokens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
      purpose text NOT NULL CHECK (purpose IN ('verify', 'reset', 'email_change')),
      token_hash text NOT NULL UNIQUE,
      email text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ptitbac_email_tokens_user_idx ON public.ptitbac_email_tokens(user_id, purpose, created_at DESC)`);

  // Fusion : progression de quêtes reprise d'un profil invité rattaché.
  // Instantané des statistiques de l'invité par début de quête ; la quête
  // affiche la meilleure progression (compte ou invité), jamais la somme.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.ptitbac_quest_progress_floors (
      wallet_token text NOT NULL,
      starts_at_ms bigint NOT NULL,
      source_user_id uuid NOT NULL,
      wins integer NOT NULL DEFAULT 0 CHECK (wins >= 0),
      answers integer NOT NULL DEFAULT 0 CHECK (answers >= 0),
      rerolls integer NOT NULL DEFAULT 0 CHECK (rerolls >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (wallet_token, starts_at_ms, source_user_id)
    )`);

  // Lot D — suppression de compte avec délai de grâce, invités inactifs.
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz`);
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS deletion_scheduled_for timestamptz`);
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz`);
  await pool.query(`ALTER TABLE public.users ADD COLUMN IF NOT EXISTS inactive_marked_at timestamptz`);
}

async function rollbackIdentityMigrations(pool) {
  // Une seule connexion : BEGIN / COMMIT doivent viser la même session SQL.
  const client = typeof pool.connect === "function" ? await pool.connect() : pool;
  const release = () => { if (client !== pool) client.release?.(); };
  await client.query("BEGIN");
  try {
    await client.query(`DROP TABLE IF EXISTS public.ptitbac_security_events`);
    await client.query(`DROP TABLE IF EXISTS public.ptitbac_profile_merges`);
    // Sessions d'invités : nouvelles, sans compte ; supprimées pour rétablir NOT NULL.
    await client.query(`DELETE FROM public.ptitbac_auth_sessions WHERE account_id IS NULL`);
    await client.query(`ALTER TABLE public.ptitbac_auth_sessions DROP CONSTRAINT IF EXISTS ptitbac_auth_sessions_kind_check`);
    await client.query(`DROP INDEX IF EXISTS public.ptitbac_auth_sessions_user_idx`);
    await client.query(`ALTER TABLE public.ptitbac_auth_sessions DROP COLUMN IF EXISTS device_label`);
    await client.query(`ALTER TABLE public.ptitbac_auth_sessions DROP COLUMN IF EXISTS kind`);
    await client.query(`ALTER TABLE public.ptitbac_auth_sessions DROP COLUMN IF EXISTS user_id`);
    await client.query(`ALTER TABLE public.ptitbac_auth_sessions ALTER COLUMN account_id SET NOT NULL`);
    await client.query(`DROP TABLE IF EXISTS public.ptitbac_email_tokens`);
    await client.query(`DROP TABLE IF EXISTS public.ptitbac_quest_progress_floors`);
    for (const column of ["deletion_requested_at", "deletion_scheduled_for", "deleted_at", "inactive_marked_at"]) {
      await client.query(`ALTER TABLE public.users DROP COLUMN IF EXISTS ${column}`);
    }
    await client.query(`ALTER TABLE public.ptitbac_accounts DROP COLUMN IF EXISTS email_verified_at`);
    await client.query(`ALTER TABLE public.users DROP COLUMN IF EXISTS merged_into`);
    await client.query(`ALTER TABLE public.users DROP COLUMN IF EXISTS last_active_at`);
    await client.query(`ALTER TABLE public.users DROP COLUMN IF EXISTS profile_completed`);
    await client.query(`ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_kind_check`);
    await client.query(`ALTER TABLE public.users DROP COLUMN IF EXISTS kind`);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    release();
  }
}

module.exports = { runIdentityMigrations, rollbackIdentityMigrations };

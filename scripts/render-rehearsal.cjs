#!/usr/bin/env node
"use strict";

/*
 * Répétition des migrations B, C, D dans un service Render TEMPORAIRE.
 *
 * Pour une base PostgreSQL Free (ni export ni restauration chez Render) :
 *   1. lit la base source en LECTURE SEULE, dans une seule transaction
 *      (image cohérente) : schéma + toutes les données ;
 *   2. recrée une copie dans une base PostgreSQL intégrée au service
 *      (PGlite, en mémoire) : la production n'est jamais modifiée ;
 *   3. vérifie que la copie est identique à la source ;
 *   4. applique les migrations du code de cette branche à la COPIE, deux fois,
 *      et compare les données avant / après / après la 2e exécution ;
 *   5. affiche le résultat dans les journaux et sur la page du service.
 * La copie disparaît avec le service (mémoire), rien n'est écrit ailleurs.
 *
 * Variables : REHEARSAL_SOURCE_URL (adresse de la base à copier, lue
 * seulement), REHEARSAL_COPY_CONFIRMED=oui. Le service ne doit PAS avoir de
 * DATABASE_URL : le script refuse de démarrer sinon.
 *
 * Trois protections empêchent toute écriture sur la source : connexion
 * ouverte avec default_transaction_read_only=on, transaction READ ONLY
 * vérifiée, et seules les requêtes de lecture sont autorisées par le script.
 */

const http = require("node:http");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const { collect, compare } = require("./account-data-check.cjs");

const state = { phase: "démarrage", ok: null, lines: [] };
function log(line) {
  state.lines.push(line);
  console.log(line);
}

// ---------------------------------------------------------------------------
// Source : lecture seule, garantie trois fois.

const READ_ONLY_SQL = /^\s*(SELECT|SHOW|BEGIN|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

function sourceSsl(url) {
  const host = new URL(url).hostname.toLowerCase();
  if (["localhost", "127.0.0.1", "::1", "pgtest"].includes(host)) return false;
  // Adresse interne Render (dpg-…) : même règle que db.js.
  if (/^dpg-[a-z0-9-]+$/.test(host)) return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

async function openSource(url) {
  const { Pool } = require("pg");
  const pool = new Pool({
    connectionString: url,
    ssl: sourceSsl(url),
    max: 1,
    options: "-c default_transaction_read_only=on -c TimeZone=UTC -c statement_timeout=120000"
  });
  const raw = await pool.connect();
  const client = {
    async query(sql, params) {
      if (!READ_ONLY_SQL.test(String(sql))) throw new Error("Requête refusée sur la source (lecture seule) : " + String(sql).slice(0, 40));
      return raw.query(sql, params);
    },
    async close() { try { await raw.query("ROLLBACK"); } catch {} raw.release(); await pool.end?.(); }
  };
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const ro = await client.query("SHOW transaction_read_only");
  if (String(ro.rows[0]?.transaction_read_only) !== "on") throw new Error("La source n'est pas en lecture seule : arrêt.");
  return client;
}

// ---------------------------------------------------------------------------
// Copie : base intégrée (PGlite) ou, pour les tests locaux, une base jetable.

async function openTarget() {
  const testUrl = String(process.env.REHEARSAL_TARGET_TEST_URL || "");
  if (testUrl) {
    const { Pool } = require("pg");
    const pool = new Pool({ connectionString: testUrl, max: 1 });
    const raw = await pool.connect();
    const query = (sql, params) => raw.query(sql, params);
    return { query, connect: async () => ({ query, release() {} }), close: async () => { raw.release(); await pool.end?.(); } };
  }
  const { PGlite } = require("@electric-sql/pglite");
  const { pgcrypto } = require("@electric-sql/pglite/contrib/pgcrypto");
  const engine = new PGlite({ extensions: { pgcrypto } });
  await engine.query("SET TimeZone='UTC'");
  const query = async (sql, values) => {
    const result = await engine.query(sql, values);
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  return { query, connect: async () => ({ query, release() {} }), close: async () => engine.close() };
}

const ident = name => '"' + String(name).replace(/"/g, '""') + '"';

// ---------------------------------------------------------------------------
// Schéma : lu dans le catalogue de la source, recréé à l'identique.

async function readSchema(src) {
  const tables = (await src.query(
    `SELECT c.oid::bigint AS oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname`)).rows;
  const oids = tables.map(t => String(t.oid));
  const columns = (await src.query(
    `SELECT a.attrelid::bigint AS oid, a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity, a.attgenerated
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid::bigint::text = ANY($1::text[]) AND a.attnum>0 AND NOT a.attisdropped
      ORDER BY a.attrelid, a.attnum`, [oids])).rows;
  const constraints = (await src.query(
    `SELECT conrelid::bigint AS oid, conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid::bigint::text = ANY($1::text[]) AND contype IN ('p','u','c','f','x')
      ORDER BY (contype='f'), conname`, [oids])).rows;
  const indexes = (await src.query(
    `SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
      WHERE i.indrelid::bigint::text = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid=i.indexrelid)`, [oids])).rows;
  const extensions = (await src.query(`SELECT extname FROM pg_extension WHERE extname<>'plpgsql' ORDER BY 1`)).rows.map(r => r.extname);
  const sequences = (await src.query(
    `SELECT s.sequencename, s.data_type, s.start_value, s.increment_by, s.min_value, s.max_value, s.cycle, s.last_value
       FROM pg_sequences s
       JOIN pg_namespace n ON n.nspname=s.schemaname
       JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=s.sequencename
      WHERE s.schemaname='public'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='i')`)).rows;
  const functions = (await src.query(
    `SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prokind='f'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')`)).rows.map(r => r.def);
  const triggers = (await src.query(
    `SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t
      WHERE t.tgrelid::bigint::text = ANY($1::text[]) AND NOT t.tgisinternal`, [oids])).rows.map(r => r.def);
  const unsupported = (await src.query(
    `SELECT (SELECT COUNT(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND c.relkind IN ('v','m'))::int AS views,
            (SELECT COUNT(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
              WHERE n.nspname='public' AND t.typtype IN ('e','d','c') AND NOT EXISTS (
                SELECT 1 FROM pg_class c WHERE c.oid=t.typrelid AND c.relkind IN ('r','p','v','m','S')))::int AS types`)).rows[0];
  const byTable = new Map(tables.map(t => [String(t.oid), { name: t.relname, columns: [], constraints: [] }]));
  for (const c of columns) byTable.get(String(c.oid))?.columns.push(c);
  for (const c of constraints) byTable.get(String(c.oid))?.constraints.push(c);
  return { tables: [...byTable.values()], indexes: indexes.map(i => i.def), extensions, sequences, functions, triggers, unsupported };
}

async function createTables(dst, schema) {
  for (const ext of schema.extensions) {
    try { await dst.query(`CREATE EXTENSION IF NOT EXISTS ${ident(ext)}`); }
    catch (error) { log(`  extension ${ext} indisponible dans la copie : ${error.message}`); }
  }
  for (const seq of schema.sequences) {
    await dst.query(`CREATE SEQUENCE IF NOT EXISTS public.${ident(seq.sequencename)} AS ${seq.data_type}
      INCREMENT ${seq.increment_by} MINVALUE ${seq.min_value} MAXVALUE ${seq.max_value} START ${seq.start_value} ${seq.cycle ? "CYCLE" : "NO CYCLE"}`);
  }
  for (const def of schema.functions) await dst.query(def);
  for (const table of schema.tables) {
    const cols = table.columns.map(c => {
      let line = `${ident(c.attname)} ${c.type}`;
      if (c.attgenerated === "s") line += ` GENERATED ALWAYS AS (${c.def}) STORED`;
      else if (c.attidentity === "a") line += " GENERATED ALWAYS AS IDENTITY";
      else if (c.attidentity === "d") line += " GENERATED BY DEFAULT AS IDENTITY";
      else if (c.def) line += ` DEFAULT ${c.def}`;
      if (c.attnotnull) line += " NOT NULL";
      return line;
    });
    await dst.query(`CREATE TABLE public.${ident(table.name)} (${cols.join(", ")})`);
  }
}

async function finishSchema(dst, schema) {
  for (const seq of schema.sequences) {
    if (seq.last_value !== null && seq.last_value !== undefined) {
      await dst.query(`SELECT setval('public.${ident(seq.sequencename).replace(/'/g, "''")}', $1::bigint, true)`, [String(seq.last_value)]);
    }
  }
  for (const pass of [["p", "u", "c", "x"], ["f"]]) {
    for (const table of schema.tables) {
      for (const k of table.constraints.filter(k => pass.includes(k.contype))) {
        await dst.query(`ALTER TABLE public.${ident(table.name)} ADD CONSTRAINT ${ident(k.conname)} ${k.def}`);
      }
    }
  }
  for (const def of schema.indexes) await dst.query(def);
  for (const def of schema.triggers) await dst.query(def);
}

// ---------------------------------------------------------------------------
// Données : chaque table, par lots, valeurs transmises en texte puis typées.

async function copyData(src, dst, schema) {
  const counts = {};
  for (const table of schema.tables) {
    const cols = table.columns.filter(c => c.attgenerated !== "s");
    if (!cols.length) continue;
    const overriding = cols.some(c => c.attidentity === "a") ? " OVERRIDING SYSTEM VALUE" : "";
    const select = cols.map(c => `${ident(c.attname)}::text AS ${ident(c.attname)}`).join(", ");
    let last = "(0,0)", copied = 0;
    for (;;) {
      const batch = await src.query(
        `SELECT ctid::text AS __ctid, ${select} FROM public.${ident(table.name)} WHERE ctid > $1::tid ORDER BY ctid LIMIT 500`, [last]);
      if (!batch.rows.length) break;
      const values = [], tuples = [];
      for (const row of batch.rows) {
        tuples.push("(" + cols.map(c => { values.push(row[c.attname]); return `$${values.length}::${c.type}`; }).join(", ") + ")");
      }
      await dst.query(`INSERT INTO public.${ident(table.name)} (${cols.map(c => ident(c.attname)).join(", ")})${overriding} VALUES ${tuples.join(", ")}`, values);
      copied += batch.rows.length;
      last = batch.rows[batch.rows.length - 1].__ctid;
    }
    counts[table.name] = copied;
  }
  return counts;
}

async function tableCounts(client, names) {
  const counts = {};
  for (const name of names) counts[name] = Number((await client.query(`SELECT COUNT(*)::bigint AS n FROM public.${ident(name)}`)).rows[0].n);
  return counts;
}

// ---------------------------------------------------------------------------

async function inReadOnly(client, action) {
  await client.query("BEGIN READ ONLY");
  try { return await action(); } finally { await client.query("ROLLBACK"); }
}

async function migrate(dst) {
  const { runDatabaseMigrations } = require(path.join(ROOT, "db-migrations.js"));
  await dst.query("BEGIN");
  try {
    await runDatabaseMigrations(dst);
    await dst.query("COMMIT");
  } catch (error) {
    await dst.query("ROLLBACK");
    throw error;
  }
}

function report(title, result) {
  for (const note of result.notes) log(`  · ${note}`);
  for (const problem of result.problems) log(`  ✗ ${problem}`);
  log(`${result.ok ? "OK " : "ÉCHEC"} — ${title}`);
  return result.ok;
}

async function rehearse() {
  const url = String(process.env.REHEARSAL_SOURCE_URL || "").trim();
  if (!url) throw new Error("REHEARSAL_SOURCE_URL manquant.");
  if (process.env.REHEARSAL_COPY_CONFIRMED !== "oui") throw new Error("REHEARSAL_COPY_CONFIRMED=oui manquant.");
  if (String(process.env.DATABASE_URL || "").trim()) {
    throw new Error("Ce service a une DATABASE_URL : retire-la. La répétition ne doit jamais migrer une vraie base.");
  }

  state.phase = "lecture de la source (lecture seule)";
  log("1/5 Lecture de la source en lecture seule…");
  const src = await openSource(url);
  let schema, sourceSnap, sourceCounts, copied;
  const dst = await openTarget();
  try {
    schema = await readSchema(src);
    log(`    ${schema.tables.length} tables, ${schema.functions.length} fonctions, ${schema.triggers.length} déclencheurs.`);
    if (schema.unsupported.views || schema.unsupported.types) {
      log(`    ⚠ objets non recopiés : ${schema.unsupported.views} vue(s), ${schema.unsupported.types} type(s).`);
    }
    sourceSnap = await collect(src);
    sourceCounts = await tableCounts(src, schema.tables.map(t => t.name));

    state.phase = "création de la copie";
    log("2/5 Création de la copie en mémoire…");
    await createTables(dst, schema);
    copied = await copyData(src, dst, schema);
    await finishSchema(dst, schema);
  } finally {
    await src.close();
    log("    Connexion à la source fermée.");
  }

  let ok = true;
  state.phase = "vérification de la copie";
  log("3/5 Vérification de la copie…");
  const copyCounts = await tableCounts(dst, schema.tables.map(t => t.name));
  const countErrors = Object.keys(sourceCounts).filter(name => sourceCounts[name] !== copyCounts[name] || sourceCounts[name] !== copied[name]);
  for (const name of countErrors) log(`  ✗ ${name} : source ${sourceCounts[name]}, copie ${copyCounts[name]}`);
  log(`    ${Object.values(copyCounts).reduce((a, b) => a + b, 0)} lignes recopiées dans ${Object.keys(copyCounts).length} tables.`);
  ok = countErrors.length === 0 && ok;
  const copySnap = await inReadOnly(dst, () => collect(dst));
  ok = report("copie identique à la source", compare(sourceSnap, copySnap)) && ok;

  state.phase = "migrations (1re exécution)";
  log("4/5 Migrations du lot B, C, D sur la copie (1re exécution)…");
  let t = Date.now();
  await migrate(dst);
  log(`    ${Date.now() - t} ms`);
  const afterSnap = await inReadOnly(dst, () => collect(dst));
  ok = report("migrations : aucune donnée de joueur modifiée, cohérence vérifiée", compare(copySnap, afterSnap)) && ok;

  state.phase = "migrations (2e exécution)";
  log("5/5 Migrations rejouées (2e exécution)…");
  t = Date.now();
  await migrate(dst);
  log(`    ${Date.now() - t} ms`);
  const againSnap = await inReadOnly(dst, () => collect(dst));
  ok = report("2e exécution : aucun changement, aucun doublon", compare(afterSnap, againSnap)) && ok;

  for (const [name, value] of Object.entries(againSnap.integrity)) log(`    contrôle ${name} : ${value}`);
  await dst.close();
  state.ok = ok;
  state.phase = "terminé";
  log(ok
    ? "RÉPÉTITION OK : copie fidèle, données des joueurs identiques, migrations rejouables sans doublon. La production n'a pas été modifiée."
    : "RÉPÉTITION EN ÉCHEC : ne pas migrer la production. La production n'a pas été modifiée.");
  log("Tu peux maintenant supprimer ce service temporaire.");
  return ok;
}

function servePage() {
  const port = Number(process.env.PORT) || 0;
  if (!port) return null;
  const server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end([
      "Répétition des migrations P'tit Bac (service temporaire)",
      `État : ${state.phase}${state.ok === null ? "" : state.ok ? " — OK" : " — ÉCHEC"}`,
      "",
      ...state.lines
    ].join("\n"));
  });
  server.listen(port);
  return server;
}

if (require.main === module) {
  servePage();
  rehearse().catch(error => {
    state.ok = false;
    state.phase = "erreur";
    log("ERREUR : " + (error?.message || error));
    log("La production n'a pas été modifiée.");
  }).finally(() => {
    // Sans page à servir (lancement manuel), on s'arrête.
    if (!process.env.PORT) process.exit(state.ok ? 0 : 1);
  });
}

module.exports = { rehearse, readSchema, READ_ONLY_SQL };

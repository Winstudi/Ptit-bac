"use strict";
// Client PostgreSQL minimal (protocole simple), RÉSERVÉ AUX TESTS sur une base
// locale jetable (socket Unix). Il remplace le module « pg » dans les tests
// d'intégration quand celui-ci n'est pas installé. Jamais utilisé en production.
const net = require("net");
const { EventEmitter } = require("events");

const SOCKET = process.env.PTITBAC_TEST_PG_SOCKET || "";
const USER = process.env.PTITBAC_TEST_PG_USER || "postgres";
const DB = process.env.PTITBAC_TEST_PG_DB || "";

function literal(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "bigint") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (v instanceof Date) return quote(v.toISOString());
  if (Buffer.isBuffer(v)) return `'\\x${v.toString("hex")}'`;
  if (Array.isArray(v)) return quote("{" + v.map(x => x === null ? "NULL" : '"' + String(x).replace(/["\\]/g, m => "\\" + m) + '"').join(",") + "}");
  if (typeof v === "object") return quote(JSON.stringify(v));
  return quote(String(v));
}
function quote(s) { return "'" + s.replace(/'/g, "''") + "'"; }
function bind(text, params) {
  if (!params || !params.length) return text;
  // Remplace $n hors chaînes littérales.
  let out = "", i = 0, inStr = false;
  while (i < text.length) {
    const c = text[i];
    if (c === "'") { inStr = !inStr; out += c; i++; continue; }
    if (!inStr && c === "$" && /\d/.test(text[i + 1] || "")) {
      let j = i + 1; while (/\d/.test(text[j] || "")) j++;
      out += literal(params[Number(text.slice(i + 1, j)) - 1]); i = j; continue;
    }
    out += c; i++;
  }
  return out;
}
function parseArray(s) {
  if (s === "{}") return [];
  const body = s.slice(1, -1), out = []; let cur = "", q = false, i = 0, quoted = false;
  for (; i < body.length; i++) {
    const c = body[i];
    if (q) { if (c === "\\") { cur += body[++i]; } else if (c === '"') q = false; else cur += c; continue; }
    if (c === '"') { q = true; quoted = true; continue; }
    if (c === ",") { out.push(!quoted && cur === "NULL" ? null : cur); cur = ""; quoted = false; continue; }
    cur += c;
  }
  out.push(!quoted && cur === "NULL" ? null : cur);
  return out;
}
function parse(oid, s) {
  if (s === null) return null;
  switch (oid) {
    case 16: return s === "t";
    case 21: case 23: case 26: return parseInt(s, 10);
    case 700: case 701: return parseFloat(s);
    case 114: case 3802: return JSON.parse(s);
    case 1114: case 1184: return new Date(s.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
    case 1000: return parseArray(s).map(x => x === "t");
    case 1005: case 1007: return parseArray(s).map(x => x === null ? null : parseInt(x, 10));
    case 1009: case 1015: case 2951: return parseArray(s);
    default: return s;
  }
}

class Conn {
  constructor(db = DB) { this.db = db; this.buf = Buffer.alloc(0); this.queue = []; this.cur = null; this.ready = false; this.waiters = []; }
  open() {
    return new Promise((resolve, reject) => {
      const sock = this.sock = net.createConnection(SOCKET);
      sock.on("error", reject);
      sock.on("connect", () => {
        const params = Buffer.from(`user\0${USER}\0database\0${this.db}\0client_encoding\0UTF8\0\0`);
        const head = Buffer.alloc(8); head.writeInt32BE(8 + params.length, 0); head.writeInt32BE(196608, 4);
        sock.write(Buffer.concat([head, params]));
      });
      this.onReady = () => { this.ready = true; resolve(this); };
      sock.on("data", d => this.data(d));
    });
  }
  data(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 5) {
      const type = String.fromCharCode(this.buf[0]); const len = this.buf.readInt32BE(1);
      if (this.buf.length < 1 + len) break;
      const body = this.buf.subarray(5, 1 + len); this.buf = this.buf.subarray(1 + len);
      this.msg(type, body);
    }
  }
  msg(type, b) {
    const q = this.cur;
    if (type === "Z") { if (!this.ready) return this.onReady(); this.cur = null; if (q) { q.err ? q.reject(q.err) : q.resolve(q.result()); } this.next(); return; }
    if (!q) return;
    if (type === "T") {
      const n = b.readInt16BE(0); let o = 2; q.fields = [];
      for (let i = 0; i < n; i++) { const e = b.indexOf(0, o); const name = b.toString("utf8", o, e); o = e + 1; const oid = b.readInt32BE(o + 6); o += 18; q.fields.push({ name, dataTypeID: oid }); }
      q.rows = [];
    } else if (type === "D") {
      const n = b.readInt16BE(0); let o = 2; const row = {};
      for (let i = 0; i < n; i++) { const l = b.readInt32BE(o); o += 4; const s = l < 0 ? null : b.toString("utf8", o, o + l); if (l > 0) o += l; row[q.fields[i].name] = parse(q.fields[i].dataTypeID, s); }
      q.rows.push(row);
    } else if (type === "C") {
      const tag = b.toString("utf8", 0, b.length - 1); const m = tag.match(/(\d+)$/); q.rowCount = m ? Number(m[1]) : 0; q.command = tag.split(" ")[0];
      q.last = { rows: q.rows || [], rowCount: q.rowCount, command: q.command, fields: q.fields || [] }; q.rows = null; q.fields = null;
    } else if (type === "E") {
      const f = {}; let o = 0; while (o < b.length && b[o] !== 0) { const k = String.fromCharCode(b[o]); const e = b.indexOf(0, o + 1); f[k] = b.toString("utf8", o + 1, e); o = e + 1; }
      const err = new Error(f.M); err.code = f.C; err.detail = f.D; err.constraint = f.n; q.err = q.err || err;
    }
  }
  query(text, params) {
    return new Promise((resolve, reject) => {
      const sql = bind(String(text), params);
      const q = { sql, resolve, reject, result() { return this.last || { rows: [], rowCount: 0, command: "", fields: [] }; } };
      this.queue.push(q); if (!this.cur) this.next();
    });
  }
  next() {
    if (this.cur || !this.queue.length) return;
    this.cur = this.queue.shift();
    const s = Buffer.from(this.cur.sql + "\0"); const h = Buffer.alloc(5); h.write("Q", 0); h.writeInt32BE(4 + s.length, 1);
    this.sock.write(Buffer.concat([h, s]));
  }
  close() { try { const t = Buffer.alloc(5); t.write("X", 0); t.writeInt32BE(4, 1); this.sock.end(t); } catch {} }
}

class Pool extends EventEmitter {
  constructor(config = {}) {
    super(); this.idle = []; this.all = []; this.waiting = []; this.max = 10; this.totalCount = 0;
    // Adresse « postgres://…@pgtest/<base> » : base choisie explicitement (tests à deux bases).
    this.db = DB;
    try { const u = new URL(String(config.connectionString || "")); if (u.hostname === "pgtest") this.db = u.pathname.slice(1); } catch {}
  }
  async acquire() {
    if (this.idle.length) return this.idle.pop();
    if (this.all.length < this.max) { const c = new Conn(this.db); this.all.push(c); this.totalCount = this.all.length; return c.open(); }
    return new Promise(r => this.waiting.push(r));
  }
  releaseConn(c) { const w = this.waiting.shift(); if (w) w(c); else this.idle.push(c); }
  async query(text, params, cb) {
    if (typeof text === "object" && text.text) { params = text.values; text = text.text; }
    const c = await this.acquire();
    try { return await c.query(text, params); } finally { this.releaseConn(c); }
  }
  async connect() {
    const c = await this.acquire(); let released = false;
    return { query: (t, p) => (typeof t === "object" && t.text ? c.query(t.text, t.values) : c.query(t, p)),
      release: () => { if (!released) { released = true; this.releaseConn(c); } } };
  }
  async end() { for (const c of this.all) c.close(); this.all = []; this.idle = []; }
}
module.exports = { Pool, types: { setTypeParser() {} } };

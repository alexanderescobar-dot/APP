import express from "express";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { fileURLToPath } from "url";
import {
  footballProjection,
  nbaProjection,
  computeEloFromMatches,
  evaluateFootballMatch,
  evaluateNbaMatch,
  aggregateEvaluations,
  impliedProbability,
  removeVig,
  normalCdf,
  playerStatProjection,
  calibrationBins,
  confidenceLabel,
  round
} from "./engine.js";
import { footballOddsFor } from "./odds.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const AF_KEY = process.env.API_FOOTBALL_KEY;
const FD_BASE = "https://api.football-data.org/v4";
const AF_BASE = "https://v3.football.api-sports.io";
const AF_LIGAPRO_ID = 242;
const AF_SEASON = Number(process.env.API_FOOTBALL_SEASON) || 2024;
const AF_LIGAPRO_SEASON = AF_SEASON;

const cache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Registro de competiciones servidas por API-Football.
 * El plan Free solo permite temporadas 2022-2024, por eso cada liga declara
 * su temporada. Se puede ampliar o sobreescribir desde .env con
 * API_FOOTBALL_LEAGUES='[{"code":"LIGAMX","id":262,"name":"Liga MX","area":"Mexico","season":2024}]'
 * sin tocar el código.
 */
const AF_LEAGUE_DEFAULTS = {
  LIGAPRO:  { id: AF_LIGAPRO_ID, name: "LigaPro Serie A", area: "Ecuador", season: AF_SEASON },
  LIGAMX:   { id: 262,  name: "Liga MX", area: "Mexico", season: AF_SEASON },
  MLS:      { id: 253,  name: "Major League Soccer", area: "USA", season: AF_SEASON },
  ARG:      { id: 128,  name: "Liga Profesional Argentina", area: "Argentina", season: AF_SEASON },
  BRA:      { id: 71,   name: "Brasileirão Serie A", area: "Brasil", season: AF_SEASON },
  CHI:      { id: 265,  name: "Primera División de Chile", area: "Chile", season: AF_SEASON },
  COL:      { id: 239,  name: "Liga BetPlay (Colombia)", area: "Colombia", season: AF_SEASON },
  PER:      { id: 281,  name: "Liga 1 Perú", area: "Perú", season: AF_SEASON },
  URU:      { id: 268,  name: "Primera División de Uruguay", area: "Uruguay", season: AF_SEASON },
  PAR:      { id: 250,  name: "Primera División de Paraguay", area: "Paraguay", season: AF_SEASON },
  SAUDI:    { id: 307,  name: "Saudi Pro League", area: "Arabia Saudita", season: AF_SEASON },
  J1:       { id: 98,   name: "J1 League (Japón)", area: "Japón", season: AF_SEASON },
  KLEAGUE:  { id: 292,  name: "K League 1 (Corea)", area: "Corea del Sur", season: AF_SEASON },
  ALEAGUE:  { id: 188,  name: "A-League (Australia)", area: "Australia", season: AF_SEASON },
  TUR:      { id: 203,  name: "Süper Lig (Turquía)", area: "Turquía", season: AF_SEASON },
  BEL:      { id: 144,  name: "Jupiler Pro League (Bélgica)", area: "Bélgica", season: AF_SEASON },
  SCO:      { id: 179,  name: "Scottish Premiership", area: "Escocia", season: AF_SEASON },
  AUT:      { id: 218,  name: "Bundesliga (Austria)", area: "Austria", season: AF_SEASON },
  SUI:      { id: 207,  name: "Super League (Suiza)", area: "Suiza", season: AF_SEASON },
  DEN:      { id: 119,  name: "Superliga (Dinamarca)", area: "Dinamarca", season: AF_SEASON },
  NOR:      { id: 103,  name: "Eliteserien (Noruega)", area: "Noruega", season: AF_SEASON },
  SWE:      { id: 113,  name: "Allsvenskan (Suecia)", area: "Suecia", season: AF_SEASON },
  POL:      { id: 106,  name: "Ekstraklasa (Polonia)", area: "Polonia", season: AF_SEASON },
  CZE:      { id: 345,  name: "Czech Liga (Rep. Checa)", area: "República Checa", season: AF_SEASON },
  CRO:      { id: 210,  name: "HNL (Croacia)", area: "Croacia", season: AF_SEASON },
  SRB:      { id: 286,  name: "Super Liga (Serbia)", area: "Serbia", season: AF_SEASON },
  ROU:      { id: 283,  name: "Liga I (Rumania)", area: "Rumania", season: AF_SEASON },
  GRE:      { id: 197,  name: "Super League 1 (Grecia)", area: "Grecia", season: AF_SEASON },
  EGY:      { id: 233,  name: "Premier League (Egipto)", area: "Egipto", season: AF_SEASON },
  MAR:      { id: 200,  name: "Botola Pro (Marruecos)", area: "Marruecos", season: AF_SEASON },
  RSA:      { id: 288,  name: "Premier Soccer League (Sudáfrica)", area: "Sudáfrica", season: AF_SEASON },
  CHN:      { id: 169,  name: "Super League (China)", area: "China", season: AF_SEASON },
  IND:      { id: 323,  name: "Indian Super League", area: "India", season: AF_SEASON },
  IDN:      { id: 274,  name: "Liga 1 (Indonesia)", area: "Indonesia", season: AF_SEASON },
  THA:      { id: 296,  name: "Thai League 1", area: "Tailandia", season: AF_SEASON },
  VIE:      { id: 340,  name: "V.League 1 (Vietnam)", area: "Vietnam", season: AF_SEASON },
  UAE:      { id: 301,  name: "UAE Pro League", area: "Emiratos Árabes", season: AF_SEASON },
  QAT:      { id: 305,  name: "Qatar Stars League", area: "Catar", season: AF_SEASON }
};
function buildAfLeagues() {
  const out = {};
  for (const [code, base] of Object.entries(AF_LEAGUE_DEFAULTS)) {
    out[code] = { code, ...base };
  }
  const raw = process.env.API_FOOTBALL_LEAGUES;
  if (raw) {
    try {
      const extra = JSON.parse(raw);
      if (Array.isArray(extra)) {
        for (const item of extra) {
          if (!item || !item.code || !item.id) continue;
          out[String(item.code)] = {
            code: String(item.code),
            id: Number(item.id),
            name: item.name || String(item.code),
            area: item.area || "",
            season: Number(item.season) || AF_SEASON
          };
        }
      }
    } catch (_) { /* configuración inválida: se usa el registro por defecto */ }
  }
  return out;
}
const AF_LEAGUES = buildAfLeagues();
function getAfLeague(code) { return AF_LEAGUES[code] || null; }

const DATA_DIR = path.join(__dirname, "data");
const AF_CACHE_DIR = path.join(DATA_DIR, "af-cache");
const AF_FIXTURES_DIR = path.join(DATA_DIR, "af-fixtures");
const AF_QUOTA_FILE = path.join(DATA_DIR, "af-quota.json");
const AF_ACCESS_FILE = path.join(DATA_DIR, "af-access.json");
try { fs.mkdirSync(AF_CACHE_DIR, { recursive: true }); } catch (_) { /* sin permisos de escritura */ }
try { fs.mkdirSync(AF_FIXTURES_DIR, { recursive: true }); } catch (_) { /* sin permisos de escritura */ }

function todayKey() { return new Date().toISOString().slice(0, 10); }
function loadAfQuota() {
  try {
    const raw = fs.readFileSync(AF_QUOTA_FILE, "utf8").replace(/^\uFEFF/, "");
    const saved = JSON.parse(raw);
    if (saved && saved.date === todayKey()) return saved;
  } catch (_) { /* sin archivo previo */ }
  return { date: todayKey(), used: 0, limit: 100, remaining: null, exhausted: false, updatedAt: null };
}
let afQuota = loadAfQuota();
function saveAfQuota() {
  try { fs.writeFileSync(AF_QUOTA_FILE, JSON.stringify(afQuota, null, 2)); } catch (_) { /* solo lectura */ }
}
function syncAfQuotaDay() {
  if (afQuota.date !== todayKey()) {
    afQuota = { date: todayKey(), used: 0, limit: afQuota.limit || 100, remaining: null, exhausted: false, updatedAt: null };
    saveAfQuota();
  }
}
function afQuotaSnapshot() {
  syncAfQuotaDay();
  const access = afAccessSnapshot();
  return {
    date: afQuota.date, used: afQuota.used, limit: afQuota.limit,
    remaining: afQuota.remaining, exhausted: afQuota.exhausted, updatedAt: afQuota.updatedAt,
    accessBlocked: access.blocked, accessReason: access.reason,
    accessUntil: access.until, accessAt: access.at
  };
}
function afQuotaError(message) {
  const err = new Error(message || "Cuota diaria de API-Football agotada. El resto de la aplicación sigue funcionando; vuelve a intentar mañana.");
  err.code = "AF_QUOTA";
  err.status = 503;
  err.quota = afQuotaSnapshot();
  return err;
}
function isAfQuotaError(e) { return Boolean(e && e.code === "AF_QUOTA"); }

// Bloqueo de acceso (cuenta suspendida, clave inválida, etc.). Se guarda en
// disco para no golpear la API en cada petición mientras el usuario revisa su
// panel. Las respuestas en caché se siguen sirviendo con normalidad.
const AF_ACCESS_COOLDOWN_MS = 30 * 60 * 1000;
function loadAfAccess() {
  try {
    const raw = JSON.parse(fs.readFileSync(AF_ACCESS_FILE, "utf8").replace(/^\uFEFF/, ""));
    if (raw && raw.blocked && Number(raw.until) > Date.now()) return raw;
  } catch (_) { /* sin bloqueo previo */ }
  return { blocked: false, reason: null, until: 0, at: null };
}
let afAccess = loadAfAccess();
function saveAfAccess() {
  try { fs.writeFileSync(AF_ACCESS_FILE, JSON.stringify(afAccess, null, 2)); } catch (_) { /* solo lectura */ }
}
function afAccessSnapshot() {
  if (afAccess.blocked && Number(afAccess.until) <= Date.now()) {
    afAccess = { blocked: false, reason: null, until: 0, at: afAccess.at || null };
    saveAfAccess();
  }
  return {
    blocked: !!afAccess.blocked, reason: afAccess.reason || null,
    until: afAccess.until || 0, at: afAccess.at || null
  };
}
function blockAfAccess(reason) {
  afAccess = {
    blocked: true,
    reason: String(reason || "API-Football bloqueó el acceso a la cuenta."),
    until: Date.now() + AF_ACCESS_COOLDOWN_MS,
    at: new Date().toISOString()
  };
  saveAfAccess();
}
function afAccessError(message) {
  const reason = message || afAccess.reason || "API-Football bloqueó el acceso a la cuenta.";
  const err = new Error(`${reason} Revisa https://dashboard.api-football.com. Las ligas de API-Football quedan pausadas; football-data.org y NBA siguen funcionando.`);
  err.code = "AF_ACCESS";
  err.status = 503;
  err.details = { access: reason };
  err.quota = afQuotaSnapshot();
  return err;
}
function isAfAccessError(e) { return Boolean(e && e.code === "AF_ACCESS"); }

function afCacheTtl(pathname) {
  if (/^\/fixtures\?id=/.test(pathname)) return 3 * DAY_MS;
  if (/^\/fixtures\?date=/.test(pathname)) {
    const date = new URLSearchParams(pathname.split("?")[1] || "").get("date");
    if (date === todayKey()) return 10 * 60 * 1000;
    if (date && date > todayKey()) return 30 * 60 * 1000;
    return 30 * DAY_MS;
  }
  if (/^\/fixtures\?/.test(pathname) && /season=/.test(pathname) && !/(from|to)=/.test(pathname)) return 7 * DAY_MS;
  if (/^\/fixtures\?/.test(pathname)) return 12 * 60 * 60 * 1000;
  if (/^\/status/.test(pathname)) return 10 * 60 * 1000;
  return 60 * 60 * 1000;
}
function afCachePath(pathname) {
  const hash = crypto.createHash("sha1").update(pathname).digest("hex");
  return path.join(AF_CACHE_DIR, `${hash}.json`);
}
function readAfDiskCache(pathname) {
  try {
    const raw = JSON.parse(fs.readFileSync(afCachePath(pathname), "utf8"));
    if (raw && raw.expires > Date.now()) return raw.data;
  } catch (_) { /* sin caché en disco */ }
  return null;
}
function writeAfDiskCache(pathname, data, ttl) {
  try {
    fs.writeFileSync(afCachePath(pathname), JSON.stringify({ savedAt: Date.now(), expires: Date.now() + ttl, data }));
  } catch (_) { /* sin permisos de escritura */ }
}

const COMP_DEFAULTS = {
  PL:  { shots: 13.5, corners: 5.2, yellow: 1.8, red: 0.08 },
  PD:  { shots: 12.5, corners: 4.8, yellow: 2.3, red: 0.12 },
  SA:  { shots: 13.0, corners: 5.0, yellow: 2.1, red: 0.10 },
  BL1: { shots: 14.0, corners: 5.3, yellow: 1.9, red: 0.09 },
  FL1: { shots: 12.8, corners: 4.9, yellow: 1.9, red: 0.11 },
  DED: { shots: 14.5, corners: 5.5, yellow: 1.7, red: 0.08 },
  PPL: { shots: 12.5, corners: 4.7, yellow: 2.4, red: 0.13 },
  ELC: { shots: 12.5, corners: 5.1, yellow: 1.9, red: 0.09 },
  BSA: { shots: 12.0, corners: 4.8, yellow: 2.3, red: 0.12 },
  CL:  { shots: 13.5, corners: 5.0, yellow: 1.9, red: 0.09 },
  EC:  { shots: 12.0, corners: 4.8, yellow: 2.0, red: 0.10 },
  WC:  { shots: 12.5, corners: 4.9, yellow: 1.8, red: 0.09 },
  LIGAPRO: { shots: 12.2, corners: 4.9, yellow: 2.4, red: 0.12 },
  DEFAULT: { shots: 12.8, corners: 5.0, yellow: 2.0, red: 0.10 }
};
function getDefaults(compCode) { return COMP_DEFAULTS[compCode] || COMP_DEFAULTS.DEFAULT; }

function getCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) { cache.delete(key); return null; }
  return hit.value;
}
function setCache(key, value) { cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS }); }

const FD_RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fd(pathname) {
  const key = `fd:${pathname}`;
  const cached = getCache(key);
  if (cached) return cached;
  let lastError = null;
  // Un fallo transitorio de football-data.org no debe cambiar el resultado de
  // un backtesting: sin reintento, el contexto de temporada se perdía y la
  // muestra se reducía en silencio. Se reintenta solo lo que puede mejorar.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${FD_BASE}${pathname}`, { headers: { "X-Auth-Token": TOKEN } });
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
      if (!res.ok) {
        const err = new Error(data.message || data.error || `football-data.org ${res.status}`);
        err.status = res.status;
        err.details = data;
        if (!FD_RETRY_STATUS.has(res.status)) throw err;
        lastError = err;
      } else {
        setCache(key, data);
        return data;
      }
    } catch (e) {
      lastError = e;
      if (e.status && !FD_RETRY_STATUS.has(e.status)) throw e;
    }
    if (attempt < 2) await wait(700 * (attempt + 1));
  }
  throw lastError || new Error("football-data.org no respondió");
}

const afInflight = new Map();

async function af(pathname) {
  const key = `af:${pathname}`;
  syncAfQuotaDay();
  const cached = getCache(key);
  if (cached) return cached;
  const disk = readAfDiskCache(pathname);
  if (disk) {
    const ttl = Math.min(afCacheTtl(pathname), CACHE_TTL_MS);
    cache.set(key, { value: disk, expires: Date.now() + ttl });
    return disk;
  }
  if (afInflight.has(key)) return afInflight.get(key);
  // Cortacircuitos: si la cuota diaria ya se agotó, no se vuelve a llamar a la
  // API. Las competiciones de football-data.org y NBA no se ven afectadas.
  if (afQuota.exhausted || (afQuota.remaining != null && afQuota.remaining <= 0)) {
    afQuota.exhausted = true;
    saveAfQuota();
    throw afQuotaError();
  }
  const access = afAccessSnapshot();
  if (access.blocked) throw afAccessError(access.reason);

  const request = (async () => {
    const res = await fetch(`${AF_BASE}${pathname}`, { headers: { "x-apisports-key": AF_KEY } });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }

    const remainingHeader = Number(res.headers.get("x-ratelimit-requests-remaining"));
    const limitHeader = Number(res.headers.get("x-ratelimit-requests-limit"));
    if (Number.isFinite(limitHeader) && limitHeader > 0) afQuota.limit = limitHeader;
    if (Number.isFinite(remainingHeader) && res.headers.get("x-ratelimit-requests-remaining") != null) {
      afQuota.remaining = remainingHeader;
      afQuota.used = Math.max(0, afQuota.limit - remainingHeader);
      afQuota.exhausted = remainingHeader <= 0;
    } else {
      afQuota.used += 1;
    }
    afQuota.updatedAt = new Date().toISOString();
    saveAfQuota();

    if (!res.ok) {
      const err = new Error(data.message || `api-football ${res.status}`);
      err.status = res.status;
      err.details = data;
      throw err;
    }
    if (data.errors && (Array.isArray(data.errors) ? data.errors.length : Object.keys(data.errors).length)) {
      const msg = typeof data.errors === "object" && !Array.isArray(data.errors)
        ? Object.values(data.errors).join("; ")
        : JSON.stringify(data.errors);
      const accessMsg = typeof data.errors === "object" && !Array.isArray(data.errors)
        ? (data.errors.access || data.errors.token || data.errors.key || data.errors.account)
        : null;
      if (accessMsg && /suspend|banned|disabled|invalid|not valid|account|access/i.test(String(accessMsg))) {
        blockAfAccess(String(accessMsg));
        throw afAccessError(String(accessMsg));
      }
      if (/request|limit|quota|rate|too many/i.test(msg)) {
        afQuota.exhausted = true;
        saveAfQuota();
        throw afQuotaError(msg || undefined);
      }
      const err = new Error(msg || "Error API-Football");
      err.status = 502;
      err.details = data.errors;
      throw err;
    }
    if (afAccess.blocked) {
      afAccess = { blocked: false, reason: null, until: 0, at: afAccess.at || null };
      saveAfAccess();
    }
    const ttl = afCacheTtl(pathname);
    cache.set(key, { value: data, expires: Date.now() + Math.min(ttl, CACHE_TTL_MS) });
    writeAfDiskCache(pathname, data, ttl);
    return data;
  })();

  afInflight.set(key, request);
  try { return await request; } finally { afInflight.delete(key); }
}

async function afSeasonFixtures(league) {
  return af(`/fixtures?league=${league.id}&season=${league.season}`);
}

function shiftDateKey(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + Number(days || 0));
  return d.toISOString().slice(0, 10);
}
function afDateFile(date) { return path.join(AF_FIXTURES_DIR, `${date}.json`); }
function readAfDateSnapshot(date) {
  try {
    const raw = JSON.parse(fs.readFileSync(afDateFile(date), "utf8"));
    if (raw && raw.data && Array.isArray(raw.data.response)) return raw;
  } catch (_) { /* sin instantánea para esa fecha */ }
  return null;
}
function writeAfDateSnapshot(date, data) {
  try {
    fs.writeFileSync(afDateFile(date), JSON.stringify({ savedAt: Date.now(), date, data }, null, 2));
  } catch (_) { /* sin permisos de escritura */ }
}
function afDateSnapshotFresh(snap, date) {
  if (!snap) return false;
  if (date < todayKey()) return true;
  const age = Date.now() - Number(snap.savedAt || 0);
  return age < (date === todayKey() ? 10 * 60 * 1000 : 30 * 60 * 1000);
}
async function afFixturesOnDate(date) {
  const snap = readAfDateSnapshot(date);
  if (snap && afDateSnapshotFresh(snap, date)) return snap.data;
  try {
    const data = await af(`/fixtures?date=${encodeURIComponent(date)}`);
    writeAfDateSnapshot(date, data);
    return data;
  } catch (e) {
    if (snap) return snap.data; // se usa la copia local aunque esté vencida
    throw e;
  }
}
async function afDateFixturesForLeague(league, dates) {
  const out = [];
  const seen = new Set();
  const errors = [];
  for (const date of dates) {
    try {
      const data = await afFixturesOnDate(date);
      for (const f of data.response || []) {
        if (Number(f.league?.id) !== Number(league.id)) continue;
        const id = String(f.fixture?.id || "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(f);
      }
    } catch (e) {
      errors.push(e);
    }
  }
  return { fixtures: out, errors };
}
async function afFindFixture(matchId, league) {
  const wanted = String(matchId);
  for (const date of [todayKey(), shiftDateKey(-1), shiftDateKey(1)]) {
    const snap = readAfDateSnapshot(date);
    if (!snap) continue;
    const found = (snap.data.response || []).find(x => String(x.fixture?.id) === wanted);
    if (found) return found;
  }
  try {
    const seasonData = await afSeasonFixtures(league);
    const found = (seasonData.response || []).find(x => String(x.fixture?.id) === wanted);
    if (found) return found;
  } catch (e) {
    if (isAfAccessError(e)) throw e;
  }
  const fx = await af(`/fixtures?id=${encodeURIComponent(matchId)}`);
  return fx.response?.[0] || null;
}
async function afSeasonHistory(league, beforeDate) {
  const data = await afSeasonFixtures(league);
  const before = new Date(beforeDate);
  return sortByDate((data.response || [])
    .filter(afFinished)
    .map(canonicalAF)
    .filter(g => !Number.isFinite(before.getTime()) || new Date(g.date) < before));
}
function afHistoryMatch(f, league) {
  return {
    id: f.fixture?.id, utcDate: f.fixture?.date, status: "FINISHED",
    competition: { name: league.name, code: league.code, season: league.season },
    homeTeam: { id: f.teams?.home?.id, name: f.teams?.home?.name, crest: f.teams?.home?.logo },
    awayTeam: { id: f.teams?.away?.id, name: f.teams?.away?.name, crest: f.teams?.away?.logo },
    score: { home: f.goals?.home, away: f.goals?.away }
  };
}

app.use(express.static(__dirname));
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  next();
});
app.use(express.json({ limit: "12mb" }));

app.get("/api/health", (req, res) => {
  const hasOpenAI = !!process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== "PEGA_AQUI_TU_KEY_OPENAI";
  const hasGemini = !!process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== "PEGA_AQUI_TU_KEY_GEMINI";
  res.json({
    ok: true,
    hasFDToken: !!TOKEN && TOKEN !== "PEGA_AQUI_TU_TOKEN",
    hasAFKey: !!AF_KEY && AF_KEY !== "PEGA_AQUI_TU_KEY",
    hasOpenAI,
    hasGemini,
    aiProvider: hasGemini ? "gemini" : hasOpenAI ? "openai" : null,
    afQuota: afQuotaSnapshot(),
    afLeagues: Object.values(AF_LEAGUES).map(l => ({ code: l.code, name: l.name, area: l.area, season: l.season }))
  });
});

app.get("/api/af/quota", (req, res) => {
  res.json({ quota: afQuotaSnapshot(), leagues: Object.values(AF_LEAGUES).map(l => ({ code: l.code, name: l.name, area: l.area, season: l.season })) });
});
app.post("/api/af/reset", (req, res) => {
  afAccess = { blocked: false, reason: null, until: 0, at: new Date().toISOString() };
  saveAfAccess();
  res.json({ ok: true, quota: afQuotaSnapshot() });
});

function ensureFD(res) {
  if (!TOKEN || TOKEN === "PEGA_AQUI_TU_TOKEN") { res.status(500).json({ error: "Falta FOOTBALL_DATA_TOKEN en .env" }); return false; }
  return true;
}
function ensureAF(res) {
  if (!AF_KEY || AF_KEY === "PEGA_AQUI_TU_KEY") { res.status(500).json({ error: "Falta API_FOOTBALL_KEY en .env para las ligas de API-Football" }); return false; }
  return true;
}

app.get("/api/competitions", async (req, res) => {
  const result = [];
  // football-data.org y API-Football se resuelven por separado: un fallo en una
  // fuente no debe ocultar las competiciones de la otra.
  if (TOKEN && TOKEN !== "PEGA_AQUI_TU_TOKEN") {
    try {
      const data = await fd("/competitions");
      const allowed = new Set(["TIER_ONE"]);
      for (const c of (data.competitions || [])) {
        if (allowed.has(c.plan) && (c.type === "LEAGUE" || c.type === "CUP")) {
          result.push({ id: String(c.code || c.id), name: c.name, code: c.code, area: c.area?.name, emblem: c.emblem, source: "fd" });
        }
      }
    } catch (_) { /* se mantienen las competiciones de API-Football */ }
  }
  if (AF_KEY && AF_KEY !== "PEGA_AQUI_TU_KEY") {
    for (const league of Object.values(AF_LEAGUES)) {
      result.push({
        id: league.code,
        code: league.code,
        name: league.name,
        area: league.area,
        emblem: null,
        source: "af",
        season: league.season
      });
    }
  }
  res.json({ competitions: result, afQuota: afQuotaSnapshot() });
});

function toDateStr(d) { return d.toISOString().slice(0,10); }

app.get("/api/matches", async (req, res) => {
  try {
    const { competition, status = "SCHEDULED", days = "14" } = req.query;
    if (!competition) return res.status(400).json({ error: "competition requerida" });
    const d = Math.max(1, Math.min(30, parseInt(days, 10) || 14));

    if (competition === "LIGAPRO") {
      if (!ensureAF(res)) return;
      const today = new Date();
      const from = toDateStr(today);
      const toDate = new Date(today); toDate.setDate(toDate.getDate() + d);
      const to = toDateStr(toDate);
      const data = await af(`/fixtures?league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&from=${from}&to=${to}`);
      const wanted = new Set(["NS", "TBD", "1H", "2H", "HT", "ET", "P", "LIVE"]);
      const matches = (data.response || [])
        .filter(f => status === "SCHEDULED" ? ["NS","TBD"].includes(f.fixture?.status?.short) : wanted.has(f.fixture?.status?.short))
        .map(f => ({
          id: f.fixture.id,
          utcDate: f.fixture.date,
          status: f.fixture.status?.short === "NS" || f.fixture.status?.short === "TBD" ? "SCHEDULED" : f.fixture.status?.short,
          matchday: f.league?.round,
          competition: { name: "LigaPro Serie A", code: "LIGAPRO", id: AF_LIGAPRO_ID },
          homeTeam: { id: f.teams?.home?.id, name: f.teams?.home?.name, shortName: f.teams?.home?.name, crest: f.teams?.home?.logo },
          awayTeam: { id: f.teams?.away?.id, name: f.teams?.away?.name, shortName: f.teams?.away?.name, crest: f.teams?.away?.logo }
        }));
      return res.json({ matches });
    }

    const afLeague = getAfLeague(competition);
    if (afLeague) {
      if (!ensureAF(res)) return;
      // Primero se intenta la ventana de fechas reales (hoy/ayer/mañana). El
      // plan Free permite consultar /fixtures?date=... aunque no permita
      // season=2026. Una sola consulta por fecha sirve para todas las ligas.
      const windowDates = status === "SCHEDULED"
        ? [todayKey(), shiftDateKey(1)]
        : [shiftDateKey(-1), todayKey()];
      let dateFixtures = [];
      let dateWarning = null;
      try {
        const dateResult = await afDateFixturesForLeague(afLeague, windowDates);
        dateFixtures = dateResult.fixtures;
        const dateError = dateResult.errors.find(e => isAfAccessError(e) || isAfQuotaError(e));
        if (dateError) dateWarning = dateError.message;
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) dateWarning = e.message;
        else throw e;
      }
      const dateMatches = status === "SCHEDULED"
        ? dateFixtures.filter(f => ["NS", "TBD", "1H", "2H", "HT", "ET", "P", "LIVE"].includes(f.fixture?.status?.short))
        : dateFixtures.filter(afFinished);
      if (dateMatches.length) {
        const matches = dateMatches
          .sort((a, b) => new Date(a.fixture.date) - new Date(b.fixture.date))
          .map(f => ({
            id: f.fixture.id,
            utcDate: f.fixture.date,
            status: ["NS", "TBD"].includes(f.fixture.status?.short) ? "SCHEDULED" : f.fixture.status?.short,
            matchday: f.league?.round,
            competition: { name: afLeague.name, code: afLeague.code, id: afLeague.id, season: afLeague.season },
            homeTeam: { id: f.teams?.home?.id, name: f.teams?.home?.name, shortName: f.teams?.home?.name, crest: f.teams?.home?.logo },
            awayTeam: { id: f.teams?.away?.id, name: f.teams?.away?.name, shortName: f.teams?.away?.name, crest: f.teams?.away?.logo },
            score: { home: f.goals?.home, away: f.goals?.away }
          }));
        return res.json({
          matches, source: "API-Football", season: afLeague.season,
          mode: status === "SCHEDULED" ? "upcoming" : "today",
          quota: afQuotaSnapshot(),
          warning: dateWarning || undefined,
          note: status === "SCHEDULED"
            ? `Partidos reales de hoy y mañana en ${afLeague.name} (API-Football, plan Free).`
            : `Partidos ya jugados en las últimas 48 h en ${afLeague.name} (API-Football, plan Free).`
        });
      }
      // Si no hay partidos en la ventana real, se usa la temporada declarada
      // en el registro (normalmente 2024), que puede estar en caché.
      try {
        const data = await afSeasonFixtures(afLeague);
        const fixtures = (data.response || []).filter(f => f.fixture?.id != null);
        const wanted = new Set(["NS", "TBD", "1H", "2H", "HT", "ET", "P", "LIVE", "FT", "AET", "PEN"]);
        let mode = "scheduled";
        let list = status === "SCHEDULED"
          ? fixtures.filter(f => ["NS", "TBD"].includes(f.fixture?.status?.short) && new Date(f.fixture.date) >= new Date())
          : fixtures.filter(f => wanted.has(f.fixture?.status?.short));
        if (status === "SCHEDULED" && !list.length) {
          // El plan Free no tiene la temporada en curso. En vez de dejar la
          // pantalla vacía, se ofrecen los últimos partidos de la temporada
          // disponible para poder analizarlos.
          list = fixtures.filter(afFinished)
            .sort((a, b) => new Date(b.fixture.date) - new Date(a.fixture.date))
            .slice(0, 20);
          mode = "recent";
        }
        if (status !== "SCHEDULED") mode = "finished";
        const matches = list.map(f => ({
          id: f.fixture.id,
          utcDate: f.fixture.date,
          status: ["NS", "TBD"].includes(f.fixture.status?.short) ? "SCHEDULED" : f.fixture.status?.short,
          matchday: f.league?.round,
          competition: { name: afLeague.name, code: afLeague.code, id: afLeague.id, season: afLeague.season },
          homeTeam: { id: f.teams?.home?.id, name: f.teams?.home?.name, shortName: f.teams?.home?.name, crest: f.teams?.home?.logo },
          awayTeam: { id: f.teams?.away?.id, name: f.teams?.away?.name, shortName: f.teams?.away?.name, crest: f.teams?.away?.logo },
          score: { home: f.goals?.home, away: f.goals?.away }
        }));
        return res.json({
          matches, source: "API-Football", season: afLeague.season, mode,
          quota: afQuotaSnapshot(),
          warning: dateWarning || undefined,
          note: mode === "recent"
            ? `El plan Free de API-Football no incluye la temporada en curso. Se muestran los últimos partidos jugados de ${afLeague.season}.`
            : `Temporada ${afLeague.season} de API-Football (plan Free).`
        });
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) {
          return res.json({
            matches: [], source: "API-Football", season: afLeague.season,
            warning: e.message, quota: afQuotaSnapshot()
          });
        }
        throw e;
      }
    }

    if (!ensureFD(res)) return;
    const today = new Date();
    const from = toDateStr(today);
    const toDate = new Date(today); toDate.setDate(toDate.getDate() + d);
    const to = toDateStr(toDate);
    const data = await fd(`/competitions/${encodeURIComponent(competition)}/matches?status=${encodeURIComponent(status)}&dateFrom=${from}&dateTo=${to}`);
    const matches = (data.matches || []).map(m => ({
      id: m.id, utcDate: m.utcDate, status: m.status, matchday: m.matchday,
      competition: { name: m.competition?.name, code: m.competition?.code, id: m.competition?.id },
      homeTeam: { id: m.homeTeam?.id, name: m.homeTeam?.name, shortName: m.homeTeam?.shortName, crest: m.homeTeam?.crest },
      awayTeam: { id: m.awayTeam?.id, name: m.awayTeam?.name, shortName: m.awayTeam?.shortName, crest: m.awayTeam?.crest }
    }));
    res.json({ matches });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

app.get("/api/history/matches", async (req, res) => {
  try {
    const { competition = "PL", days = "7" } = req.query;
    const n = clampB(parseInt(days, 10) || 7, 1, 120);

    if (competition === "NBA") {
      const events = await espnEvents(1, 0);
      const since = new Date(); since.setDate(since.getDate() - n);
      const matches = events
        .filter(e => e.completed && e.scoreHome != null && e.scoreAway != null && new Date(e.date) >= since)
        .sort((a, b) => new Date(b.date) - new Date(a.date))
        .map(e => ({
          id: e.id, utcDate: e.date, status: "FINISHED",
          competition: { name: "NBA", code: "NBA" },
          homeTeam: { id: e.home.id, name: e.home.name, logo: e.home.logo },
          awayTeam: { id: e.away.id, name: e.away.name, logo: e.away.logo },
          score: { home: e.scoreHome, away: e.scoreAway }
        }));
      return res.json({ matches, source: "ESPN" });
    }

    if (competition === "LIGAPRO") {
      if (!ensureAF(res)) return;
      const to = new Date("2024-12-31T23:59:59Z");
      const from = new Date(to); from.setDate(from.getDate() - n);
      const data = await af(`/fixtures?league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&from=${toDateStr(from)}&to=${toDateStr(to)}`);
      const matches = (data.response || [])
        .filter(f => ["FT", "AET", "PEN"].includes(f.fixture?.status?.short))
        .sort((a, b) => new Date(b.fixture?.date) - new Date(a.fixture?.date))
        .map(f => ({
          id: f.fixture?.id, utcDate: f.fixture?.date, status: "FINISHED",
          competition: { name: "LigaPro Serie A", code: "LIGAPRO" },
          homeTeam: { id: f.teams?.home?.id, name: f.teams?.home?.name, crest: f.teams?.home?.logo },
          awayTeam: { id: f.teams?.away?.id, name: f.teams?.away?.name, crest: f.teams?.away?.logo },
          score: { home: f.goals?.home, away: f.goals?.away }
        }))
        .filter(m => m.score.home != null && m.score.away != null);
      return res.json({ matches, source: "API-Football 2024", note: "LigaPro usa temporada 2024 por el plan gratis." });
    }

    const afLeague = getAfLeague(competition);
    if (afLeague) {
      if (!ensureAF(res)) return;
      let dateWarning = null;
      // Partidos jugados en las últimas 48 h (hoy/ayer) tomados de la ventana
      // real de fechas. Permite verificar resultados recientes aunque la
      // temporada 2026 esté bloqueada en el plan Free.
      try {
        const dateResult = await afDateFixturesForLeague(afLeague, [shiftDateKey(-1), todayKey()]);
        const dateError = dateResult.errors.find(e => isAfAccessError(e) || isAfQuotaError(e));
        if (dateError) dateWarning = dateError.message;
        const recent = dateResult.fixtures
          .filter(afFinished)
          .sort((a, b) => new Date(b.fixture?.date) - new Date(a.fixture?.date))
          .slice(0, n)
          .map(f => afHistoryMatch(f, afLeague))
          .filter(m => m.score.home != null && m.score.away != null);
        if (recent.length) {
          return res.json({
            matches: recent, source: "API-Football", season: afLeague.season, mode: "today",
            quota: afQuotaSnapshot(), warning: dateWarning || undefined,
            note: `Partidos jugados en las últimas 48 h en ${afLeague.name}. Puedes verificar cada uno con el análisis reconstruido.`
          });
        }
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) dateWarning = e.message;
        else throw e;
      }
      try {
        const data = await afSeasonFixtures(afLeague);
        const matches = (data.response || [])
          .filter(afFinished)
          .sort((a, b) => new Date(b.fixture?.date) - new Date(a.fixture?.date))
          .slice(0, n)
          .map(f => afHistoryMatch(f, afLeague))
          .filter(m => m.score.home != null && m.score.away != null);
        return res.json({
          matches, source: "API-Football", season: afLeague.season, quota: afQuotaSnapshot(),
          warning: dateWarning || undefined,
          note: `Últimos ${matches.length} partidos jugados de la temporada ${afLeague.season} (plan Free de API-Football).`
        });
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) {
          return res.json({
            matches: [], source: "API-Football", season: afLeague.season,
            warning: e.message, quota: afQuotaSnapshot()
          });
        }
        throw e;
      }
    }

    if (!ensureFD(res)) return;
    const to = new Date();
    const from = new Date(to); from.setDate(from.getDate() - n);
    const data = await fd(`/competitions/${encodeURIComponent(competition)}/matches?status=FINISHED&dateFrom=${toDateStr(from)}&dateTo=${toDateStr(to)}`);
    const matches = (data.matches || [])
      .filter(m => m.score?.fullTime?.home != null && m.score?.fullTime?.away != null)
      .sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))
      .map(m => ({
        id: m.id, utcDate: m.utcDate, status: "FINISHED", matchday: m.matchday,
        competition: { name: m.competition?.name, code: m.competition?.code, id: m.competition?.id },
        homeTeam: { id: m.homeTeam?.id, name: m.homeTeam?.name, shortName: m.homeTeam?.shortName, crest: m.homeTeam?.crest },
        awayTeam: { id: m.awayTeam?.id, name: m.awayTeam?.name, shortName: m.awayTeam?.shortName, crest: m.awayTeam?.crest },
        score: { home: m.score.fullTime.home, away: m.score.fullTime.away }
      }));
    res.json({ matches, source: "football-data.org" });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

function parseFormRatio(formStr) {
  const parts = String(formStr || "").toUpperCase().replace(/,/g, " ").split(/\s+/)
    .filter(p => ["G", "W", "E", "D", "P", "L"].indexOf(p) !== -1).slice(0, 5);
  let points = 0;
  for (const p of parts) {
    if (p === "G" || p === "W") points += 3;
    else if (p === "E" || p === "D") points += 1;
  }
  const max = parts.length * 3;
  return max ? points / max : 0;
}

function fdFinished(m) {
  return ["FINISHED", "AWARDED"].includes(m.status) &&
    m.score?.fullTime?.home != null && m.score?.fullTime?.away != null;
}

function afFinished(f) {
  return ["FT", "AET", "PEN"].includes(f.fixture?.status?.short) &&
    f.goals?.home != null && f.goals?.away != null;
}

function canonicalFD(m) {
  return {
    date: m.utcDate,
    homeId: m.homeTeam?.id,
    awayId: m.awayTeam?.id,
    homeName: m.homeTeam?.name || m.homeTeam?.shortName,
    awayName: m.awayTeam?.name || m.awayTeam?.shortName,
    homeScore: m.score?.fullTime?.home,
    awayScore: m.score?.fullTime?.away
  };
}

function canonicalAF(f) {
  return {
    date: f.fixture?.date,
    homeId: f.teams?.home?.id,
    awayId: f.teams?.away?.id,
    homeName: f.teams?.home?.name,
    awayName: f.teams?.away?.name,
    homeScore: f.goals?.home,
    awayScore: f.goals?.away
  };
}

function sortByDate(games) {
  return [...(games || [])].sort((a, b) => new Date(a.date) - new Date(b.date));
}

function teamWindow(teamId, games) {
  let played = 0, wins = 0, draws = 0, losses = 0, gf = 0, ga = 0;
  const form = [];
  for (const g of games) {
    const isHome = String(g.homeId) === String(teamId);
    const gFor = isHome ? g.homeScore : g.awayScore;
    const gAgainst = isHome ? g.awayScore : g.homeScore;
    if (gFor == null || gAgainst == null) continue;
    played++; gf += gFor; ga += gAgainst;
    if (gFor > gAgainst) { wins++; form.push("G"); }
    else if (gFor < gAgainst) { losses++; form.push("P"); }
    else { draws++; form.push("E"); }
  }
  return { played, wins, draws, losses, gf, ga, form: form.join("-") || "N/A" };
}

/**
 * Construye las ventanas ponderadas que consume el motor central:
 * temporada completa, últimos 10, últimos 5 y rendimiento en la condición del partido.
 */
function buildTeamStats(teamId, games, teamName, venueRole) {
  const ordered = sortByDate((games || []).filter(g => g.homeScore != null && g.awayScore != null));
  const season = teamWindow(teamId, ordered);
  const last10 = teamWindow(teamId, ordered.slice(-10));
  const last5 = teamWindow(teamId, ordered.slice(-5));
  const role = venueRole === "away" ? "away" : "home";
  const venueGames = ordered.filter(g => String(role === "away" ? g.awayId : g.homeId) === String(teamId));
  const venue = teamWindow(teamId, venueGames);
  const base = last5;
  return {
    name: teamName,
    played: base.played,
    wins: base.wins,
    draws: base.draws,
    losses: base.losses,
    gf: base.gf,
    ga: base.ga,
    avgGF: base.played ? base.gf / base.played : 0,
    avgGA: base.played ? base.ga / base.played : 0,
    winPct: base.played ? base.wins / base.played * 100 : 0,
    drawPct: base.played ? base.draws / base.played * 100 : 0,
    lossPct: base.played ? base.losses / base.played * 100 : 0,
    form: base.form,
    formRatio: parseFormRatio(base.form),
    windows: { season, last10, last5, [role]: venue },
    venueRole: role,
    venueGames: venue.played,
    sourceMatches: season.played,
    matchDates: { from: ordered[0]?.date || null, to: ordered[ordered.length - 1]?.date || null }
  };
}

// Prior genérico de fútbol. Se usa para estabilizar las tasas de la competición
// cuando todavía hay pocos partidos (inicio de temporada o muestras pequeñas).
const FOOTBALL_PRIOR = {
  avgHomeGoals: 1.45,
  avgAwayGoals: 1.15,
  drawRate: 0.26,
  homeWinRate: 0.45,
  awayWinRate: 0.29,
  bttsRate: 0.50,
  over25Rate: 0.52
};
const LEAGUE_PRIOR_MATCHES = 15;

function shrunkRate(count, n, prior, k = LEAGUE_PRIOR_MATCHES) {
  return (Number(count) + Number(prior) * k) / (n + k);
}

function leagueBaseline(games) {
  let n = 0, homeGoals = 0, awayGoals = 0, draws = 0, homeWins = 0, awayWins = 0, btts = 0, over25 = 0;
  for (const g of games || []) {
    if (g.homeScore == null || g.awayScore == null) continue;
    n++;
    homeGoals += g.homeScore;
    awayGoals += g.awayScore;
    if (g.homeScore === g.awayScore) draws++;
    else if (g.homeScore > g.awayScore) homeWins++;
    else awayWins++;
    if (g.homeScore >= 1 && g.awayScore >= 1) btts++;
    if (g.homeScore + g.awayScore >= 3) over25++;
  }
  const k = LEAGUE_PRIOR_MATCHES;
  return {
    matches: n,
    avgHomeGoals: shrunkRate(homeGoals, n, FOOTBALL_PRIOR.avgHomeGoals, k),
    avgAwayGoals: shrunkRate(awayGoals, n, FOOTBALL_PRIOR.avgAwayGoals, k),
    drawRate: shrunkRate(draws, n, FOOTBALL_PRIOR.drawRate, k),
    homeWinRate: shrunkRate(homeWins, n, FOOTBALL_PRIOR.homeWinRate, k),
    awayWinRate: shrunkRate(awayWins, n, FOOTBALL_PRIOR.awayWinRate, k),
    bttsRate: shrunkRate(btts, n, FOOTBALL_PRIOR.bttsRate, k),
    over25Rate: shrunkRate(over25, n, FOOTBALL_PRIOR.over25Rate, k),
    eloHomeAdvantage: 60
  };
}

function eloFromGames(games) {
  const { ratings } = computeEloFromMatches(
    (games || []).map(g => ({
      homeId: g.homeId,
      awayId: g.awayId,
      homeScore: g.homeScore,
      awayScore: g.awayScore,
      date: g.date
    })),
    { k: 20, homeAdvantage: 60, base: 1500 }
  );
  return ratings;
}

function applyCounts(team, defaults) {
  const d = defaults || {};
  const yellow = Number(team.counts?.yellow ?? d.yellow ?? 2.0);
  const red = Number(team.counts?.red ?? d.red ?? 0.1);
  return {
    ...team,
    counts: {
      shots: Number(team.counts?.shots ?? d.shots ?? 12.8),
      corners: Number(team.counts?.corners ?? d.corners ?? 5.0),
      yellow,
      red,
      cards: Number(team.counts?.cards ?? (yellow + red)),
      shotsDispersion: team.counts?.shotsDispersion,
      cornersDispersion: team.counts?.cornersDispersion,
      cardsDispersion: team.counts?.cardsDispersion
    }
  };
}

function emptyOdds() { return {}; }

function attachElo(team, ratings) {
  const rating = ratings?.get(String(team.id));
  return { ...team, elo: Number.isFinite(rating) ? rating : 1500 };
}

function buildFootballAnalysis(a, b, defaults, lines, context = {}) {
  const league = context.league || { avgHomeGoals: 1.45, avgAwayGoals: 1.15, drawRate: 0.26, eloHomeAdvantage: 60 };
  const home = applyCounts(a, defaults);
  const away = applyCounts(b, defaults);
  const projection = footballProjection({
    home,
    away,
    league,
    lines: lines || {},
    odds: context.odds || emptyOdds(),
    options: {
      eloWeight: context.eloWeight ?? 0.45,
      rho: context.rho,
      weights: context.weights,
      venueWeight: context.venueWeight,
      shrinkStrength: context.shrinkStrength,
      calibration: context.calibration,
      bttsCalibration: context.bttsCalibration,
      ouCalibration: context.ouCalibration,
      marketBlend: context.marketBlend
    }
  });
  const p = projection.probabilities;
  const p1x2 = { home: p.home * 100, draw: p.draw * 100, away: p.away * 100 };
  const modelP1x2 = {
    home: projection.modelProbabilities.home * 100,
    draw: projection.modelProbabilities.draw * 100,
    away: projection.modelProbabilities.away * 100
  };
  const goals = {
    lambdaH: projection.expected.homeGoals,
    lambdaA: projection.expected.awayGoals,
    expectedTotal: projection.expected.totalGoals,
    bttsYes: p.bttsYes * 100,
    bttsNo: p.bttsNo * 100,
    over15: p.over15 * 100,
    under15: p.under15 * 100,
    over25: p.over25 * 100,
    under25: p.under25 * 100,
    over35: p.over35 * 100,
    under35: p.under35 * 100
  };
  const counts = {};
  for (const key of ["cards", "shots", "corners"]) {
    const c = projection.counts[key];
    if (!c) continue;
    counts[key] = {
      line: c.line,
      expected: c.expected,
      over: c.over * 100,
      under: c.under * 100,
      model: c.model
    };
  }
  return {
    p1x2,
    modelP1x2,
    market: {
      blended: projection.model.marketBlended,
      weight: projection.model.marketBlend,
      source: context.oddsSource || null,
      bookmaker: context.bookmaker || null
    },
    goals,
    counts,
    expected: {
      homeGoals: projection.expected.homeGoals,
      awayGoals: projection.expected.awayGoals,
      totalGoals: projection.expected.totalGoals,
      cards: projection.expected.cards,
      shots: projection.expected.shots,
      corners: projection.expected.corners
    },
    elo: projection.elo,
    league: projection.league,
    model: projection.model,
    markets: projection.markets,
    valueBets: projection.valueBets,
    highlights: projection.highlights,
    likelyScore: projection.likelyScore,
    warnings: projection.warnings,
    projection,
    names: { home: a.name, away: b.name }
  };
}

function statsFromCanonical(teamId, games, teamName, venueRole) {
  return buildTeamStats(teamId, (games || []).filter(g => g.homeScore != null && g.awayScore != null), teamName, venueRole);
}

app.get("/api/match-analysis", async (req, res) => {
  try {
    const { matchId, competition } = req.query;
    if (!matchId) return res.status(400).json({ error: "matchId requerido" });
    const lines = {
      cards: Number(req.query.cards) || 3.5,
      shots: Number(req.query.shots) || 24.5,
      corners: Number(req.query.corners) || 9.5
    };

    if (competition === "LIGAPRO") {
      if (!ensureAF(res)) return;
      const fx = await af(`/fixtures?id=${encodeURIComponent(matchId)}`);
      const f = fx.response?.[0];
      if (!f) return res.status(404).json({ error: "Partido no encontrado en API-Football" });
      const homeId = f.teams?.home?.id; const awayId = f.teams?.away?.id;
      const homeName = f.teams?.home?.name || "Local"; const awayName = f.teams?.away?.name || "Visitante";
      const seasonData = await af(`/fixtures?league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}`);
      const games = (seasonData.response || []).filter(afFinished).map(canonicalAF);
      const home = statsFromCanonical(homeId, games, homeName, "home");
      const away = statsFromCanonical(awayId, games, awayName, "away");
      const ratings = eloFromGames(games);
      home.elo = ratings.get(String(homeId)) || 1500;
      away.elo = ratings.get(String(awayId)) || 1500;
      const league = leagueBaseline(games);
      const defaults = getDefaults("LIGAPRO");
      const analysis = buildFootballAnalysis(home, away, defaults, lines, { league });
      return res.json({
        match: { id: f.fixture?.id, utcDate: f.fixture?.date, status: f.fixture?.status?.short, venue: f.fixture?.venue?.name, competition: { name: "LigaPro Serie A", code: "LIGAPRO" }, homeTeam: { id: homeId, name: homeName, crest: f.teams?.home?.logo }, awayTeam: { id: awayId, name: awayName, crest: f.teams?.away?.logo } },
        home, away, league, lines,
        analysis,
        projection: analysis.projection,
        estimated: { source: "estimated", competitionCode: "LIGAPRO", note: "Valores estimados por promedio de competición. Editables manualmente.", home: { ...defaults }, away: { ...defaults } }
      });
    }

    const afLeague = getAfLeague(competition);
    if (afLeague) {
      if (!ensureAF(res)) return;
      try {
        const f = await afFindFixture(matchId, afLeague);
        if (!f) return res.status(404).json({ error: "Partido no encontrado en API-Football" });
        const homeId = f.teams?.home?.id; const awayId = f.teams?.away?.id;
        const homeName = f.teams?.home?.name || "Local"; const awayName = f.teams?.away?.name || "Visitante";
        let games = [];
        let historyWarning = null;
        try {
          games = await afSeasonHistory(afLeague, f.fixture?.date || new Date().toISOString());
        } catch (e) {
          if (isAfAccessError(e) || isAfQuotaError(e)) historyWarning = e.message;
          else throw e;
        }
        const home = statsFromCanonical(homeId, games, homeName, "home");
        const away = statsFromCanonical(awayId, games, awayName, "away");
        const ratings = eloFromGames(games);
        home.elo = ratings.get(String(homeId)) || 1500;
        away.elo = ratings.get(String(awayId)) || 1500;
        const league = leagueBaseline(games);
        const defaults = getDefaults(afLeague.code);
        const analysis = buildFootballAnalysis(home, away, defaults, lines, { league });
        const historyNote = games.length
          ? `Historial: ${games.length} partidos de la temporada ${afLeague.season} (última disponible en el plan Free).`
          : "Sin historial previo disponible; se usan los promedios de competición.";
        return res.json({
          match: {
            id: f.fixture?.id, utcDate: f.fixture?.date, status: f.fixture?.status?.short,
            venue: f.fixture?.venue?.name,
            competition: { name: afLeague.name, code: afLeague.code, id: afLeague.id, season: afLeague.season },
            homeTeam: { id: homeId, name: homeName, crest: f.teams?.home?.logo },
            awayTeam: { id: awayId, name: awayName, crest: f.teams?.away?.logo }
          },
          home, away, league, lines,
          analysis,
          projection: analysis.projection,
          source: "API-Football", season: afLeague.season, historySeason: afLeague.season,
          historyMatches: games.length, historyNote, warning: historyWarning || undefined,
          quota: afQuotaSnapshot(),
          estimated: {
            source: "estimated", competitionCode: afLeague.code,
            note: `${historyNote} Valores estimados por promedio de competición; editables manualmente.`,
            home: { ...defaults }, away: { ...defaults }
          }
        });
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) return res.status(e.status || 503).json({ error: e.message, code: e.code, quota: afQuotaSnapshot() });
        throw e;
      }
    }

    if (!ensureFD(res)) return;
    const raw = await fd(`/matches/${encodeURIComponent(matchId)}`);
    const m = raw.match || raw;
    const comp = m.competition?.code || m.competition?.id;
    const homeId = m.homeTeam?.id; const awayId = m.awayTeam?.id;
    const homeName = m.homeTeam?.name || m.homeTeam?.shortName || "Local";
    const awayName = m.awayTeam?.name || m.awayTeam?.shortName || "Visitante";
    if (!comp || !homeId || !awayId) return res.status(404).json({ error: "No se pudo resolver el partido" });

    // Contexto de liga: todos los partidos de la temporada permiten calcular
    // promedios de competición, ventanas temporada/10/5 y Elo real.
    const seasonYear = m.season?.startDate ? new Date(m.season.startDate).getFullYear() : new Date(m.utcDate).getFullYear();
    let games = [];
    try {
      const seasonData = await fd(`/competitions/${encodeURIComponent(comp)}/matches?season=${seasonYear}`);
      games = (seasonData.matches || []).filter(fdFinished).map(canonicalFD);
      // La temporada anterior aporta muestra al Elo y a las ventanas al inicio
      // de temporada. Si la API no la devuelve, se sigue con la actual.
      try {
        const prevData = await fd(`/competitions/${encodeURIComponent(comp)}/matches?season=${seasonYear - 1}`);
        const previous = (prevData.matches || []).filter(fdFinished).map(canonicalFD);
        if (previous.length) games = [...previous, ...games];
      } catch (_) { /* sin temporada anterior */ }
    } catch (_) { /* fallback abajo */ }
    if (games.length < 10) {
      const [homeData, awayData] = await Promise.all([
        fd(`/teams/${homeId}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&limit=50`),
        fd(`/teams/${awayId}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&limit=50`)
      ]);
      const byKey = new Map();
      for (const mm of [...(homeData.matches || []), ...(awayData.matches || [])]) {
        if (fdFinished(mm)) byKey.set(mm.id, canonicalFD(mm));
      }
      games = [...byKey.values()];
    }
    const home = statsFromCanonical(homeId, games, homeName, "home");
    const away = statsFromCanonical(awayId, games, awayName, "away");
    const ratings = eloFromGames(games);
    home.elo = ratings.get(String(homeId)) || 1500;
    away.elo = ratings.get(String(awayId)) || 1500;
    const league = leagueBaseline(games);
    const defaults = getDefaults(m.competition?.code);
    let marketOdds = null;
    try {
      marketOdds = await footballOddsFor({
        competition: m.competition?.code,
        date: m.utcDate,
        homeName,
        awayName
      });
    } catch (_) { /* sin cuotas para ese partido */ }
    const analysis = buildFootballAnalysis(home, away, defaults, lines, {
      league,
      odds: marketOdds || {},
      oddsSource: marketOdds?.source,
      bookmaker: marketOdds?.bookmaker,
      marketBlend: marketOdds ? 0.5 : 0
    });
    res.json({
      match: { id: m.id, utcDate: m.utcDate, status: m.status, venue: m.venue, competition: m.competition, homeTeam: m.homeTeam, awayTeam: m.awayTeam },
      home, away, league, lines,
      odds: marketOdds,
      analysis,
      projection: analysis.projection,
      estimated: { source: "estimated", competitionCode: m.competition?.code || "DEFAULT", note: "Valores estimados por promedio de competición. Editables manualmente.", home: { ...defaults }, away: { ...defaults } }
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

function windowFromStats(t) {
  return {
    played: Number(t.played) || 0,
    wins: Number(t.wins) || 0,
    draws: Number(t.draws) || 0,
    losses: Number(t.losses) || 0,
    gf: Number(t.gf) || 0,
    ga: Number(t.ga) || 0
  };
}

function normalizeTeamPayload(t = {}, role = "home") {
  const base = windowFromStats(t);
  const windows = t.windows || {};
  return {
    ...t,
    windows: {
      season: windows.season || base,
      last10: windows.last10 || base,
      last5: windows.last5 || base,
      [role]: windows[role] || base
    }
  };
}

app.post("/api/calc/football", (req, res) => {
  try {
    const body = req.body || {};
    const home = normalizeTeamPayload(body.home || {}, "home");
    const away = normalizeTeamPayload(body.away || {}, "away");
    const defaults = body.defaults || getDefaults(body.competition || "DEFAULT");
    const lines = {
      cards: Number(body.lines?.cards) || 3.5,
      shots: Number(body.lines?.shots) || 24.5,
      corners: Number(body.lines?.corners) || 9.5
    };
    const analysis = buildFootballAnalysis(home, away, defaults, lines, {
      league: body.league,
      odds: body.odds || {},
      eloWeight: body.options?.eloWeight,
      marketBlend: body.options?.marketBlend
    });
    res.json({ analysis, projection: analysis.projection });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post("/api/calc/nba", (req, res) => {
  try {
    const body = req.body || {};
    const home = normalizeTeamPayload(body.home || {}, "home");
    const away = normalizeTeamPayload(body.away || {}, "away");
    const projection = nbaProjection({
      home,
      away,
      league: body.league || {},
      lines: body.lines || {},
      odds: body.odds || {},
      options: body.options || {}
    });
    res.json({ projection });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const ESPN_BASE = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const NBA_DEFAULTS = { pointsFor: 112, pointsAgainst: 112, threePT: 12.5, steals: 7.5, rebounds: 44.0, assists: 26.0 };

async function espn(pathname) {
  const key = `espn:${pathname}`;
  const cached = getCache(key);
  if (cached) return cached;
  const res = await fetch(`${ESPN_BASE}${pathname}`);
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) { const err = new Error(data.message || `ESPN ${res.status}`); err.status = res.status; throw err; }
  setCache(key, data);
  return data;
}

function yyyymm(d) { return d.toISOString().slice(0, 7).replace("-", ""); }
function addMonths(d, n) { const x = new Date(d); x.setMonth(x.getMonth() + n); return x; }

const ESPN_SOCCER_BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer/all";

async function espnSoccer(pathname) {
  const key = `espn-soccer:${pathname}`;
  const cached = getCache(key);
  if (cached) return cached;
  const res = await fetch(`${ESPN_SOCCER_BASE}${pathname}`);
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) { const err = new Error(data.message || `ESPN soccer ${res.status}`); err.status = res.status; throw err; }
  setCache(key, data);
  return data;
}

function normTeamName(value) {
  const noise = new Set(["ac", "afc", "fc", "cf", "sc", "ss", "as", "cd", "club", "calcio"]);
  return String(value || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/).filter(Boolean).filter(w => !noise.has(w)).join("");
}

function soccerStat(teamBox, names) {
  const list = teamBox?.statistics || [];
  for (const name of names) {
    const s = list.find(x => x.name === name || x.label === name || x.abbreviation === name);
    const raw = s?.displayValue ?? s?.value;
    if (raw != null && raw !== "--") return Number(raw);
  }
  return null;
}

async function espnActualFootballStats(match) {
  try {
    const dateKey = String(match.utcDate || "").slice(0, 10).replace(/-/g, "");
    if (!dateKey) return null;
    const board = await espnSoccer(`/scoreboard?dates=${dateKey}`);
    const homeKey = normTeamName(match.homeTeam?.name);
    const awayKey = normTeamName(match.awayTeam?.name);
    let event = (board.events || []).find(e => {
      const c = e.competitions?.[0] || {};
      const h = c.competitors?.find(x => x.homeAway === "home")?.team?.displayName;
      const a = c.competitors?.find(x => x.homeAway === "away")?.team?.displayName;
      return normTeamName(h) === homeKey && normTeamName(a) === awayKey;
    });
    if (!event) {
      event = (board.events || []).find(e => {
        const k = normTeamName(e.name);
        return homeKey && awayKey && k.indexOf(homeKey) !== -1 && k.indexOf(awayKey) !== -1;
      });
    }
    if (!event) return null;
    const summary = await espnSoccer(`/summary?event=${encodeURIComponent(event.id)}`);
    const teams = summary.boxscore?.teams || [];
    const findTeam = key => teams.find(t => normTeamName(t.team?.displayName || t.team?.shortDisplayName) === key);
    const hb = findTeam(homeKey);
    const ab = findTeam(awayKey);
    if (!hb || !ab) return null;
    const read = tb => ({
      shots: soccerStat(tb, ["totalShots", "shots", "SHOTS"]),
      corners: soccerStat(tb, ["wonCorners", "corners", "Corner Kicks"]),
      yellow: soccerStat(tb, ["yellowCards", "Yellow Cards"]),
      red: soccerStat(tb, ["redCards", "Red Cards"])
    });
    const home = read(hb);
    const away = read(ab);
    const sum = key => (home[key] != null && away[key] != null) ? home[key] + away[key] : null;
    return {
      source: "ESPN",
      eventId: event.id,
      home, away,
      totals: {
        shots: sum("shots"),
        corners: sum("corners"),
        cards: (home.yellow != null && home.red != null && away.yellow != null && away.red != null)
          ? home.yellow + home.red + away.yellow + away.red : null
      }
    };
  } catch (e) {
    return null;
  }
}

function mapEspnEvent(e) {
  const c = e.competitions?.[0] || {};
  const home = c.competitors?.find(x => x.homeAway === "home") || {};
  const away = c.competitors?.find(x => x.homeAway === "away") || {};
  return {
    id: e.id,
    date: e.date,
    name: e.name,
    state: e.status?.type?.state,
    completed: !!e.status?.type?.completed,
    home: { id: home.team?.id, name: home.team?.displayName || home.team?.shortDisplayName || "Local", logo: home.team?.logo },
    away: { id: away.team?.id, name: away.team?.displayName || away.team?.shortDisplayName || "Visitante", logo: away.team?.logo },
    scoreHome: home.score != null ? Number(home.score) : null,
    scoreAway: away.score != null ? Number(away.score) : null
  };
}

async function espnEvents(monthsBack = 1, monthsForward = 1) {
  const now = new Date();
  const months = [];
  for (let i = -monthsBack; i <= monthsForward; i++) months.push(addMonths(now, i));
  const data = await Promise.all(months.map(m => espn(`/scoreboard?dates=${yyyymm(m)}&limit=1000`)));
  const byId = new Map();
  for (const d of data) for (const e of (d.events || [])) byId.set(e.id, mapEspnEvent(e));
  return Array.from(byId.values()).sort((a, b) => new Date(a.date) - new Date(b.date));
}

function boxStat(teamBox, name) {
  const s = (teamBox.statistics || []).find(x => x.name === name || x.label === name || x.abbreviation === name);
  const raw = s?.displayValue ?? s?.value;
  if (raw == null || raw === "--") return null;
  return Number(String(raw).split("-")[0]);
}

function parseMadeStat(raw) {
  const n = Number(String(raw ?? "").split("-")[0]);
  return Number.isFinite(n) ? n : null;
}

function parseBoxPlayers(data) {
  const teams = [];
  for (const team of data.boxscore?.players || []) {
    const block = (team.statistics || [])[0] || {};
    const names = block.names || [];
    const teamId = String(team.team?.id ?? "");
    const teamBox = (data.boxscore?.teams || []).find(x => String(x.team?.id) === teamId);
    const players = (block.athletes || []).map(a => {
      const athlete = a.athlete || {};
      const stats = a.stats || [];
      const value = key => {
        const i = names.indexOf(key);
        if (i < 0 || stats[i] == null || stats[i] === "" || stats[i] === "--") return null;
        const n = Number(stats[i]);
        return Number.isFinite(n) ? n : null;
      };
      const minutes = value("MIN");
      const threeIndex = names.indexOf("3PT");
      const dnp = !!a.didNotPlay || stats.length === 0 || (minutes != null && minutes <= 0);
      return {
        id: athlete.id,
        name: athlete.displayName || athlete.shortName || "Jugador",
        position: athlete.position?.abbreviation || athlete.position?.name || null,
        starter: !!a.starter,
        dnp,
        minutes: minutes ?? 0,
        pts: value("PTS"),
        reb: value("REB"),
        ast: value("AST"),
        threePT: threeIndex >= 0 ? parseMadeStat(stats[threeIndex]) : null,
        stl: value("STL"),
        blk: value("BLK"),
        tov: value("TO")
      };
    });
    teams.push({
      teamId,
      threePT: teamBox ? boxStat(teamBox, "threePointFieldGoalsMade-threePointFieldGoalsAttempted") : null,
      rebounds: teamBox ? boxStat(teamBox, "totalRebounds") : null,
      assists: teamBox ? boxStat(teamBox, "assists") : null,
      steals: teamBox ? boxStat(teamBox, "steals") : null,
      players
    });
  }
  return teams;
}

async function espnBoxDetails(eventId) {
  const data = await espn(`/summary?event=${encodeURIComponent(eventId)}`);
  return { eventId, teams: parseBoxPlayers(data) };
}

let injuriesCache = { ts: 0, map: new Map() };
async function nbaInjuries() {
  if (Date.now() - injuriesCache.ts < 15 * 60 * 1000) return injuriesCache.map;
  const map = new Map();
  try {
    const data = await espn("/injuries");
    for (const team of data.injuries || []) {
      for (const inj of team.injuries || []) {
        const id = inj.athlete?.id;
        if (id == null) continue;
        map.set(String(id), {
          status: inj.status || "Duda",
          comment: inj.shortComment || inj.longComment || ""
        });
      }
    }
    injuriesCache = { ts: Date.now(), map };
  } catch (_) {
    injuriesCache = { ts: Date.now(), map: injuriesCache.map };
  }
  return injuriesCache.map;
}

function collectTeamPlayerLogs(details, games, teamId) {
  const logs = new Map();
  (details || []).forEach((d, i) => {
    const team = (d.teams || []).find(t => String(t.teamId) === String(teamId));
    if (!team) return;
    const date = games[i]?.date || null;
    for (const p of team.players || []) {
      const key = String(p.id);
      if (!logs.has(key)) {
        logs.set(key, {
          id: p.id,
          name: p.name,
          position: p.position,
          teamId: String(teamId),
          games: []
        });
      }
      logs.get(key).games.push({ date, dnp: p.dnp, minutes: p.minutes, pts: p.pts, reb: p.reb, ast: p.ast });
    }
  });
  return logs;
}

function buildPlayerLines(logs, opponent, league, injuries) {
  const out = [];
  const oppFactor = clampB(Number(opponent?.avgPA || 112) / Number(league?.avgPoints || 114), 0.92, 1.08);
  for (const entry of logs.values()) {
    const played = entry.games.filter(g => !g.dnp && (g.minutes == null || g.minutes > 0) &&
      [g.pts, g.reb, g.ast].some(v => v != null));
    if (played.length < 4) continue;
    const recent = played.slice(-10);
    const avgMin = recent.slice(-5).reduce((a, g) => a + (g.minutes || 0), 0) / Math.min(5, recent.length);
    if (avgMin < 15) continue;

    const pts = playerStatProjection({ stat: "PTS", games: recent.map(g => ({ value: g.pts })), factor: oppFactor, sdFloor: 5.5 });
    const reb = playerStatProjection({ stat: "REB", games: recent.map(g => ({ value: g.reb })), sdFloor: 2.2 });
    const ast = playerStatProjection({ stat: "AST", games: recent.map(g => ({ value: g.ast })), sdFloor: 1.8 });
    if (pts.mean == null) continue;

    const injury = injuries?.get(String(entry.id));
    const status = injury?.status || null;
    const available = !/out|suspend|injured reserve/i.test(status || "");
    out.push({
      id: entry.id,
      name: entry.name,
      position: entry.position,
      teamId: entry.teamId,
      status,
      statusNote: injury?.comment || "",
      available,
      games: played.length,
      minutes: round(avgMin, 1),
      pts, reb, ast
    });
  }
  return out.sort((a, b) => (b.pts.mean || 0) - (a.pts.mean || 0)).slice(0, 5);
}

/**
 * Añade al resumen los props de jugador con mayor probabilidad. Se evita
 * mostrar jugadores descartados por lesión y líneas demasiado bajas.
 */
function addPlayerHighlights(projection, players) {
  const labels = { pts: "PTS", reb: "REB", ast: "AST" };
  const minMean = { pts: 8, reb: 3, ast: 2 };
  const props = [];
  for (const side of ["home", "away"]) {
    for (const p of players[side] || []) {
      if (p.available === false) continue;
      for (const key of ["pts", "reb", "ast"]) {
        const s = p[key];
        if (!s || s.over == null || s.line == null) continue;
        if (Number(s.mean) < minMean[key]) continue;
        const probability = Math.max(s.over, s.under) * 100;
        if (probability < 62) continue;
        const over = s.over >= s.under;
        props.push({
          group: "Jugador",
          option: `${p.name} ${over ? "más" : "menos"} de ${s.line} ${labels[key]}`,
          probability: round(probability, 1),
          confidence: confidenceLabel(probability)
        });
      }
    }
  }
  props.sort((a, b) => b.probability - a.probability);
  const merged = [...(projection.highlights || []), ...props.slice(0, 3)];
  projection.highlights = merged.sort((a, b) => b.probability - a.probability).slice(0, 5);
}


function avgOr(values, fallback) {
  const valid = values.filter(v => v != null && !isNaN(v));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : fallback;
}

function nbaWindow(teamId, games) {
  let played = 0, wins = 0, losses = 0, pf = 0, pa = 0;
  for (const g of games) {
    const isHome = String(g.homeId) === String(teamId);
    const ptsFor = isHome ? g.homeScore : g.awayScore;
    const ptsAgainst = isHome ? g.awayScore : g.homeScore;
    if (ptsFor == null || ptsAgainst == null) continue;
    played++; pf += ptsFor; pa += ptsAgainst;
    if (ptsFor > ptsAgainst) wins++; else losses++;
  }
  return {
    played, wins, losses,
    pf,
    pa,
    avgPF: played ? pf / played : null,
    avgPA: played ? pa / played : null
  };
}

function computeEspnTeamStats(teamId, events, teamName, boxes = [], venueRole) {
  const games = sortByDate((events || [])
    .filter(e => e.completed && e.scoreHome != null && e.scoreAway != null &&
      (String(e.home?.id) === String(teamId) || String(e.away?.id) === String(teamId)))
    .map(e => ({
      date: e.date,
      homeId: e.home?.id,
      awayId: e.away?.id,
      homeScore: e.scoreHome,
      awayScore: e.scoreAway
    })));
  const season = nbaWindow(teamId, games);
  const last10 = nbaWindow(teamId, games.slice(-10));
  const last5 = nbaWindow(teamId, games.slice(-5));
  const role = venueRole === "away" ? "away" : "home";
  const venueGames = games.filter(g => String(role === "away" ? g.awayId : g.homeId) === String(teamId));
  const venue = nbaWindow(teamId, venueGames);
  const base = last5;
  const mine = (boxes || []).filter(b => b && String(b.teamId) === String(teamId));
  return {
    name: teamName,
    played: base.played,
    wins: base.wins,
    losses: base.losses,
    draws: 0,
    pf: base.pf,
    pa: base.pa,
    avgPF: base.avgPF ?? NBA_DEFAULTS.pointsFor,
    avgPA: base.avgPA ?? NBA_DEFAULTS.pointsAgainst,
    winPct: base.played ? (base.wins / base.played) * 100 : 50,
    form: base.played ? games.slice(-5).map(g => nbaWindow(teamId, [g]).wins ? "G" : "P").join("-") : "N/A",
    windows: { season, last10, last5, [role]: venue },
    venueRole: role,
    venueGames: venue.played,
    sourceMatches: season.played,
    threePT: avgOr(mine.map(b => b.threePT), NBA_DEFAULTS.threePT),
    steals: avgOr(mine.map(b => b.steals), NBA_DEFAULTS.steals),
    rebounds: avgOr(mine.map(b => b.rebounds), NBA_DEFAULTS.rebounds),
    assists: avgOr(mine.map(b => b.assists), NBA_DEFAULTS.assists),
    statsSource: mine.length ? "real" : "estimated"
  };
}

function nbaLeagueContext(events) {
  const games = (events || []).filter(e => e.completed && e.scoreHome != null && e.scoreAway != null);
  if (!games.length) {
    return { avgPoints: 114, homeCourt: 3.0, marginSd: 11.5, totalSd: 17.0, homeWinRate: 0.55, eloHomeAdvantage: 100, matches: 0 };
  }
  let points = 0, margins = 0, homeDiff = 0, homeWins = 0;
  const marginList = [], totalList = [];
  for (const g of games) {
    const total = g.scoreHome + g.scoreAway;
    const margin = g.scoreHome - g.scoreAway;
    points += total;
    homeDiff += margin;
    margins += margin;
    if (margin > 0) homeWins++;
    marginList.push(margin);
    totalList.push(total);
  }
  const n = games.length;
  const meanMargin = margins / n;
  const sd = list => {
    if (list.length < 2) return 0;
    const m = list.reduce((a, b) => a + b, 0) / list.length;
    return Math.sqrt(list.reduce((a, b) => a + (b - m) ** 2, 0) / (list.length - 1));
  };
  return {
    avgPoints: points / (2 * n),
    homeCourt: homeDiff / n,
    marginSd: sd(marginList) || 11.5,
    totalSd: sd(totalList) || 17.0,
    homeWinRate: homeWins / n,
    eloHomeAdvantage: 100,
    matches: n
  };
}

function nbaEloFromEvents(events) {
  const { ratings } = computeEloFromMatches(
    (events || []).filter(e => e.completed && e.scoreHome != null && e.scoreAway != null)
      .map(e => ({
        homeId: e.home?.id,
        awayId: e.away?.id,
        homeScore: e.scoreHome,
        awayScore: e.scoreAway,
        date: e.date
      })),
    { k: 20, homeAdvantage: 100, base: 1500 }
  );
  return ratings;
}

app.get("/api/nba/games", async (req, res) => {
  try {
    const events = await espnEvents(0, 1);
    const games = events.filter(e => e.state === "pre").map(e => ({
      id: e.id, utcDate: e.date, status: "SCHEDULED",
      competition: { name: "NBA", code: "NBA" },
      homeTeam: { id: e.home.id, name: e.home.name, logo: e.home.logo },
      awayTeam: { id: e.away.id, name: e.away.name, logo: e.away.logo }
    }));
    res.json({ games });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.get("/api/nba/game-analysis", async (req, res) => {
  try {
    const { eventId } = req.query;
    if (!eventId) return res.status(400).json({ error: "eventId requerido" });
    const events = await espnEvents(1, 1);
    const g = events.find(e => String(e.id) === String(eventId));
    if (!g) return res.status(404).json({ error: "Juego NBA no encontrado" });
    const prior = events.filter(e => e.completed && new Date(e.date) < new Date(g.date));
    const priorFor = id => prior.filter(e => String(e.home?.id) === String(id) || String(e.away?.id) === String(id));
    const homePrior = priorFor(g.home.id);
    const awayPrior = priorFor(g.away.id);
    const homeRecent = homePrior.slice(-10);
    const awayRecent = awayPrior.slice(-10);
    const [homeDetails, awayDetails, injuries] = await Promise.all([
      Promise.all(homeRecent.map(e => espnBoxDetails(e.id))),
      Promise.all(awayRecent.map(e => espnBoxDetails(e.id))),
      nbaInjuries()
    ]);
    const boxes = [...homeDetails, ...awayDetails].flatMap(d => d.teams);
    const home = computeEspnTeamStats(g.home.id, homePrior, g.home.name, boxes, "home");
    const away = computeEspnTeamStats(g.away.id, awayPrior, g.away.name, boxes, "away");
    const league = nbaLeagueContext(prior);
    const ratings = nbaEloFromEvents(prior);
    home.elo = ratings.get(String(g.home.id)) || 1500;
    away.elo = ratings.get(String(g.away.id)) || 1500;
    const projection = nbaProjection({ home, away, league, lines: {}, odds: {} });
    const players = {
      home: buildPlayerLines(collectTeamPlayerLogs(homeDetails, homeRecent, g.home.id), away, league, injuries),
      away: buildPlayerLines(collectTeamPlayerLogs(awayDetails, awayRecent, g.away.id), home, league, injuries)
    };
    addPlayerHighlights(projection, players);
    const real = home.statsSource === "real" && away.statsSource === "real";
    res.json({
      game: { id: g.id, utcDate: g.date, status: g.state, competition: { name: "NBA", code: "NBA" }, homeTeam: g.home, awayTeam: g.away },
      home, away, league,
      projection,
      players,
      estimated: {
        source: real ? "real" : "estimated",
        note: real
          ? "Promedios reales de los últimos juegos (ESPN). Las líneas de jugadores usan sus últimos 10 partidos y el estado de lesiones de ESPN."
          : "Algunos stats no estaban disponibles y se usaron promedios NBA. Puedes editarlos manualmente.",
        home: { threePT: home.threePT, steals: home.steals, rebounds: home.rebounds, assists: home.assists },
        away: { threePT: away.threePT, steals: away.steals, rebounds: away.rebounds, assists: away.assists }
      }
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

/**
 * Ejecuta una función asíncrona sobre una lista con un límite de concurrencia.
 * Sirve para proyectar varios juegos sin saturar la API pública de ESPN.
 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

app.get("/api/nba/upcoming-players", async (req, res) => {
  try {
    const limit = clampB(parseInt(req.query.games, 10) || 6, 1, 10);
    const cached = getCache(`nba:upcoming-players:${limit}`);
    if (cached) return res.json(cached);
    // Se mira un mes atrás para que cada equipo tenga historial suficiente
    // (los últimos 10 partidos) antes de proyectar el juego futuro.
    const events = await espnEvents(1, 1);
    const completed = events
      .filter(e => e.completed && e.scoreHome != null && e.scoreAway != null)
      .sort((a, b) => new Date(a.date) - new Date(b.date));
    const upcoming = events.filter(e => e.state === "pre").slice(0, limit);
    if (!upcoming.length) {
      return res.json({ games: [], note: "No hay partidos próximos en el calendario de ESPN." });
    }
    const league = nbaLeagueContext(completed);
    const injuries = await nbaInjuries();
    const games = await mapLimit(upcoming, 2, async g => {
      const priorFor = id => completed.filter(e =>
        String(e.home?.id) === String(id) || String(e.away?.id) === String(id));
      const homePrior = priorFor(g.home.id);
      const awayPrior = priorFor(g.away.id);
      const homeRecent = homePrior.slice(-10);
      const awayRecent = awayPrior.slice(-10);
      const [homeDetails, awayDetails] = await Promise.all([
        Promise.all(homeRecent.map(e => espnBoxDetails(e.id))),
        Promise.all(awayRecent.map(e => espnBoxDetails(e.id)))
      ]);
      const boxes = [...homeDetails, ...awayDetails].flatMap(d => d.teams);
      const home = computeEspnTeamStats(g.home.id, homePrior, g.home.name, boxes, "home");
      const away = computeEspnTeamStats(g.away.id, awayPrior, g.away.name, boxes, "away");
      const homePlayers = buildPlayerLines(
        collectTeamPlayerLogs(homeDetails, homeRecent, g.home.id), away, league, injuries
      );
      const awayPlayers = buildPlayerLines(
        collectTeamPlayerLogs(awayDetails, awayRecent, g.away.id), home, league, injuries
      );
      return {
        id: g.id,
        date: g.date,
        home: { id: g.home.id, name: g.home.name, logo: g.home.logo },
        away: { id: g.away.id, name: g.away.name, logo: g.away.logo },
        players: [
          ...homePlayers.map(p => ({ ...p, team: g.home.name, side: "home" })),
          ...awayPlayers.map(p => ({ ...p, team: g.away.name, side: "away" }))
        ]
      };
    });
    const payload = {
      generatedAt: new Date().toISOString(),
      games,
      note: "Proyecciones calculadas con los últimos 10 partidos de cada jugador y el estado actual de lesiones de ESPN. Las probabilidades son estimaciones del modelo, no cuotas de casa de apuestas ni garantías."
    };
    setCache(`nba:upcoming-players:${limit}`, payload);
    res.json(payload);
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

function clampB(n, min, max) { return Math.max(min, Math.min(max, n)); }

/* ---------- Reconstrucción de un partido ya jugado ---------- */

function makeHRow(group, code, option, probability, actualText, actualCode, pickCode) {
  const n = Number(probability);
  return {
    group, code, option,
    probability: Number.isFinite(n) ? Number(n.toFixed(1)) : null,
    actual: actualText,
    status: actualCode == null ? "unknown" : (code === actualCode ? "hit" : "miss"),
    isTop: pickCode === code
  };
}

function summarizeBacktest(rows, picks, actuals) {
  const groups = Object.keys(picks);
  let checked = 0, correct = 0;
  for (const g of groups) {
    if (actuals[g] == null) continue;
    checked++;
    if (picks[g] === actuals[g]) correct++;
  }
  const hitRows = rows.filter(r => r.status === "hit" && r.probability != null)
    .sort((a, b) => b.probability - a.probability);
  const missRows = rows.filter(r => r.status === "miss" && r.probability != null)
    .sort((a, b) => b.probability - a.probability);
  return {
    checked, correct,
    acc: checked ? Number((correct / checked * 100).toFixed(1)) : 0,
    bestHit: hitRows[0] || null,
    bestMiss: missRows[0] || null
  };
}

function buildFootballRows(analysis, actual, stats) {
  const hg = actual?.home, ag = actual?.away;
  if (hg == null || ag == null) return { rows: [], picks: {}, actuals: {} };
  const p = analysis.p1x2, g = analysis.goals, c = analysis.counts;
  const actual1x2 = hg > ag ? "L" : hg < ag ? "V" : "E";
  const actualBtts = (hg >= 1 && ag >= 1) ? "SI" : "NO";
  const totalGoals = hg + ag;
  const actualO15 = totalGoals > 1 ? "OVER" : "UNDER";
  const actualO25 = totalGoals > 2 ? "OVER" : "UNDER";
  const tot = stats?.totals || {};
  const countActual = key => {
    const cKey = c[key.toLowerCase()];
    return !cKey || tot[key] == null ? null : (tot[key] > cKey.line ? "OVER" : "UNDER");
  };
  const countPick = key => {
    const cKey = c[key.toLowerCase()];
    return !cKey || !Number.isFinite(cKey.over) ? null : (cKey.over >= 50 ? "OVER" : "UNDER");
  };
  const actuals = {
    "1X2": actual1x2, BTTS: actualBtts, O15: actualO15, O25: actualO25,
    CARDS: countActual("cards"), SHOTS: countActual("shots"), CORNERS: countActual("corners")
  };
  const picks = {
    "1X2": p.home >= p.draw && p.home >= p.away ? "L" : p.draw >= p.away ? "E" : "V",
    BTTS: g.bttsYes >= 50 ? "SI" : "NO",
    O15: g.over15 >= 50 ? "OVER" : "UNDER",
    O25: g.over25 >= 50 ? "OVER" : "UNDER",
    CARDS: countPick("cards"),
    SHOTS: countPick("shots"),
    CORNERS: countPick("corners")
  };
  const text = code => code === "L" ? "Ganó local" : code === "V" ? "Ganó visitante" : code === "E" ? "Empate"
    : code === "SI" ? "Sí" : code === "NO" ? "No" : code === "OVER" ? "Más de la línea" : "Menos de la línea";
  const unknown = "Sin dato real";
  const rows = [
    makeHRow("1X2", "L", "Gana " + (analysis.names?.home || "local"), p.home, text(actuals["1X2"]), actuals["1X2"], picks["1X2"]),
    makeHRow("1X2", "E", "Empate", p.draw, text(actuals["1X2"]), actuals["1X2"], picks["1X2"]),
    makeHRow("1X2", "V", "Gana " + (analysis.names?.away || "visitante"), p.away, text(actuals["1X2"]), actuals["1X2"], picks["1X2"]),
    makeHRow("BTTS", "SI", "Ambos marcan: Sí", g.bttsYes, text(actuals.BTTS), actuals.BTTS, picks.BTTS),
    makeHRow("BTTS", "NO", "Ambos marcan: No", g.bttsNo, text(actuals.BTTS), actuals.BTTS, picks.BTTS),
    makeHRow("O15", "OVER", "Más de 1.5 goles", g.over15, actuals.O15 == null ? unknown : text(actuals.O15), actuals.O15, picks.O15),
    makeHRow("O15", "UNDER", "Menos de 1.5 goles", g.under15, actuals.O15 == null ? unknown : text(actuals.O15), actuals.O15, picks.O15),
    makeHRow("O25", "OVER", "Más de 2.5 goles", g.over25, actuals.O25 == null ? unknown : text(actuals.O25), actuals.O25, picks.O25),
    makeHRow("O25", "UNDER", "Menos de 2.5 goles", g.under25, actuals.O25 == null ? unknown : text(actuals.O25), actuals.O25, picks.O25)
  ];
  for (const key of ["CARDS", "SHOTS", "CORNERS"]) {
    const label = key === "CARDS" ? "Tarjetas totales" : key === "SHOTS" ? "Tiros totales" : "Córners totales";
    const cKey = c[key.toLowerCase()];
    if (!cKey || !Number.isFinite(cKey.line)) continue;
    const line = cKey.line;
    const real = tot[key === "CARDS" ? "cards" : key.toLowerCase()];
    const actualText = real == null ? unknown : (real > line ? "Más de " + line + " (" + real + " reales)" : "Menos de " + line + " (" + real + " reales)");
    rows.push(makeHRow(key, "OVER", label + " > " + line, cKey.over, actualText, actuals[key], picks[key]));
    rows.push(makeHRow(key, "UNDER", label + " < " + line, cKey.under, actualText, actuals[key], picks[key]));
  }
  return { rows, picks, actuals };
}

function buildNbaRows(home, away, projection, actualScores) {
  const hg = actualScores?.home, ag = actualScores?.away;
  if (hg == null || ag == null) return { rows: [], picks: {}, actuals: {}, expected: {}, totals: {}, metrics: null };
  const actualWinner = hg > ag ? "HOME" : "AWAY";
  const homeWin = projection.probabilities.homeWin * 100;
  const awayWin = projection.probabilities.awayWin * 100;
  const picks = { WINNER: homeWin >= awayWin ? "HOME" : "AWAY" };
  const actuals = { WINNER: actualWinner };
  const rows = [
    makeHRow("WINNER", "HOME", "Gana " + (home.name || "local"), homeWin, actualWinner === "HOME" ? "Ganó local" : "Ganó visitante", actualWinner, picks.WINNER),
    makeHRow("WINNER", "AWAY", "Gana " + (away.name || "visitante"), awayWin, actualWinner === "HOME" ? "Ganó local" : "Ganó visitante", actualWinner, picks.WINNER)
  ];
  return {
    rows, picks, actuals,
    expected: { PTS: projection.expected.total },
    totals: { PTS: hg + ag },
    metrics: evaluateNbaMatch(projection, actualScores)
  };
}

async function backtestNbaMatch(req, res) {
  const { matchId } = req.query;
  if (!matchId) return res.status(400).json({ error: "matchId requerido" });
  const events = await espnEvents(1, 0);
  const g = events.find(e => String(e.id) === String(matchId));
  if (!g) return res.status(404).json({ error: "Juego NBA no encontrado en el rango cargado" });
  const prior = events.filter(e => e.completed && new Date(e.date) < new Date(g.date));
  const priorFor = id => prior.filter(e => String(e.home?.id) === String(id) || String(e.away?.id) === String(id));
  const home = computeEspnTeamStats(g.home.id, priorFor(g.home.id), g.home.name, [], "home");
  const away = computeEspnTeamStats(g.away.id, priorFor(g.away.id), g.away.name, [], "away");
  const league = nbaLeagueContext(prior);
  const ratings = nbaEloFromEvents(prior);
  home.elo = ratings.get(String(g.home.id)) || 1500;
  away.elo = ratings.get(String(g.away.id)) || 1500;
  const projection = nbaProjection({ home, away, league, lines: {}, odds: {} });
  const built = buildNbaRows(home, away, projection, { home: g.scoreHome, away: g.scoreAway });
  const summary = summarizeBacktest(built.rows, built.picks, built.actuals);
  summary.metrics = aggregateEvaluations([built.metrics]);
  return res.json({
    sport: "nba",
    match: { id: g.id, utcDate: g.date, status: "FINISHED", competition: { name: "NBA", code: "NBA" }, homeTeam: g.home, awayTeam: g.away },
    home, away, league,
    analysis: { model: projection.model, expected: built.expected, picks: built.picks, projection },
    actual: { home: g.scoreHome, away: g.scoreAway, totals: built.totals },
    actualStats: { source: "ESPN" },
    rows: built.rows,
    picks: built.picks,
    metrics: summary.metrics,
    summary,
    note: "Reconstruido solo con juegos anteriores al partido usando el motor central (ventanas 5/10/temporada, local/visitante y Elo)."
  });
}

app.get("/api/backtest/match", async (req, res) => {
  try {
    const sport = req.query.sport || "football";
    if (sport === "nba") return await backtestNbaMatch(req, res);

    const { matchId, competition } = req.query;
    if (!matchId) return res.status(400).json({ error: "matchId requerido" });
    let matchInfo, home, away, compCode, actual;

    const lines = {
      cards: Number(req.query.cards) || 3.5,
      shots: Number(req.query.shots) || 24.5,
      corners: Number(req.query.corners) || 9.5
    };
    let games = [];
    let historyNote = null;
    let historyWarning = null;

    if (competition === "LIGAPRO") {
      if (!ensureAF(res)) return;
      const fx = await af(`/fixtures?id=${encodeURIComponent(matchId)}`);
      const f = fx.response?.[0];
      if (!f) return res.status(404).json({ error: "Partido LigaPro no encontrado" });
      const matchDate = new Date(f.fixture?.date);
      const hid = f.teams?.home?.id, aid = f.teams?.away?.id;
      if (!hid || !aid) return res.status(404).json({ error: "Equipos no resueltos" });
      const seasonData = await af(`/fixtures?league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}`);
      games = (seasonData.response || []).filter(afFinished).map(canonicalAF)
        .filter(g => new Date(g.date) < matchDate);
      home = statsFromCanonical(hid, games, f.teams?.home?.name || "Local", "home");
      away = statsFromCanonical(aid, games, f.teams?.away?.name || "Visitante", "away");
      compCode = "LIGAPRO";
      matchInfo = { id: f.fixture?.id, utcDate: f.fixture?.date, status: "FINISHED", competition: { name: "LigaPro Serie A", code: "LIGAPRO" }, homeTeam: { id: hid, name: f.teams?.home?.name }, awayTeam: { id: aid, name: f.teams?.away?.name } };
      actual = { home: f.goals?.home, away: f.goals?.away };
    } else if (getAfLeague(competition)) {
      const afLeague = getAfLeague(competition);
      if (!ensureAF(res)) return;
      try {
        const f = await afFindFixture(matchId, afLeague);
        if (!f) return res.status(404).json({ error: `Partido de ${afLeague.name} no encontrado` });
        const matchDate = new Date(f.fixture?.date);
        const hid = f.teams?.home?.id, aid = f.teams?.away?.id;
        if (!hid || !aid) return res.status(404).json({ error: "Equipos no resueltos" });
        try {
          games = await afSeasonHistory(afLeague, f.fixture?.date || new Date().toISOString());
        } catch (e) {
          if (isAfAccessError(e) || isAfQuotaError(e)) historyWarning = e.message;
          else throw e;
        }
        home = statsFromCanonical(hid, games, f.teams?.home?.name || "Local", "home");
        away = statsFromCanonical(aid, games, f.teams?.away?.name || "Visitante", "away");
        compCode = afLeague.code;
        matchInfo = {
          id: f.fixture?.id, utcDate: f.fixture?.date, status: "FINISHED",
          competition: { name: afLeague.name, code: afLeague.code, id: afLeague.id, season: afLeague.season },
          homeTeam: { id: hid, name: f.teams?.home?.name },
          awayTeam: { id: aid, name: f.teams?.away?.name }
        };
        actual = { home: f.goals?.home, away: f.goals?.away };
        historyNote = games.length
          ? `Historial: ${games.length} partidos de la temporada ${afLeague.season} (última disponible en el plan Free).`
          : "Sin historial previo disponible; el análisis usa los promedios de competición.";
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) return res.status(e.status || 503).json({ error: e.message, code: e.code, quota: afQuotaSnapshot() });
        throw e;
      }
    } else {
      if (!ensureFD(res)) return;
      const raw = await fd(`/matches/${encodeURIComponent(matchId)}`);
      const m = raw.match || raw;
      const matchDate = new Date(m.utcDate);
      const comp = m.competition?.code || m.competition?.id;
      const hid = m.homeTeam?.id, aid = m.awayTeam?.id;
      if (!comp || !hid || !aid) return res.status(404).json({ error: "No se pudo resolver el partido" });
      const seasonYear = m.season?.startDate ? new Date(m.season.startDate).getFullYear() : matchDate.getFullYear();
      try {
        const seasonData = await fd(`/competitions/${encodeURIComponent(comp)}/matches?season=${seasonYear}`);
        games = (seasonData.matches || []).filter(fdFinished).map(canonicalFD)
          .filter(g => new Date(g.date) < matchDate);
      } catch (_) { games = []; }
      if (games.length < 5) {
        const fromDate = new Date(matchDate); fromDate.setDate(fromDate.getDate() - 365);
        const dateRange = `dateFrom=${toDateStr(fromDate)}&dateTo=${toDateStr(matchDate)}`;
        const [hd, ad] = await Promise.all([
          fd(`/teams/${hid}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&${dateRange}&limit=50`),
          fd(`/teams/${aid}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&${dateRange}&limit=50`)
        ]);
        const byKey = new Map();
        for (const mm of [...(hd.matches || []), ...(ad.matches || [])]) {
          if (fdFinished(mm) && new Date(mm.utcDate) < matchDate) byKey.set(mm.id, canonicalFD(mm));
        }
        games = [...byKey.values()];
      }
      home = statsFromCanonical(hid, games, m.homeTeam?.name || "Local", "home");
      away = statsFromCanonical(aid, games, m.awayTeam?.name || "Visitante", "away");
      compCode = m.competition?.code;
      matchInfo = { id: m.id, utcDate: m.utcDate, status: m.status, competition: m.competition, homeTeam: m.homeTeam, awayTeam: m.awayTeam, venue: m.venue };
      actual = { home: m.score?.fullTime?.home, away: m.score?.fullTime?.away };
    }

    const league = leagueBaseline(games);
    const ratings = eloFromGames(games);
    home.elo = ratings.get(String(matchInfo.homeTeam?.id)) || 1500;
    away.elo = ratings.get(String(matchInfo.awayTeam?.id)) || 1500;

    if (actual.home == null || actual.away == null) return res.status(400).json({ error: "El partido todavía no tiene marcador final" });
    const stats = await espnActualFootballStats(matchInfo);
    let marketOdds = null;
    if (!getAfLeague(compCode)) {
      try {
        marketOdds = await footballOddsFor({
          competition: compCode,
          date: matchInfo.utcDate,
          homeName: matchInfo.homeTeam?.name || "Local",
          awayName: matchInfo.awayTeam?.name || "Visitante"
        });
      } catch (_) { /* sin cuotas para ese partido */ }
    }
    const analysis = buildFootballAnalysis(home, away, getDefaults(compCode), lines, {
      league,
      odds: marketOdds || {},
      oddsSource: marketOdds?.source,
      bookmaker: marketOdds?.bookmaker,
      marketBlend: marketOdds ? 0.5 : 0
    });
    analysis.names = { home: matchInfo.homeTeam?.name, away: matchInfo.awayTeam?.name };
    const built = buildFootballRows(analysis, actual, stats);
    const summary = summarizeBacktest(built.rows, built.picks, built.actuals);
    const evaluation = evaluateFootballMatch(analysis.projection, actual);
    summary.metrics = aggregateEvaluations([evaluation]);
    res.json({
      sport: "football",
      match: matchInfo,
      home, away, league, lines,
      odds: marketOdds,
      analysis,
      actual,
      actualStats: stats,
      rows: built.rows,
      picks: built.picks,
      metrics: summary.metrics,
      summary,
      historyNote,
      warning: historyWarning || undefined,
      note: (historyNote ? historyNote + " " : "") + "Reconstruido solo con partidos anteriores y cuotas pre-partido cuando existen, usando el motor central (ventanas temporada/10/5, local/visitante, Elo y Dixon-Coles). El 1X2 mezcla 50% con la probabilidad justa del mercado."
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

function hitPct(hits, total) { return total ? Number((hits / total * 100).toFixed(1)) : 0; }

function queryNumber(q, key) {
  return q[key] != null && q[key] !== "" && Number.isFinite(Number(q[key])) ? Number(q[key]) : undefined;
}

function footballTuneFromQuery(q) {
  const season = queryNumber(q, "seasonW");
  const last10 = queryNumber(q, "last10W");
  const last5 = queryNumber(q, "last5W");
  return {
    weights: [season, last10, last5].every(v => v != null) ? { season, last10, last5 } : undefined,
    eloWeight: queryNumber(q, "eloW"),
    rho: queryNumber(q, "rho"),
    venueWeight: queryNumber(q, "venueW"),
    shrinkStrength: queryNumber(q, "shrink"),
    calibration: queryNumber(q, "cal"),
    bttsCalibration: queryNumber(q, "bttsCal"),
    ouCalibration: queryNumber(q, "ouCal"),
    marketBlend: queryNumber(q, "marketBlend")
  };
}

function nbaTuneFromQuery(q) {
  const season = queryNumber(q, "seasonW");
  const last10 = queryNumber(q, "last10W");
  const last5 = queryNumber(q, "last5W");
  return {
    weights: [season, last10, last5].every(v => v != null) ? { season, last10, last5 } : undefined,
    eloWeight: queryNumber(q, "eloW"),
    offenseWeight: queryNumber(q, "offW"),
    venueWeight: queryNumber(q, "venueW"),
    calibration: queryNumber(q, "cal"),
    homeCourt: queryNumber(q, "hca"),
    marginSd: queryNumber(q, "marginSd"),
    totalSd: queryNumber(q, "totalSd"),
    totalRegress: queryNumber(q, "totalRegress"),
    marginRegress: queryNumber(q, "marginRegress")
  };
}

app.get("/api/backtest/football", async (req, res) => {
  try {
    const { competition = "PL", days = "60" } = req.query;
    const afLeague = getAfLeague(competition);
    if (afLeague) {
      if (!ensureAF(res)) return;
      try {
        const n = clampB(parseInt(days, 10) || 60, 10, 120);
        const seasonData = await afSeasonFixtures(afLeague);
        const canonical = sortByDate((seasonData.response || []).filter(afFinished).map(canonicalAF));
        const sample = canonical.slice(-n);
        const rows = [];
        const evaluations = [];
        const tune = footballTuneFromQuery(req.query);
        const debug = req.query.debug === "1";
        for (const m of sample) {
          const matchDate = new Date(m.date);
          const prior = canonical.filter(x => new Date(x.date) < matchDate);
          const hs = statsFromCanonical(m.homeId, prior, m.homeName || "Local", "home");
          const as = statsFromCanonical(m.awayId, prior, m.awayName || "Visitante", "away");
          if (!hs.played || !as.played) continue;
          const league = leagueBaseline(prior);
          const ratings = eloFromGames(prior);
          hs.elo = ratings.get(String(m.homeId)) || 1500;
          as.elo = ratings.get(String(m.awayId)) || 1500;
          const analysis = buildFootballAnalysis(hs, as, getDefaults(afLeague.code), { cards: 3.5, shots: 24.5, corners: 9.5 }, {
            league, ...tune, marketBlend: tune.marketBlend ?? 0
          });
          const p = analysis.p1x2;
          const pm = analysis.modelP1x2;
          const g = analysis.goals;
          const pick = p.home >= p.draw && p.home >= p.away ? "L" : p.draw >= p.away ? "E" : "V";
          const pickModel = pm.home >= pm.draw && pm.home >= pm.away ? "L" : pm.draw >= pm.away ? "E" : "V";
          const hg = m.homeScore, ag = m.awayScore;
          const actual = hg > ag ? "L" : hg < ag ? "V" : "E";
          const bttsPred = g.bttsYes >= 50 ? "SI" : "NO";
          const bttsActual = (hg >= 1 && ag >= 1) ? "SI" : "NO";
          const ouPred = g.over25 >= 50 ? "OVER" : "UNDER";
          const ouActual = (hg + ag) >= 3 ? "OVER" : "UNDER";
          evaluations.push(evaluateFootballMatch(analysis.projection, { home: hg, away: ag }));
          rows.push({
            date: m.date,
            match: `${m.homeName || "Local"} vs ${m.awayName || "Visitante"}`,
            score: `${hg}-${ag}`,
            pick, actual, hit1X2: pick === actual,
            pickModel, hit1X2Model: pickModel === actual,
            usedMarket: false,
            probs: { L: Number(p.home.toFixed(2)), E: Number(p.draw.toFixed(2)), V: Number(p.away.toFixed(2)) },
            modelProbs: { L: Number(pm.home.toFixed(2)), E: Number(pm.draw.toFixed(2)), V: Number(pm.away.toFixed(2)) },
            lambdaH: Number(g.lambdaH.toFixed(2)),
            lambdaA: Number(g.lambdaA.toFixed(2)),
            bttsPred, bttsActual, hitBTTS: bttsPred === bttsActual, bttsProb: Number(g.bttsYes.toFixed(1)),
            ouPred, ouActual, hitOU25: ouPred === ouActual, overProb: Number(g.over25.toFixed(1)),
            inputs: debug ? {
              match: `${m.homeName || "Local"} vs ${m.awayName || "Visitante"}`,
              date: m.date,
              probs: { home: p.home, draw: p.draw, away: p.away, bttsYes: g.bttsYes, over25: g.over25 },
              modelProbs: { home: pm.home, draw: pm.draw, away: pm.away },
              home: hs, away: as, league,
              actual: { home: hg, away: ag }
            } : undefined
          });
        }
        const s = {
          total: rows.length,
          withOdds: 0,
          hit1X2: rows.filter(r => r.hit1X2).length,
          acc1X2: hitPct(rows.filter(r => r.hit1X2).length, rows.length),
          hit1X2Model: rows.filter(r => r.hit1X2Model).length,
          acc1X2Model: hitPct(rows.filter(r => r.hit1X2Model).length, rows.length),
          acc1X2WithOdds: 0,
          acc1X2ModelWithOdds: 0,
          hitBTTS: rows.filter(r => r.hitBTTS).length,
          accBTTS: hitPct(rows.filter(r => r.hitBTTS).length, rows.length),
          hitOU25: rows.filter(r => r.hitOU25).length,
          accOU25: hitPct(rows.filter(r => r.hitOU25).length, rows.length)
        };
        s.metrics = aggregateEvaluations(evaluations);
        return res.json({
          competition, from: canonical[0]?.date?.slice(0, 10) || "", to: canonical[canonical.length - 1]?.date?.slice(0, 10) || "",
          summary: s,
          note: `Backtesting de ${afLeague.name} con la temporada ${afLeague.season} de API-Football (plan Free). Sin cuotas de mercado: el 1X2 es solo del modelo.`,
          rows: debug ? rows : rows.slice(-60).reverse(),
          source: "API-Football", season: afLeague.season, quota: afQuotaSnapshot()
        });
      } catch (e) {
        if (isAfAccessError(e) || isAfQuotaError(e)) {
          const access = isAfAccessError(e);
          return res.json({
            competition, from: "", to: "",
            summary: { total: 0, withOdds: 0, hit1X2: 0, acc1X2: 0, hit1X2Model: 0, acc1X2Model: 0, hitBTTS: 0, accBTTS: 0, hitOU25: 0, accOU25: 0 },
            rows: [],
            warning: e.message, quota: afQuotaSnapshot(),
            note: access
              ? "API-Football bloqueó la cuenta. Las ligas con datos en caché siguen funcionando; football-data.org y NBA no se ven afectados."
              : "La cuota diaria de API-Football está agotada. El resto de competiciones y NBA siguen funcionando."
          });
        }
        throw e;
      }
    }
    if (!ensureFD(res)) return;
    const n = clampB(parseInt(days, 10) || 60, 7, 120);
    const to = new Date();
    const from = new Date(to); from.setDate(from.getDate() - n);
    const data = await fd(`/competitions/${encodeURIComponent(competition)}/matches?status=FINISHED&dateFrom=${toDateStr(from)}&dateTo=${toDateStr(to)}`);
    const matches = (data.matches || [])
      .filter(m => m.score?.fullTime?.home != null && m.score?.fullTime?.away != null)
      .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));

    // Contexto ampliado: temporada actual y anterior. Así las ventanas 10/5,
    // el Elo y las tasas base tienen muestra suficiente al inicio de temporada.
    let contextMatches = matches;
    try {
      // Se usa el partido más reciente del rango: si el rango cruza de
      // temporada, la temporada actual y la anterior cubren ambos lados.
      const seasonYear = new Date(matches[matches.length - 1]?.utcDate || Date.now()).getFullYear();
      const seasonData = await fd(`/competitions/${encodeURIComponent(competition)}/matches?season=${seasonYear}`);
      const all = (seasonData.matches || []).filter(m => m.score?.fullTime?.home != null && m.score?.fullTime?.away != null);
      let previous = [];
      try {
        const prevData = await fd(`/competitions/${encodeURIComponent(competition)}/matches?season=${seasonYear - 1}`);
        previous = (prevData.matches || []).filter(m => m.score?.fullTime?.home != null && m.score?.fullTime?.away != null);
      } catch (_) { /* sin temporada anterior */ }
      const combined = [...previous, ...all];
      if (combined.length > matches.length) contextMatches = combined;
      else if (all.length > matches.length) contextMatches = all;
    } catch (_) { /* usa el rango de fechas */ }
    const canonical = contextMatches.map(canonicalFD).sort((a, b) => new Date(a.date) - new Date(b.date));

    const rows = [];
    const evaluations = [];
    const tune = footballTuneFromQuery(req.query);
    const debug = req.query.debug === "1";
    for (const m of matches) {
      const hid = m.homeTeam?.id, aid = m.awayTeam?.id;
      if (!hid || !aid) continue;
      const matchDate = new Date(m.utcDate);
      const prior = canonical.filter(x => new Date(x.date) < matchDate);
      const hs = statsFromCanonical(hid, prior, m.homeTeam?.name || "Local", "home");
      const as = statsFromCanonical(aid, prior, m.awayTeam?.name || "Visitante", "away");
      if (!hs.played || !as.played) continue;
      const league = leagueBaseline(prior);
      const ratings = eloFromGames(prior);
      hs.elo = ratings.get(String(hid)) || 1500;
      as.elo = ratings.get(String(aid)) || 1500;
      let marketOdds = null;
      try {
        marketOdds = await footballOddsFor({
          competition,
          date: m.utcDate,
          homeName: m.homeTeam?.name || "Local",
          awayName: m.awayTeam?.name || "Visitante"
        });
      } catch (_) { /* sin cuotas para ese partido */ }
      const analysis = buildFootballAnalysis(hs, as, getDefaults(competition), { cards: 3.5, shots: 24.5, corners: 9.5 }, {
        league,
        ...tune,
        odds: marketOdds || {},
        oddsSource: marketOdds?.source,
        bookmaker: marketOdds?.bookmaker,
        marketBlend: tune.marketBlend ?? (marketOdds ? 0.5 : 0)
      });
      const p = analysis.p1x2;
      const pm = analysis.modelP1x2;
      const g = analysis.goals;
      const pick = p.home >= p.draw && p.home >= p.away ? "L" : p.draw >= p.away ? "E" : "V";
      const pickModel = pm.home >= pm.draw && pm.home >= pm.away ? "L" : pm.draw >= pm.away ? "E" : "V";
      const hg = m.score.fullTime.home, ag = m.score.fullTime.away;
      const actual = hg > ag ? "L" : hg < ag ? "V" : "E";
      const bttsPred = g.bttsYes >= 50 ? "SI" : "NO";
      const bttsActual = (hg >= 1 && ag >= 1) ? "SI" : "NO";
      const ouPred = g.over25 >= 50 ? "OVER" : "UNDER";
      const ouActual = (hg + ag) >= 3 ? "OVER" : "UNDER";
      evaluations.push(evaluateFootballMatch(analysis.projection, { home: hg, away: ag }));
      rows.push({
        date: m.utcDate,
        match: `${m.homeTeam?.name || "Local"} vs ${m.awayTeam?.name || "Visitante"}`,
        score: `${hg}-${ag}`,
        pick, actual, hit1X2: pick === actual,
        pickModel, hit1X2Model: pickModel === actual,
        usedMarket: Boolean(marketOdds),
        probs: { L: Number(p.home.toFixed(2)), E: Number(p.draw.toFixed(2)), V: Number(p.away.toFixed(2)) },
        modelProbs: { L: Number(pm.home.toFixed(2)), E: Number(pm.draw.toFixed(2)), V: Number(pm.away.toFixed(2)) },
        lambdaH: Number(g.lambdaH.toFixed(2)),
        lambdaA: Number(g.lambdaA.toFixed(2)),
        bttsPred, bttsActual, hitBTTS: bttsPred === bttsActual, bttsProb: Number(g.bttsYes.toFixed(1)),
        ouPred, ouActual, hitOU25: ouPred === ouActual, overProb: Number(g.over25.toFixed(1)),
        inputs: debug ? {
          match: `${m.homeTeam?.name || "Local"} vs ${m.awayTeam?.name || "Visitante"}`,
          date: m.utcDate,
          probs: { home: p.home, draw: p.draw, away: p.away, bttsYes: g.bttsYes, over25: g.over25 },
          modelProbs: { home: pm.home, draw: pm.draw, away: pm.away },
          marketOdds,
          home: hs, away: as, league,
          actual: { home: hg, away: ag }
        } : undefined
      });
    }
    const withOdds = rows.filter(r => r.usedMarket);
    const s = {
      total: rows.length,
      withOdds: withOdds.length,
      hit1X2: rows.filter(r => r.hit1X2).length,
      acc1X2: hitPct(rows.filter(r => r.hit1X2).length, rows.length),
      hit1X2Model: rows.filter(r => r.hit1X2Model).length,
      acc1X2Model: hitPct(rows.filter(r => r.hit1X2Model).length, rows.length),
      acc1X2WithOdds: hitPct(withOdds.filter(r => r.hit1X2).length, withOdds.length),
      acc1X2ModelWithOdds: hitPct(withOdds.filter(r => r.hit1X2Model).length, withOdds.length),
      hitBTTS: rows.filter(r => r.hitBTTS).length,
      accBTTS: hitPct(rows.filter(r => r.hitBTTS).length, rows.length),
      hitOU25: rows.filter(r => r.hitOU25).length,
      accOU25: hitPct(rows.filter(r => r.hitOU25).length, rows.length)
    };
    s.metrics = aggregateEvaluations(evaluations);
    res.json({
      competition,
      from: toDateStr(from),
      to: toDateStr(to),
      summary: s,
      note: withOdds.length
        ? `1X2 mezcla el modelo con cuotas justas de ${withOdds.length} partidos. La columna "modelo" es la estimación sin mercado.`
        : "No se encontraron cuotas de mercado para este rango; el 1X2 es solo del modelo.",
      rows: debug ? rows : rows.slice(-60).reverse()
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

app.get("/api/backtest/nba", async (req, res) => {
  try {
    const line = Number(req.query.line) || 220.5;
    const events = await espnEvents(1, 0);
    const completed = events.filter(e => e.completed && e.scoreHome != null && e.scoreAway != null)
      .sort((a, b) => new Date(a.date) - new Date(b.date));
    const rows = [];
    const evaluations = [];
    const tune = nbaTuneFromQuery(req.query);
    const debug = req.query.debug === "1";
    for (const g of completed) {
      const prior = completed.filter(x => new Date(x.date) < new Date(g.date));
      const priorFor = id => prior.filter(x => String(x.home?.id) === String(id) || String(x.away?.id) === String(id));
      const hs = computeEspnTeamStats(g.home.id, priorFor(g.home.id), g.home.name, [], "home");
      const as = computeEspnTeamStats(g.away.id, priorFor(g.away.id), g.away.name, [], "away");
      if (!hs.played || !as.played) continue;
      const league = nbaLeagueContext(prior);
      const ratings = nbaEloFromEvents(prior);
      hs.elo = ratings.get(String(g.home.id)) || 1500;
      as.elo = ratings.get(String(g.away.id)) || 1500;
      const projection = nbaProjection({ home: hs, away: as, league, lines: { total: line }, odds: {}, options: tune });
      const homeWin = projection.probabilities.homeWin * 100;
      const pick = homeWin >= 50 ? "L" : "V";
      const actual = g.scoreHome > g.scoreAway ? "L" : "V";
      const ouPred = projection.probabilities.over != null && projection.probabilities.over >= 0.5 ? "OVER" : "UNDER";
      const totalActual = g.scoreHome + g.scoreAway;
      const isPush = totalActual === line;
      const ouActual = isPush ? "PUSH" : totalActual > line ? "OVER" : "UNDER";
      const ouHit = isPush ? null : ouPred === ouActual;
      evaluations.push(evaluateNbaMatch(projection, { home: g.scoreHome, away: g.scoreAway, line }));
      rows.push({
        date: g.date,
        match: `${g.home.name} vs ${g.away.name}`,
        score: `${g.scoreHome}-${g.scoreAway}`,
        pick, actual, hitWinner: pick === actual,
        winProb: Number(homeWin.toFixed(1)),
        expectedTotal: Number(projection.expected.total.toFixed(1)),
        totalActual,
        line,
        ouPred, ouActual, hitOU: ouHit,
        inputs: debug ? {
          match: `${g.home.name} vs ${g.away.name}`,
          date: g.date,
          home: hs, away: as, league,
          actual: { home: g.scoreHome, away: g.scoreAway }
        } : undefined
      });
    }
    const ouChecked = rows.filter(r => r.hitOU != null);
    const s = {
      total: rows.length,
      hitWinner: rows.filter(r => r.hitWinner).length,
      accWinner: hitPct(rows.filter(r => r.hitWinner).length, rows.length),
      checkedOU: ouChecked.length,
      hitOU: ouChecked.filter(r => r.hitOU).length,
      accOU: hitPct(ouChecked.filter(r => r.hitOU).length, ouChecked.length)
    };
    s.metrics = aggregateEvaluations(evaluations);
    res.json({ line, summary: s, rows: debug ? rows : rows.slice(-60).reverse() });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

function summarizePlayerStat(stat, evaluations) {
  const played = evaluations.filter(r => r.actual != null);
  const dnp = evaluations.filter(r => r.actual == null);
  if (!played.length) {
    return { stat, n: 0, dnp: dnp.length, mae: null, bias: null, pickAcc: null, meanProb: null, brier: null, calibration: [], highConfidence: { n: 0, acc: null } };
  }
  const errors = played.map(r => r.predicted - r.actual);
  const maeValue = errors.reduce((a, e) => a + Math.abs(e), 0) / errors.length;
  const biasValue = errors.reduce((a, e) => a + e, 0) / errors.length;
  const hits = played.filter(r => r.hit).length;
  const brier = played.reduce((a, r) => a + (r.probOver - (r.overHit ? 1 : 0)) ** 2, 0) / played.length;
  const high = played.filter(r => r.probOver >= 0.6 || r.probOver <= 0.4);
  return {
    stat,
    n: played.length,
    dnp: dnp.length,
    mae: round(maeValue, 3),
    bias: round(biasValue, 3),
    pickAcc: round(hits / played.length * 100, 1),
    meanProb: round(played.reduce((a, r) => a + r.probOver, 0) / played.length * 100, 1),
    brier: round(brier, 4),
    calibration: calibrationBins(played.map(r => ({ probability: r.probOver, outcome: r.overHit ? 1 : 0 })), 5),
    highConfidence: {
      n: high.length,
      acc: high.length ? round(high.filter(r => r.hit).length / high.length * 100, 1) : null
    }
  };
}

app.get("/api/backtest/nba-players", async (req, res) => {
  try {
    const games = clampB(parseInt(req.query.games, 10) || 20, 8, 30);
    const minGames = clampB(parseInt(req.query.minGames, 10) || 4, 3, 10);
    const pOptions = {
      maxGames: clampB(parseInt(req.query.maxGames, 10) || 8, 3, 20),
      decay: clampB(Number(req.query.decay) || 0.85, 0.5, 0.99),
      priorStrength: clampB(Number(req.query.prior) || 0, 0, 20)
    };
    const events = await espnEvents(1, 0);
    const completed = events
      .filter(e => e.completed && e.scoreHome != null && e.scoreAway != null)
      .sort((a, b) => new Date(a.date) - new Date(b.date));
    const sample = completed.slice(-games);
    // Se cargan partidos anteriores extra para que cada jugador tenga historial
    // suficiente antes de los juegos que se evalúan (sin fuga de datos).
    const historyWindow = completed.slice(-(games + 45));
    if (historyWindow.length < minGames + 1) {
      return res.status(400).json({ error: "No hay suficientes juegos completos para verificar líneas de jugadores." });
    }
    const details = await Promise.all(historyWindow.map(e => espnBoxDetails(e.id)));
    // Promedio de liga disponible ANTES de cada juego. Usar el promedio de
    // toda la muestra (incluidos juegos posteriores) filtraría el futuro
    // dentro del backtesting.
    const priorLeagueAverage = new Map();
    {
      let points = 0, count = 0;
      for (const e of completed) {
        priorLeagueAverage.set(String(e.id), count ? points / (2 * count) : 114);
        points += e.scoreHome + e.scoreAway;
        count++;
      }
    }
    const history = new Map();
    const evaluations = { PTS: [], REB: [], AST: [] };
    const availability = { projected: 0, played: 0, dnp: 0 };
    const evalStart = Math.max(0, historyWindow.length - games);

    historyWindow.forEach((g, index) => {
      const detail = details[index];
      const evaluating = index >= evalStart;
      const leagueAvgPoints = priorLeagueAverage.get(String(g.id)) ?? 114;
      const sides = [
        { teamId: String(g.home.id), opponentId: String(g.away.id), teamName: g.home.name },
        { teamId: String(g.away.id), opponentId: String(g.home.id), teamName: g.away.name }
      ];
      for (const side of sides) {
        const teamNow = (detail.teams || []).find(t => String(t.teamId) === side.teamId);
        if (!teamNow) continue;
        if (!history.has(side.teamId)) history.set(side.teamId, new Map());
        const logs = history.get(side.teamId);

        // Factor de rival: puntos que permite el oponente en sus últimos 10 juegos.
        const oppPrior = completed
          .filter(x => new Date(x.date) < new Date(g.date) &&
            (String(x.home?.id) === side.opponentId || String(x.away?.id) === side.opponentId))
          .slice(-10);
        const oppAllowed = oppPrior.length
          ? oppPrior.reduce((a, x) => a + (String(x.home?.id) === side.opponentId ? x.scoreAway : x.scoreHome), 0) / oppPrior.length
          : leagueAvgPoints;
        const oppFactor = clampB(oppAllowed / leagueAvgPoints, 0.92, 1.08);

        // Proyección con el historial ANTERIOR a este juego (sin fuga de datos).
        if (evaluating) {
          for (const entry of logs.values()) {
            const played = entry.games.filter(x => !x.dnp && (x.minutes == null || x.minutes > 0) &&
              [x.pts, x.reb, x.ast].some(v => v != null));
            if (played.length < minGames) continue;
            const actual = (teamNow.players || []).find(p => String(p.id) === String(entry.id));
            if (!actual) continue;
            const predictions = {
              PTS: playerStatProjection({ stat: "PTS", games: played.map(x => ({ value: x.pts })), factor: oppFactor, sdFloor: 5.5, ...pOptions }),
              REB: playerStatProjection({ stat: "REB", games: played.map(x => ({ value: x.reb })), sdFloor: 2.2, ...pOptions }),
              AST: playerStatProjection({ stat: "AST", games: played.map(x => ({ value: x.ast })), sdFloor: 1.8, ...pOptions })
            };
            availability.projected++;
            if (actual.dnp) availability.dnp++; else availability.played++;
            for (const [stat, pred] of Object.entries(predictions)) {
              if (pred.mean == null || pred.line == null || pred.over == null) continue;
              const actualValue = stat === "PTS" ? actual.pts : stat === "REB" ? actual.reb : actual.ast;
              const hasValue = !actual.dnp && actualValue != null;
              const overHit = hasValue ? actualValue > pred.line : null;
              const pickOver = pred.over >= 0.5;
              evaluations[stat].push({
                date: g.date,
                team: side.teamName,
                player: entry.name,
                stat,
                predicted: pred.mean,
                line: pred.line,
                probOver: pred.over,
                probUnder: 1 - pred.over,
                pick: pickOver ? "OVER" : "UNDER",
                pickProb: Math.max(pred.over, 1 - pred.over),
                actual: hasValue ? actualValue : null,
                diff: hasValue ? actualValue - pred.line : null,
                overHit,
                hit: hasValue ? (pickOver === overHit) : null
              });
            }
          }
        }

        // Después de evaluar, el juego actual pasa al historial.
        for (const p of teamNow.players || []) {
          const key = String(p.id);
          if (!logs.has(key)) logs.set(key, { id: p.id, name: p.name, games: [] });
          logs.get(key).games.push({
            dnp: p.dnp,
            minutes: p.minutes,
            pts: p.pts,
            reb: p.reb,
            ast: p.ast
          });
        }
      }
    });

    const stats = {
      PTS: summarizePlayerStat("PTS", evaluations.PTS),
      REB: summarizePlayerStat("REB", evaluations.REB),
      AST: summarizePlayerStat("AST", evaluations.AST)
    };
    const samplesPerStat = clampB(parseInt(req.query.samples, 10) || 20, 5, 40);
    const sampleRows = (key) => evaluations[key]
      .filter(r => r.actual != null)
      .slice(-samplesPerStat)
      .reverse();
    res.json({
      games: sample.length,
      from: sample[0]?.date,
      to: sample[sample.length - 1]?.date,
      minGames,
      stats,
      availability,
      samples: { PTS: sampleRows("PTS"), REB: sampleRows("REB"), AST: sampleRows("AST") },
      samplesPerStat,
      sampleMode: "last-evaluations",
      note: "Cada línea se calcula solo con los partidos anteriores del jugador. Línea = umbral del motor; Pick = lado con mayor probabilidad (OVER si prob. over ≥ 50%, si no UNDER); Real = valor conseguido. Verde = el pick acertó, rojo = falló. MAE mide el error de la proyección; Brier y calibración miden si las probabilidades aciertan con la frecuencia que anuncian."
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

const OPENAI_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_FALLBACKS = (process.env.GEMINI_FALLBACK_MODELS || "gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3.8-flash")
  .split(",").map(m => m.trim()).filter(Boolean);

function aiPrompt(note = "") {
  return "Analiza la captura de pantalla de un análisis deportivo. Extrae TODAS las líneas visibles con su porcentaje o su cuota. Reglas: " +
    "1) percent: el porcentaje visible tal cual (ejemplo \"67%\"). " +
    "2) Si NO hay porcentaje pero SÍ hay cuota, calcula el porcentaje implícito = 100 / cuota y redondéalo a 1 decimal (ejemplo cuota 1.85 => \"54.1%\"), marcando calculated=true. " +
    "3) odds: la cuota visible como número (ejemplo 1.85), o null si no aparece. " +
    "4) group: familia del mercado (ejemplos: 1X2, BTTS, Goles, Córners, Tarjetas, Tiros, Ganador, Hándicap). " +
    "5) No inventes datos: si no hay ni porcentaje ni cuota, percent=null y calculated=false. " +
    "Devuelve SOLO JSON con esta forma: {\"lines\":[{\"label\":\"Nombre de la línea\",\"group\":\"Goles\",\"percent\":\"70%\",\"odds\":null,\"calculated\":false,\"raw\":\"texto original\"}],\"note\":\"Observación breve\"}. " +
    "Contexto adicional del usuario: " + note;
}

function parseAiContent(content) {
  const cleaned = String(content || "").replace(/```json/gi, "").replace(/```/g, "").trim();
  let parsed;
  try { parsed = JSON.parse(cleaned); }
  catch {
    const err = new Error("La IA no devolvió JSON válido.");
    err.raw = String(content || "").slice(0, 600);
    throw err;
  }
  const lines = (parsed.lines || []).map(l => {
    const label = String(l.label || l.linea || l.name || "");
    const raw = String(l.raw || l.texto || "");
    let percent = l.percent ?? l.porcentaje ?? l.value ?? "";
    percent = percent == null ? "" : String(percent).trim();
    if (/^(null|undefined|nan)$/i.test(percent)) percent = "";
    const oddsNumber = Number(String(l.odds ?? l.cuota ?? "").replace(",", ".").replace(/[^0-9.]/g, ""));
    let calculated = l.calculated === true || l.calculado === true;
    if (!percent && Number.isFinite(oddsNumber) && oddsNumber > 1) {
      percent = (100 / oddsNumber).toFixed(1) + "%";
      calculated = true;
    }
    return {
      label,
      group: String(l.group || l.grupo || l.market || l.mercado || ""),
      percent,
      odds: Number.isFinite(oddsNumber) && oddsNumber > 1 ? oddsNumber : null,
      calculated,
      raw
    };
  });
  return { lines, note: String(parsed.note || parsed.nota || "") };
}

function percentNumber(value) {
  const m = String(value || "").match(/(\d+(?:[.,]\d+)?)/);
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) ? n / 100 : null;
}

/**
 * Si la captura trae varios resultados del mismo mercado, normaliza sus
 * porcentajes para eliminar el margen de la casa y marca la probabilidad justa.
 */
function enrichAiLines(lines) {
  const groups = new Map();
  for (const line of lines) {
    const key = line.group || "General";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }
  const summary = [];
  for (const [group, items] of groups) {
    const probs = items.map(l => (l.odds ? impliedProbability(l.odds) : percentNumber(l.percent)));
    const valid = probs.filter(p => Number.isFinite(p) && p > 0);
    if (!valid.length) continue;
    const total = valid.reduce((a, b) => a + b, 0);
    items.forEach((l, i) => {
      const p = probs[i];
      if (!Number.isFinite(p) || p <= 0) return;
      if (total > 0.98) l.fairPercent = round(p / total * 100, 1);
      if (l.odds && Number.isFinite(l.fairPercent)) {
        l.fairOdds = round(100 / l.fairPercent, 2);
      }
    });
    summary.push({
      group,
      lines: items.length,
      margin: round((total - 1) * 100, 1)
    });
  }
  return summary;
}

async function openaiVision(image, prompt) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${OPENAI_KEY}` },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature: 0,
      messages: [{ role: "user", content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: image } }
      ] }]
    })
  });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!response.ok) {
    const err = new Error(data.error?.message || `OpenAI ${response.status}`);
    err.status = response.status; throw err;
  }
  return data.choices?.[0]?.message?.content || "";
}

async function geminiVision(image, prompt) {
  const match = String(image).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    const err = new Error("Formato de imagen no válido.");
    err.status = 400; throw err;
  }
  const [, mimeType, base64Data] = match;
  const models = [...new Set([GEMINI_MODEL, ...GEMINI_FALLBACKS])];
  let lastErr = null;
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: base64Data } }
          ] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" }
        })
      });
      const text = await response.text();
      let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
      if (!response.ok) {
        const err = new Error(data.error?.message || `Gemini ${response.status}`);
        err.status = response.status;
        if ([404, 429, 503].includes(response.status)) { lastErr = err; continue; }
        throw err;
      }
      const content = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("");
      if (!content) {
        const reason = data.candidates?.[0]?.finishReason || data.promptFeedback?.blockReason || "respuesta vacía";
        const err = new Error(`Gemini (${model}) no devolvió texto: ` + reason);
        err.status = 502; lastErr = err; continue;
      }
      return { content, model };
    } catch (e) {
      if ([404, 429, 503].includes(e.status)) { lastErr = e; continue; }
      throw e;
    }
  }
  const err = new Error(lastErr?.message || "Ningún modelo de Gemini está disponible ahora mismo.");
  err.status = lastErr?.status || 502;
  throw err;
}

app.post("/api/ai/screenshot", async (req, res) => {
  try {
    const hasGemini = !!GEMINI_KEY && GEMINI_KEY !== "PEGA_AQUI_TU_KEY_GEMINI";
    const hasOpenAI = !!OPENAI_KEY && OPENAI_KEY !== "PEGA_AQUI_TU_KEY_OPENAI";
    if (!hasGemini && !hasOpenAI) {
      return res.status(500).json({ error: "Falta GEMINI_API_KEY o OPENAI_API_KEY en .env para leer capturas con IA." });
    }
    const { image, note = "" } = req.body || {};
    if (!image || !String(image).startsWith("data:image/")) {
      return res.status(400).json({ error: "Debes adjuntar una imagen (PNG/JPG)." });
    }
    const prompt = aiPrompt(note);
    let content, model;
    if (hasGemini) {
      const r = await geminiVision(image, prompt);
      content = r.content; model = r.model;
    } else {
      content = await openaiVision(image, prompt); model = OPENAI_MODEL;
    }
    const result = parseAiContent(content);
    const groups = enrichAiLines(result.lines);
    res.json({ ...result, groups, provider: hasGemini ? "gemini" : "openai", model });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, raw: e.raw }); }
});

app.listen(PORT, () => { console.log(`FutbolStats Calc corriendo en http://localhost:${PORT}`); });




import express from "express";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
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
  confidenceScore,
  confidenceBand,
  confidenceBins,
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
const AF_LIGAPRO_SEASON = Number(process.env.API_FOOTBALL_SEASON) || 2024;

const cache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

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

// Solo competiciones con datos reales y verificados en football-data.org.
// Se dejaron fuera LIGAPRO (API-Football suspendida), EC y WC (sin partidos
// en el rango actual), para no ofrecer ligas que devuelven cero resultados.
const SUPPORTED_COMPETITIONS = new Set(["PL", "PD", "SA", "BL1", "CL", "ELC", "FL1", "DED", "PPL", "BSA"]);

// La caché vive en memoria, pero lo descargado de football-data.org también se
// guarda en disco: al reiniciar el servidor (el .bat lo reinicia cada vez que se
// abre la página) no se vuelven a pedir los calendarios y se evita el 429 que
// dejaba la página cargando o sin datos.
const CACHE_DIR = path.join(__dirname, ".cache", "fd");
// Nombres de respaldo: si la API no responde, el selector de ligas igual carga.
const COMPETITION_INFO = {
  PL: { name: "Premier League", area: "England" },
  PD: { name: "Primera Division", area: "Spain" },
  SA: { name: "Serie A", area: "Italy" },
  BL1: { name: "Bundesliga", area: "Germany" },
  CL: { name: "UEFA Champions League", area: "Europe" },
  ELC: { name: "Championship", area: "England" },
  FL1: { name: "Ligue 1", area: "France" },
  DED: { name: "Eredivisie", area: "Netherlands" },
  PPL: { name: "Primeira Liga", area: "Portugal" },
  BSA: { name: "Campeonato Brasileiro Série A", area: "Brazil" }
};

function cacheFileName(key) {
  return path.join(CACHE_DIR, key.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 180) + ".json");
}

function readDiskCache(key) {
  try {
    const entry = JSON.parse(fs.readFileSync(cacheFileName(key), "utf8"));
    if (!entry || typeof entry.expires !== "number" || !("value" in entry)) return null;
    return entry;
  } catch {
    return null;
  }
}

function getCache(key) {
  const hit = cache.get(key);
  if (hit && Date.now() <= hit.expires) return hit.value;
  if (!key.startsWith("fd:")) return null;
  const entry = readDiskCache(key);
  if (entry && Date.now() <= entry.expires) {
    cache.set(key, { value: entry.value, expires: entry.expires });
    return entry.value;
  }
  return null;
}

function getStaleCache(key) {
  if (!key.startsWith("fd:")) return null;
  const hit = cache.get(key);
  if (hit) return hit;
  return readDiskCache(key);
}

function setCache(key, value, ttl = CACHE_TTL_MS) {
  const expires = Date.now() + ttl;
  cache.set(key, { value, expires });
  if (!key.startsWith("fd:")) return;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFile(cacheFileName(key), JSON.stringify({ expires, value }), () => {});
  } catch {
    // Si no se puede escribir la caché, la app sigue funcionando solo en memoria.
  }
}

// Los calendarios ya jugados no cambian: se cachean varias horas para no
// gastar el límite de football-data.org cada vez que se abre el parley o el
// backtest. La temporada en curso se cachea 30 minutos porque sí cambia con
// cada jornada.
const HOUR_MS = 60 * 60 * 1000;
const SEASON_LONG_TTL_MS = 12 * HOUR_MS;
const SEASON_CURRENT_TTL_MS = 30 * 60 * 1000;

function currentSeasonStartYear() {
  const now = new Date();
  return now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
}

function fdCacheTtl(pathname) {
  if (pathname === "/competitions") return SEASON_LONG_TTL_MS;
  const season = pathname.match(/(?:^|[?&])season=(\d{4})/);
  if (season) {
    return Number(season[1]) < currentSeasonStartYear()
      ? SEASON_LONG_TTL_MS
      : SEASON_CURRENT_TTL_MS;
  }
  // Resultados por rango de fechas: si el rango ya terminó ayer no cambia y se
  // guarda 12 h; si incluye hoy puede cambiar con cada partido, 30 min.
  if (/status=FINISHED/.test(pathname)) {
    const dateTo = pathname.match(/[?&]dateTo=(\d{4}-\d{2}-\d{2})/);
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    return dateTo && dateTo[1] < todayStr ? SEASON_LONG_TTL_MS : SEASON_CURRENT_TTL_MS;
  }
  return CACHE_TTL_MS;
}

// Evita que dos pestañas o dos clics simultáneos pidan lo mismo a la API.
const inflight = new Map();

function fdRequest(key, pathname, { background = false } = {}) {
  if (inflight.has(key)) return inflight.get(key);
  let request = fdFetch(key, pathname);
  if (background) request = request.catch(() => null);
  request = request.finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

function fd(pathname) {
  const key = `fd:${pathname}`;
  const fresh = getCache(key);
  if (fresh) return Promise.resolve(fresh);
  const stale = getStaleCache(key);
  if (stale) {
    // Si la API falla o está limitada, se responde al instante con lo último
    // guardado y se intenta actualizar en segundo plano. La página nunca se
    // queda sin datos habiendo caché previa.
    fdRequest(key, pathname, { background: true });
    return Promise.resolve(stale.value);
  }
  return fdRequest(key, pathname);
}

async function fdFetch(key, pathname) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${FD_BASE}${pathname}`, {
        headers: { "X-Auth-Token": TOKEN },
        signal: AbortSignal.timeout(30000)
      });
    } catch (err) {
      if (attempt < 3) { await wait(3000 * (attempt + 1)); continue; }
      throw err;
    }
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (res.status === 429 && attempt < 3) {
      const match = String(data.message || data.error || text).match(/Wait (\d+) seconds?/i);
      const delay = match ? Math.min(90000, (Number(match[1]) + 3) * 1000) : 15000;
      await wait(delay);
      continue;
    }
    if (!res.ok) { const err = new Error(data.message || data.error || `football-data.org ${res.status}`); err.status = res.status; err.details = data; throw err; }
    setCache(key, data, fdCacheTtl(pathname));
    return data;
  }
}

async function af(pathname) {
  const key = `af:${pathname}`;
  const cached = getCache(key);
  if (cached) return cached;
  const res = await fetch(`${AF_BASE}${pathname}`, { headers: { "x-apisports-key": AF_KEY } });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) { const err = new Error(data.message || `api-football ${res.status}`); err.status = res.status; err.details = data; throw err; }
  if (data.errors && (Array.isArray(data.errors) ? data.errors.length : Object.keys(data.errors).length)) {
    const msg = typeof data.errors === "object" && !Array.isArray(data.errors) ? Object.values(data.errors).join("; ") : JSON.stringify(data.errors);
    const err = new Error(msg || "Error API-Football"); err.status = 502; err.details = data.errors; throw err;
  }
  setCache(key, data);
  return data;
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
    aiProvider: hasGemini ? "gemini" : hasOpenAI ? "openai" : null
  });
});

function ensureFD(res) {
  if (!TOKEN || TOKEN === "PEGA_AQUI_TU_TOKEN") { res.status(500).json({ error: "Falta FOOTBALL_DATA_TOKEN en .env" }); return false; }
  return true;
}
function ensureAF(res) {
  if (!AF_KEY || AF_KEY === "PEGA_AQUI_TU_KEY") { res.status(500).json({ error: "Falta API_FOOTBALL_KEY en .env para LigaPro" }); return false; }
  return true;
}

app.get("/api/competitions", async (req, res) => {
  const fallback = () => Object.entries(COMPETITION_INFO).map(([code, info]) => ({
    id: code, name: info.name, code, area: info.area, emblem: null, source: "fallback"
  }));
  try {
    const result = [];
    if (TOKEN && TOKEN !== "PEGA_AQUI_TU_TOKEN") {
      const data = await fd("/competitions");
      const allowed = new Set(["TIER_ONE"]);
      for (const c of (data.competitions || [])) {
        const code = String(c.code || "").toUpperCase();
        if (allowed.has(c.plan) && (c.type === "LEAGUE" || c.type === "CUP") && SUPPORTED_COMPETITIONS.has(code)) {
          result.push({ id: String(c.code || c.id), name: c.name, code: c.code, area: c.area?.name, emblem: c.emblem, source: "fd" });
        }
      }
    }
    res.json({ competitions: result.length ? result : fallback() });
  } catch (e) {
    // La lista de ligas no debe romper la página: se devuelve la lista conocida.
    res.json({ competitions: fallback(), degraded: true, warning: e.message });
  }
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
        score: { home: m.score.fullTime.home, away: m.score.fullTime.away },
        halfTime: {
          home: m.score?.halfTime?.home ?? null,
          away: m.score?.halfTime?.away ?? null
        }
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

/**
 * Termómetro de confianza para totales de goles. La señal principal es BTTS:
 * en el backtesting fue la banda más estable y el usuario pidió simplificar a
 * "ambos marcan" si hacía falta. Over/Under 2.5 queda como referencia en la
 * mesa de mercados, pero no se usa para la aguja.
 *
 * No se incluyen tarjetas, tiros ni córners porque football-data.org no ofrece
 * esos resultados en el backtesting y no se podrían validar.
 */
function footballTotalsAdvice(score) {
  if (score == null) return null;
  if (score >= 65) return "Usar como filtro principal";
  if (score >= 55) return "Recomendable con stake moderado";
  if (score >= 45) return "Usar con precaución";
  return "Evitar como pick principal";
}

function footballTotalsCandidates(analysis) {
  const g = analysis.goals || {};
  const candidates = [];
  const add = (pick, pickName, value) => {
    const probability = Number(value);
    if (Number.isFinite(probability)) candidates.push({ pick, pickName, probability });
  };
  add("BTTS_SI", "Ambos marcan: Sí", g.bttsYes);
  add("BTTS_NO", "Ambos marcan: No", g.bttsNo);
  add("OU25_OVER", "Más de 2.5 goles", g.over25);
  add("OU25_UNDER", "Menos de 2.5 goles", g.under25);
  return candidates;
}

function footballTotalsConfidence(analysis, sample) {
  const g = analysis.goals || {};
  const yes = Number(g.bttsYes);
  const no = Number(g.bttsNo);
  if (!Number.isFinite(yes) || !Number.isFinite(no)) {
    return { score: null, label: "Sin datos", probability: null, context: "Fútbol · BTTS", candidates: [] };
  }
  const pick = yes >= no ? "BTTS_SI" : "BTTS_NO";
  const probability = Math.max(yes, no);
  const base = confidenceScore(probability / 100);
  return {
    ...base,
    pick,
    pickName: pick === "BTTS_SI" ? "Ambos marcan: Sí" : "Ambos marcan: No",
    sample: Number(sample) || null,
    agreement: null,
    advice: footballTotalsAdvice(base.score),
    context: "Fútbol · BTTS",
    candidates: footballTotalsCandidates(analysis).map(c => ({
      pick: c.pick,
      pickName: c.pickName,
      probability: round(c.probability, 1)
    }))
  };
}

function nbaConfidence(projection, homeName, awayName, sample) {
  const homeWin = Number(projection?.probabilities?.homeWin) * 100;
  if (!Number.isFinite(homeWin)) return { score: null, label: "Sin datos", probability: null, context: "NBA · Ganador" };
  const pick = homeWin >= 50 ? "L" : "V";
  const probability = pick === "L" ? homeWin : 100 - homeWin;
  return {
    ...confidenceScore(probability / 100),
    pick,
    pickName: pick === "L" ? homeName : awayName,
    sample: Number(sample) || null,
    agreement: null,
    context: "NBA · Ganador"
  };
}

/**
 * Confianza de una tabla de jugadores: promedio de las 3 líneas con mayor
 * probabilidad del juego, penalizado si hay jugadores no disponibles.
 */
function gameConfidence(players) {
  const list = Array.isArray(players) ? players : [];
  const available = list.filter(p => p.available !== false);
  const values = [];
  for (const p of available) {
    for (const key of ["pts", "reb", "ast"]) {
      const s = p[key];
      if (!s || s.over == null || s.line == null) continue;
      const under = s.under == null ? 1 - s.over : s.under;
      const probability = Math.max(Number(s.over), Number(under));
      if (Number.isFinite(probability)) values.push(probability);
    }
  }
  values.sort((a, b) => b - a);
  const top = values.slice(0, 3);
  const avg = top.length ? top.reduce((a, b) => a + b, 0) / top.length : null;
  const base = confidenceScore(avg);
  const availability = list.length ? available.length / list.length : 1;
  let score = base.score;
  if (score != null) score = round(clampB(50 + (score - 50) * (0.75 + 0.25 * availability), 0, 100), 1);
  return {
    score,
    label: confidenceBand(score),
    probability: base.probability,
    n: top.length,
    availability: round(availability * 100, 1),
    available: available.length,
    total: list.length,
    context: "NBA jugadores · mesa"
  };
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
    names: { home: a.name, away: b.name },
    confidence: footballTotalsConfidence(
      { goals },
      Math.min(Number(a.played) || 0, Number(b.played) || 0) || null
    )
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

// ---------------------------------------------------------------------------
// Parley del día: ranking de líneas de totales para los próximos partidos.
// BTTS y Over/Under 2.5 son los mercados base. Las líneas de goles alternativos,
// equipo que marca y 1ª mitad también se probaron con 2.560 partidos; tarjetas,
// córners y tiros siguen siendo estimaciones.
// ---------------------------------------------------------------------------
const PARLAY_HALF_SHARE = 0.44;
const PARLAY_EVIDENCE = { validado: 1, modelo: 0.98, estimado: 0.9 };
// Factores de calibración del backtest de 300 días y 2.560 partidos
// (temporadas 2025/26 y 2026/27). Se calculan como acierto real / probabilidad
// media del modelo en las líneas de 65% o más, que son las que usa el parley.
const PARLAY_CALIBRATION = {
  btts: 0.92,
  ou25: 0.92,
  over15: 1.0,
  over35: 0.97,
  teamHome: 1.0,
  teamAway: 0.97,
  fh05: 1.0,
  fh15: 0.96,
  cards: 0.85,
  corners: 0.85,
  shots: 0.85
};
// Por encima del 80% el modelo se queda corto en casi todas las líneas: en el
// backtest prometía 92% y acertaba 86% (over 1.5), o prometía 82% y acertaba
// 71% (over 3.5). El techo empírico evita mostrar un 95% que nunca se cumple.
// Local marca es la excepción: su acierto real sí sigue al modelo.
const PARLAY_CAP = {
  btts: 0.72,
  ou25: 0.73,
  over15: 0.88,
  over35: 0.78,
  teamHome: 0.95,
  teamAway: 0.85,
  fh05: 0.80,
  fh15: 0.76,
  cards: 0.78,
  corners: 0.78,
  shots: 0.78
};
const PARLAY_VALIDATION_LABEL = {
  validado: "Validado con resultados",
  modelo: "Probado con historial",
  estimado: "Estimado (sin datos reales)"
};

function poissonAtLeast(lambda, minGoals) {
  const l = Number(lambda);
  if (!(l > 0)) return 0;
  const k = Math.max(0, Math.floor(Number(minGoals) || 0));
  let cdf = 0;
  let term = Math.exp(-l);
  for (let i = 0; i < k; i++) {
    cdf += term;
    term = term * l / (i + 1);
  }
  return Math.max(0, Math.min(1, 1 - cdf));
}

function parlayAdvice(label) {
  if (label === "Muy alta") return "Filtro principal";
  if (label === "Alta") return "Stake moderado";
  if (label === "Media") return "Usar con precaución";
  return "Evitar como pick principal";
}

// Motivo corto para que la tabla se entienda sin abrir detalles técnicos.
function parlayLineReason(family, validation, calibration, cap = null) {
  if (validation === "estimado") {
    return "No hay historial real de esta línea; es un promedio.";
  }
  if (cap) {
    return `Probada con 2.560 partidos: nunca superó ${Math.round(cap * 100)}% de acierto.`;
  }
  if (family === "Equipo marca") {
    return calibration < 0.99
      ? "Probada con 2.560 partidos: el visitante marcaba algo menos y se ajustó."
      : "Probada con 2.560 partidos: acierta cerca del porcentaje mostrado.";
  }
  if (family === "1ª mitad") {
    return calibration < 0.99
      ? "Probada con 2.560 partidos: se ajustó por sobreestimación."
      : "Probada con 2.560 partidos: acierta cerca del porcentaje mostrado.";
  }
  if (family === "Goles totales") {
    return calibration < 0.99
      ? "Probada con 2.560 partidos: se ajustó por sobreestimación."
      : "Probada con 2.560 partidos: acierta cerca del porcentaje mostrado.";
  }
  if (family === "Ambos marcan") {
    return calibration < 0.99
      ? "Validada con 2.560 partidos: el modelo iba algo alto y se ajustó."
      : "Validada con partidos ya jugados.";
  }
  return "Sale del modelo; no tiene backtest propio.";
}

function buildParlayLines(match, analysis) {
  const probs = analysis?.projection?.probabilities || {};
  const expected = analysis?.projection?.expected || {};
  const counts = analysis?.projection?.counts || {};
  const goals = analysis?.goals || {};
  const lambdaH = Number(expected.homeGoals ?? goals.lambdaH) || 0;
  const lambdaA = Number(expected.awayGoals ?? goals.lambdaA) || 0;
  const lines = [];

  const add = (family, marketOver, marketUnder, probOver, validation, note, calibration = 1, cap = 0.95) => {
    const raw = Number(probOver);
    if (!Number.isFinite(raw)) return;
    const over = Math.max(0, Math.min(1, raw));
    const chooseOver = over >= 0.5;
    const modelProbability = chooseOver ? over : 1 - over;
    const calibrated = Math.max(0.01, Math.min(cap, 0.99, modelProbability * calibration));
    const capped = modelProbability * calibration > cap;
    const evidence = PARLAY_EVIDENCE[validation] ?? 0.9;
    const score = round(calibrated * 100 * evidence, 1);
    const label = confidenceBand(score);
    const calibrationNote = capped
      ? ` Techo histórico aplicado: el backtest nunca superó ${Math.round(cap * 100)}% en esta línea.`
      : calibration < 1
        ? ` Calibración histórica aplicada: ${Math.round(calibration * 100)}%.`
        : "";
    lines.push({
      matchId: match.id,
      match: match.match,
      kickoff: match.kickoff,
      competition: match.competition,
      family,
      market: chooseOver ? marketOver : marketUnder,
      pick: chooseOver ? "OVER" : "UNDER",
      probability: round(calibrated * 100, 1),
      modelProbability: round(modelProbability * 100, 1),
      calibration: round(calibration, 2),
      cap: capped ? cap : null,
      probabilityRaw: calibrated,
      confidence: score,
      label,
      advice: parlayAdvice(label),
      validation,
      validationLabel: PARLAY_VALIDATION_LABEL[validation] || validation,
      reason: parlayLineReason(family, validation, calibration, capped ? cap : null),
      note: (note || "") + calibrationNote
    });
  };

  add("Goles totales", "Más de 1.5 goles", "Menos de 1.5 goles", probs.over15, "modelo",
    "Probada con 2.560 partidos; el modelo acierta cerca del porcentaje mostrado.", PARLAY_CALIBRATION.over15, PARLAY_CAP.over15);
  add("Goles totales", "Más de 2.5 goles", "Menos de 2.5 goles", probs.over25, "validado",
    "Validada con 2.560 partidos; se ajustó porque el modelo iba algo alto.", PARLAY_CALIBRATION.ou25, PARLAY_CAP.ou25);
  add("Goles totales", "Más de 3.5 goles", "Menos de 3.5 goles", probs.over35, "modelo",
    "Probada con 2.560 partidos; se ajustó por sobreestimación.", PARLAY_CALIBRATION.over35, PARLAY_CAP.over35);
  add("Ambos marcan", "Ambos marcan: Sí", "Ambos marcan: No", probs.bttsYes, "validado",
    "Validada con 2.560 partidos; se ajustó porque el modelo iba algo alto.", PARLAY_CALIBRATION.btts, PARLAY_CAP.btts);

  if (lambdaH > 0) {
    add("Equipo marca", match.homeName + " marca", match.homeName + " no marca",
      1 - Math.exp(-lambdaH), "modelo",
      "Probada con 2.560 partidos; acierta cerca del porcentaje mostrado.",
      PARLAY_CALIBRATION.teamHome, PARLAY_CAP.teamHome);
  }
  if (lambdaA > 0) {
    add("Equipo marca", match.awayName + " marca", match.awayName + " no marca",
      1 - Math.exp(-lambdaA), "modelo",
      "Probada con 2.560 partidos; se ajustó por sobreestimación.",
      PARLAY_CALIBRATION.teamAway, PARLAY_CAP.teamAway);
  }

  const totalLambda = lambdaH + lambdaA;
  if (totalLambda > 0) {
    const halfLambda = totalLambda * PARLAY_HALF_SHARE;
    add("1ª mitad", "Más de 0.5 goles en 1ª mitad", "Menos de 0.5 goles en 1ª mitad",
      poissonAtLeast(halfLambda, 1), "modelo",
      "Probada con 2.560 partidos; acierta cerca del porcentaje mostrado.",
      PARLAY_CALIBRATION.fh05, PARLAY_CAP.fh05);
    add("1ª mitad", "Más de 1.5 goles en 1ª mitad", "Menos de 1.5 goles en 1ª mitad",
      poissonAtLeast(halfLambda, 2), "modelo",
      "Probada con 2.560 partidos; se ajustó por sobreestimación.",
      PARLAY_CALIBRATION.fh15, PARLAY_CAP.fh15);
  }

  const cards = counts.cards;
  if (cards && Number.isFinite(Number(cards.over))) {
    add("Tarjetas", "Más de " + cards.line + " tarjetas", "Menos de " + cards.line + " tarjetas",
      cards.over, "estimado",
      "football-data.org no entrega tarjetas reales en el backtesting; línea estimada por promedios.",
      PARLAY_CALIBRATION.cards, PARLAY_CAP.cards);
  }
  const corners = counts.corners;
  if (corners && Number.isFinite(Number(corners.over))) {
    add("Córners", "Más de " + corners.line + " córners", "Menos de " + corners.line + " córners",
      corners.over, "estimado",
      "Línea estimada por promedios; no validada con resultados.",
      PARLAY_CALIBRATION.corners, PARLAY_CAP.corners);
  }
  const shots = counts.shots;
  if (shots && Number.isFinite(Number(shots.over))) {
    add("Tiros", "Más de " + shots.line + " tiros", "Menos de " + shots.line + " tiros",
      shots.over, "estimado",
      "Línea estimada por promedios; no validada con resultados.",
      PARLAY_CALIBRATION.shots, PARLAY_CAP.shots);
  }

  return lines.sort((a, b) => b.confidence - a.confidence);
}

function parlayBand(probability) {
  const p = Number(probability);
  if (!Number.isFinite(p)) return "Sin datos";
  if (p >= 80) return "Muy alta";
  if (p >= 60) return "Alta";
  if (p >= 40) return "Media";
  return "Baja";
}

function selectParlay(lines, { validations, minProbability, maxLegs, minJoint, onePerFamily }) {
  const pool = (lines || [])
    .filter(l => validations.includes(l.validation) && l.probabilityRaw >= minProbability)
    .sort((a, b) => b.confidence - a.confidence);
  const usedMatches = new Set();
  const usedFamilies = new Set();
  const legs = [];
  let joint = 1;
  for (const line of pool) {
    if (legs.length >= maxLegs) break;
    if (usedMatches.has(line.matchId)) continue;
    if (onePerFamily && usedFamilies.has(line.family)) continue;
    const next = joint * line.probabilityRaw;
    if (legs.length >= 2 && next < minJoint) continue;
    usedMatches.add(line.matchId);
    usedFamilies.add(line.family);
    joint = next;
    legs.push({ ...line, joint: round(joint * 100, 1) });
  }
  return {
    legs,
    probability: legs.length ? round(joint * 100, 1) : null,
    label: legs.length ? parlayBand(round(joint * 100, 1)) : "Sin datos",
    note: legs.length
      ? "Probabilidad combinada = producto de las probabilidades individuales."
      : "No hay líneas que cumplan el umbral de confianza."
  };
}

app.get("/api/parlay/football", async (req, res) => {
  try {
    const days = clampB(parseInt(req.query.days, 10) || 1, 1, 5);
    const maxMatches = clampB(parseInt(req.query.limit, 10) || 24, 1, 40);
    const only = req.query.competition ? String(req.query.competition).toUpperCase() : null;
    const cacheKey = `parlay:football:${days}:${maxMatches}:${only || "ALL"}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const compData = await fd("/competitions");
    const allowed = new Set(["TIER_ONE"]);
    const comps = new Map();
    for (const c of compData.competitions || []) {
      if (!allowed.has(c.plan)) continue;
      if (c.type !== "LEAGUE" && c.type !== "CUP") continue;
      if (!SUPPORTED_COMPETITIONS.has(String(c.code).toUpperCase())) continue;
      if (only && String(c.code).toUpperCase() !== only) continue;
      comps.set(String(c.code).toUpperCase(), { code: c.code, name: c.name || c.code });
    }
    if (!comps.size) return res.status(404).json({ error: "Competición no disponible" });

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const until = new Date(today); until.setDate(until.getDate() + days);
    const fromStr = toDateStr(today), toStr = toDateStr(until);
    const matches = [];
    const lines = [];
    const skipped = [];

    // Una sola consulta de calendario para todas las competiciones. Antes se
    // pedía el rango competición por competición y football-data.org devolvía
    // 429; así se reduce de 24 peticiones a 1 + una temporada por competición.
    const rangePath = only
      ? `/matches?competitions=${encodeURIComponent(only)}&dateFrom=${fromStr}&dateTo=${toStr}`
      : `/matches?dateFrom=${fromStr}&dateTo=${toStr}`;
    const rangeData = await fd(rangePath);

    const upcomingByComp = new Map();
    for (const m of rangeData.matches || []) {
      const code = String(m.competition?.code || "").toUpperCase();
      if (!comps.has(code)) continue;
      if (fdFinished(m) || m.status === "CANCELED" || m.status === "POSTPONED") continue;
      const d = new Date(m.utcDate);
      if (!(d >= today && d < until)) continue;
      if (!upcomingByComp.has(code)) upcomingByComp.set(code, []);
      upcomingByComp.get(code).push(m);
    }

    for (const [code, list] of upcomingByComp) {
      if (matches.length >= maxMatches) break;
      const comp = comps.get(code);
      const upcoming = list
        .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate))
        .slice(0, 8);

      const seasonYear = new Date(upcoming[0].season?.startDate || upcoming[0].utcDate).getFullYear();
      let seasonData;
      try {
        seasonData = await fd(`/competitions/${encodeURIComponent(code)}/matches?season=${seasonYear}`);
      } catch (e) {
        skipped.push({ competition: code, reason: e.message });
        continue;
      }
      const finished = (seasonData.matches || []).filter(fdFinished).map(canonicalFD)
        .sort((a, b) => new Date(a.date) - new Date(b.date));

      for (const m of upcoming) {
        if (matches.length >= maxMatches) break;
        const matchDate = new Date(m.utcDate);
        const prior = finished.filter(g => new Date(g.date) < matchDate);
        if (prior.length < 8) continue;
        const homeId = m.homeTeam?.id, awayId = m.awayTeam?.id;
        if (!homeId || !awayId) continue;
        const homeName = m.homeTeam?.name || m.homeTeam?.shortName || "Local";
        const awayName = m.awayTeam?.name || m.awayTeam?.shortName || "Visitante";
        const home = statsFromCanonical(homeId, prior, homeName, "home");
        const away = statsFromCanonical(awayId, prior, awayName, "away");
        if (!home.played || !away.played) continue;
        const ratings = eloFromGames(prior);
        home.elo = ratings.get(String(homeId)) || 1500;
        away.elo = ratings.get(String(awayId)) || 1500;
        const league = leagueBaseline(prior);
        const defaults = getDefaults(code);
        const analysis = buildFootballAnalysis(home, away, defaults,
          { cards: 3.5, shots: 24.5, corners: 9.5 }, { league });
        const meta = {
          id: m.id,
          match: `${homeName} vs ${awayName}`,
          homeName,
          awayName,
          kickoff: m.utcDate,
          competition: comp.name,
          competitionCode: code,
          sample: Math.min(home.played, away.played),
          expected: {
            homeGoals: round(Number(analysis.projection.expected.homeGoals), 2),
            awayGoals: round(Number(analysis.projection.expected.awayGoals), 2),
            totalGoals: round(Number(analysis.projection.expected.totalGoals), 2),
            cards: analysis.projection.expected.cards == null
              ? null
              : round(Number(analysis.projection.expected.cards), 2)
          }
        };
        matches.push(meta);
        lines.push(...buildParlayLines(meta, analysis));
      }
    }

    const allLines = lines.sort((a, b) => b.confidence - a.confidence);
    const parlay = selectParlay(allLines, {
      validations: ["validado", "modelo"],
      minProbability: 0.62, maxLegs: 5, minJoint: 0.12, onePerFamily: false
    });
    const conservative = selectParlay(allLines, {
      validations: ["validado"],
      minProbability: 0.62, maxLegs: 4, minJoint: 0.18, onePerFamily: false
    });
    const extended = selectParlay(allLines, {
      validations: ["validado", "modelo", "estimado"],
      minProbability: 0.55, maxLegs: 6, minJoint: 0.08, onePerFamily: true
    });

    const payload = {
      date: fromStr,
      until: toStr,
      competitions: upcomingByComp.size,
      availableCompetitions: comps.size,
      matches,
      lines: allLines,
      parlay,
      conservative,
      extended,
      summary: {
        matches: matches.length,
        lines: allLines.length,
        validatedLines: allLines.filter(l => l.validation === "validado").length,
        modelLines: allLines.filter(l => l.validation === "modelo").length,
        estimatedLines: allLines.filter(l => l.validation === "estimado").length
      },
      skipped,
      note: "Ningún parley es 100% seguro. BTTS y O/U 2.5 están validados con resultados; goles alternativos, equipo que marca y 1ª mitad se probaron con 2.560 partidos; tarjetas, córners y tiros son estimaciones."
    };
    setCache(cacheKey, payload);
    res.json(payload);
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
    projection.confidence = nbaConfidence(
      projection,
      home.name || "Local",
      away.name || "Visitante",
      Math.min(Number(home.played) || 0, Number(away.played) || 0) || null
    );
    res.json({ projection, confidence: projection.confidence });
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
      const players = [
        ...homePlayers.map(p => ({ ...p, team: g.home.name, side: "home" })),
        ...awayPlayers.map(p => ({ ...p, team: g.away.name, side: "away" }))
      ];
      return {
        id: g.id,
        date: g.date,
        home: { id: g.home.id, name: g.home.name, logo: g.home.logo },
        away: { id: g.away.id, name: g.away.name, logo: g.away.logo },
        confidence: gameConfidence(players),
        players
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
  const countActual = key => tot[key] == null ? null : (tot[key] > c[key].line ? "OVER" : "UNDER");
  const actuals = {
    "1X2": actual1x2, BTTS: actualBtts, O15: actualO15, O25: actualO25,
    CARDS: countActual("cards"), SHOTS: countActual("shots"), CORNERS: countActual("corners")
  };
  const picks = {
    "1X2": p.home >= p.draw && p.home >= p.away ? "L" : p.draw >= p.away ? "E" : "V",
    BTTS: g.bttsYes >= 50 ? "SI" : "NO",
    O15: g.over15 >= 50 ? "OVER" : "UNDER",
    O25: g.over25 >= 50 ? "OVER" : "UNDER",
    CARDS: c.cards.over >= 50 ? "OVER" : "UNDER",
    SHOTS: c.shots.over >= 50 ? "OVER" : "UNDER",
    CORNERS: c.corners.over >= 50 ? "OVER" : "UNDER"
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
    const line = c[key.toLowerCase()].line;
    const real = tot[key === "CARDS" ? "cards" : key.toLowerCase()];
    const actualText = real == null ? unknown : (real > line ? "Más de " + line + " (" + real + " reales)" : "Menos de " + line + " (" + real + " reales)");
    rows.push(makeHRow(key, "OVER", label + " > " + line, c[key.toLowerCase()].over, actualText, actuals[key], picks[key]));
    rows.push(makeHRow(key, "UNDER", label + " < " + line, c[key.toLowerCase()].under, actualText, actuals[key], picks[key]));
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
    if (compCode !== "LIGAPRO") {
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
      note: "Reconstruido solo con partidos anteriores y cuotas pre-partido cuando existen, usando el motor central (ventanas temporada/10/5, local/visitante, Elo y Dixon-Coles). El 1X2 mezcla 50% con la probabilidad justa del mercado."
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
    if (competition === "LIGAPRO") {
      return res.json({
        competition, from: "", to: "",
        summary: { total: 0, hit1X2: 0, acc1X2: 0, hitBTTS: 0, accBTTS: 0, hitOU25: 0, accOU25: 0 },
        rows: [],
        note: "LigaPro se analiza desde la selección de partidos pasados (temporada 2024)."
      });
    }
    if (!ensureFD(res)) return;
    const n = clampB(parseInt(days, 10) || 60, 7, 400);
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
      const totalsPick = analysis.confidence?.pick || null;
      const hitTotals = totalsPick === "BTTS_SI" ? bttsActual === "SI"
        : totalsPick === "BTTS_NO" ? bttsActual === "NO"
        : totalsPick === "OU25_OVER" ? ouActual === "OVER"
        : totalsPick === "OU25_UNDER" ? ouActual === "UNDER"
        : null;
      evaluations.push(evaluateFootballMatch(analysis.projection, { home: hg, away: ag }));

      // Líneas del parley: equipo que marca, 1ª mitad y totales alternativos.
      // football-data.org sí entrega el descanso, así que se pueden comprobar.
      const teamHomeProb = Number(g.lambdaH) > 0 ? 1 - Math.exp(-Number(g.lambdaH)) : null;
      const teamAwayProb = Number(g.lambdaA) > 0 ? 1 - Math.exp(-Number(g.lambdaA)) : null;
      const totalLambda = Number(g.lambdaH) + Number(g.lambdaA);
      const halfLambda = totalLambda * PARLAY_HALF_SHARE;
      const fh05Prob = totalLambda > 0 ? poissonAtLeast(halfLambda, 1) : null;
      const fh15Prob = totalLambda > 0 ? poissonAtLeast(halfLambda, 2) : null;
      const teamHomePred = teamHomeProb == null ? null : teamHomeProb >= 0.5 ? "SI" : "NO";
      const teamAwayPred = teamAwayProb == null ? null : teamAwayProb >= 0.5 ? "SI" : "NO";
      const teamHomeActual = hg >= 1 ? "SI" : "NO";
      const teamAwayActual = ag >= 1 ? "SI" : "NO";
      const htH = m.score?.halfTime?.home;
      const htA = m.score?.halfTime?.away;
      const hasHalf = Number.isFinite(Number(htH)) && Number.isFinite(Number(htA));
      const fhTotal = hasHalf ? Number(htH) + Number(htA) : null;
      const fh05Pred = fh05Prob == null ? null : fh05Prob >= 0.5 ? "OVER" : "UNDER";
      const fh15Pred = fh15Prob == null ? null : fh15Prob >= 0.5 ? "OVER" : "UNDER";
      const fh05Actual = hasHalf ? (fhTotal >= 1 ? "OVER" : "UNDER") : null;
      const fh15Actual = hasHalf ? (fhTotal >= 2 ? "OVER" : "UNDER") : null;
      const over15Pred = g.over15 >= 50 ? "OVER" : "UNDER";
      const over15Actual = (hg + ag) >= 2 ? "OVER" : "UNDER";
      const over35Pred = g.over35 >= 50 ? "OVER" : "UNDER";
      const over35Actual = (hg + ag) >= 4 ? "OVER" : "UNDER";
      rows.push({
        date: m.utcDate,
        match: `${m.homeTeam?.name || "Local"} vs ${m.awayTeam?.name || "Visitante"}`,
        score: `${hg}-${ag}`,
        pick, actual, hit1X2: pick === actual,
        pickModel, hit1X2Model: pickModel === actual,
        confidence: analysis.confidence?.score ?? null,
        confidenceLabel: analysis.confidence?.label ?? "Sin datos",
        confidenceAgreement: analysis.confidence?.agreement ?? null,
        totalsPick,
        totalsPickName: analysis.confidence?.pickName ?? null,
        totalsProb: analysis.confidence?.probability ?? null,
        hitTotals,
        usedMarket: Boolean(marketOdds),
        probs: { L: Number(p.home.toFixed(1)), E: Number(p.draw.toFixed(1)), V: Number(p.away.toFixed(1)) },
        modelProbs: { L: Number(pm.home.toFixed(1)), E: Number(pm.draw.toFixed(1)), V: Number(pm.away.toFixed(1)) },
        lambdaH: Number(g.lambdaH.toFixed(2)),
        lambdaA: Number(g.lambdaA.toFixed(2)),
        bttsPred, bttsActual, hitBTTS: bttsPred === bttsActual, bttsProb: Number(g.bttsYes.toFixed(1)),
        ouPred, ouActual, hitOU25: ouPred === ouActual, overProb: Number(g.over25.toFixed(1)),
        teamHomeProb: teamHomeProb == null ? null : Number((teamHomeProb * 100).toFixed(1)),
        teamHomePred, teamHomeActual, hitTeamHome: teamHomePred == null ? null : teamHomePred === teamHomeActual,
        teamAwayProb: teamAwayProb == null ? null : Number((teamAwayProb * 100).toFixed(1)),
        teamAwayPred, teamAwayActual, hitTeamAway: teamAwayPred == null ? null : teamAwayPred === teamAwayActual,
        fh05Prob: fh05Prob == null ? null : Number((fh05Prob * 100).toFixed(1)),
        fh05Pred, fh05Actual, hitFH05: fh05Pred == null || !hasHalf ? null : fh05Pred === fh05Actual,
        fh15Prob: fh15Prob == null ? null : Number((fh15Prob * 100).toFixed(1)),
        fh15Pred, fh15Actual, hitFH15: fh15Pred == null || !hasHalf ? null : fh15Pred === fh15Actual,
        fhTotal,
        over15Pred, over15Actual, hitOver15: over15Pred === over15Actual,
        over15Prob: Number(g.over15.toFixed(1)),
        over35Pred, over35Actual, hitOver35: over35Pred === over35Actual,
        over35Prob: Number(g.over35.toFixed(1)),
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
    const teamHomeRows = rows.filter(r => r.hitTeamHome != null);
    const teamAwayRows = rows.filter(r => r.hitTeamAway != null);
    const fhRows = rows.filter(r => r.hitFH05 != null);
    const over15Rows = rows.filter(r => r.hitOver15 != null);
    const over35Rows = rows.filter(r => r.hitOver35 != null);
    const brierFrom = (list, probKey, hitKey) => {
      const valid = list.filter(r => r[hitKey] != null && Number.isFinite(Number(r[probKey])));
      if (!valid.length) return null;
      return round(valid.reduce((a, r) => {
        const prob = Number(r[probKey]) / 100;
        return a + (prob - (r[hitKey] ? 1 : 0)) ** 2;
      }, 0) / valid.length, 4);
    };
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
      accOU25: hitPct(rows.filter(r => r.hitOU25).length, rows.length),
      hitTotals: rows.filter(r => r.hitTotals).length,
      accTotals: hitPct(rows.filter(r => r.hitTotals).length, rows.length),
      hitTeamHome: teamHomeRows.filter(r => r.hitTeamHome).length,
      accTeamHome: hitPct(teamHomeRows.filter(r => r.hitTeamHome).length, teamHomeRows.length),
      brierTeamHome: brierFrom(teamHomeRows, "teamHomeProb", "hitTeamHome"),
      hitTeamAway: teamAwayRows.filter(r => r.hitTeamAway).length,
      accTeamAway: hitPct(teamAwayRows.filter(r => r.hitTeamAway).length, teamAwayRows.length),
      brierTeamAway: brierFrom(teamAwayRows, "teamAwayProb", "hitTeamAway"),
      fhSample: fhRows.length,
      hitFH05: fhRows.filter(r => r.hitFH05).length,
      accFH05: hitPct(fhRows.filter(r => r.hitFH05).length, fhRows.length),
      brierFH05: brierFrom(fhRows, "fh05Prob", "hitFH05"),
      hitFH15: fhRows.filter(r => r.hitFH15).length,
      accFH15: hitPct(fhRows.filter(r => r.hitFH15).length, fhRows.length),
      brierFH15: brierFrom(fhRows, "fh15Prob", "hitFH15"),
      hitOver15: over15Rows.filter(r => r.hitOver15).length,
      accOver15: hitPct(over15Rows.filter(r => r.hitOver15).length, over15Rows.length),
      brierOver15: brierFrom(over15Rows, "over15Prob", "hitOver15"),
      hitOver35: over35Rows.filter(r => r.hitOver35).length,
      accOver35: hitPct(over35Rows.filter(r => r.hitOver35).length, over35Rows.length),
      brierOver35: brierFrom(over35Rows, "over35Prob", "hitOver35"),
      confidenceBins: confidenceBins(rows.map(r => ({ confidence: r.confidence, hit: r.hitTotals })))
    };
    s.metrics = aggregateEvaluations(evaluations);
    res.json({
      competition,
      from: toDateStr(from),
      to: toDateStr(to),
      summary: s,
      note: (withOdds.length
        ? `1X2 mezcla el modelo con cuotas justas de ${withOdds.length} partidos. La columna "modelo" es la estimación sin mercado. `
        : "No se encontraron cuotas de mercado para este rango; el 1X2 es solo del modelo. "),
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
      const ouActual = totalActual >= line ? "OVER" : "UNDER";
      evaluations.push(evaluateNbaMatch(projection, { home: g.scoreHome, away: g.scoreAway, line }));
      const confidence = nbaConfidence(projection, g.home.name, g.away.name, Math.min(hs.played || 0, as.played || 0));
      rows.push({
        date: g.date,
        match: `${g.home.name} vs ${g.away.name}`,
        score: `${g.scoreHome}-${g.scoreAway}`,
        pick, actual, hitWinner: pick === actual,
        winProb: Number(homeWin.toFixed(1)),
        confidence: confidence.score,
        confidenceLabel: confidence.label,
        expectedTotal: Number(projection.expected.total.toFixed(1)),
        totalActual,
        line,
        ouPred, ouActual, hitOU: ouPred === ouActual,
        inputs: debug ? {
          match: `${g.home.name} vs ${g.away.name}`,
          date: g.date,
          home: hs, away: as, league,
          actual: { home: g.scoreHome, away: g.scoreAway }
        } : undefined
      });
    }
    const s = {
      total: rows.length,
      hitWinner: rows.filter(r => r.hitWinner).length,
      accWinner: hitPct(rows.filter(r => r.hitWinner).length, rows.length),
      hitOU: rows.filter(r => r.hitOU).length,
      accOU: hitPct(rows.filter(r => r.hitOU).length, rows.length),
      confidenceBins: confidenceBins(rows.map(r => ({ confidence: r.confidence, hit: r.hitWinner })))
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
    confidenceBins: confidenceBins(played.map(r => ({ confidence: r.pickProb * 100, hit: r.hit }))),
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
    const leagueAvgPoints = completed.length
      ? completed.reduce((a, e) => a + e.scoreHome + e.scoreAway, 0) / (completed.length * 2)
      : 114;
    const history = new Map();
    const evaluations = { PTS: [], REB: [], AST: [] };
    const availability = { projected: 0, played: 0, dnp: 0 };
    const evalStart = Math.max(0, historyWindow.length - games);

    historyWindow.forEach((g, index) => {
      const detail = details[index];
      const evaluating = index >= evalStart;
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
      confidenceBins: confidenceBins(
        ["PTS", "REB", "AST"].flatMap(key => evaluations[key]
          .filter(r => r.actual != null)
          .map(r => ({ confidence: r.pickProb * 100, hit: r.hit })))
      ),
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

app.listen(PORT, () => {
  console.log(`FutbolStats Calc corriendo en http://localhost:${PORT}`);
  // Precalienta el parley en segundo plano: si hay caché en disco responde
  // rápido y deja listo el resultado para el primer clic del usuario.
  setTimeout(() => {
    fetch(`http://localhost:${PORT}/api/parlay/football?days=2`)
      .then(r => r.text())
      .catch(() => {});
  }, 4000);
});




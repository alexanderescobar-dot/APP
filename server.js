import express from "express";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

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

function getCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) { cache.delete(key); return null; }
  return hit.value;
}
function setCache(key, value) { cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS }); }

async function fd(pathname) {
  const key = `fd:${pathname}`;
  const cached = getCache(key);
  if (cached) return cached;
  const res = await fetch(`${FD_BASE}${pathname}`, { headers: { "X-Auth-Token": TOKEN } });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) { const err = new Error(data.message || data.error || `football-data.org ${res.status}`); err.status = res.status; err.details = data; throw err; }
  setCache(key, data);
  return data;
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

app.get("/api/health", (req, res) => res.json({
  ok: true,
  hasFDToken: !!TOKEN && TOKEN !== "PEGA_AQUI_TU_TOKEN",
  hasAFKey: !!AF_KEY && AF_KEY !== "PEGA_AQUI_TU_KEY",
  hasOpenAI: !!process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== "PEGA_AQUI_TU_KEY_OPENAI"
}));

function ensureFD(res) {
  if (!TOKEN || TOKEN === "PEGA_AQUI_TU_TOKEN") { res.status(500).json({ error: "Falta FOOTBALL_DATA_TOKEN en .env" }); return false; }
  return true;
}
function ensureAF(res) {
  if (!AF_KEY || AF_KEY === "PEGA_AQUI_TU_KEY") { res.status(500).json({ error: "Falta API_FOOTBALL_KEY en .env para LigaPro" }); return false; }
  return true;
}

app.get("/api/competitions", async (req, res) => {
  try {
    const result = [];
    if (TOKEN && TOKEN !== "PEGA_AQUI_TU_TOKEN") {
      const data = await fd("/competitions");
      const allowed = new Set(["TIER_ONE"]);
      for (const c of (data.competitions || [])) {
        if (allowed.has(c.plan) && (c.type === "LEAGUE" || c.type === "CUP")) {
          result.push({ id: String(c.code || c.id), name: c.name, code: c.code, area: c.area?.name, emblem: c.emblem, source: "fd" });
        }
      }
    }
    if (AF_KEY && AF_KEY !== "PEGA_AQUI_TU_KEY") {
      result.push({ id: "LIGAPRO", name: "LigaPro Serie A", code: "LIGAPRO", area: "Ecuador", emblem: null, source: "af" });
    }
    res.json({ competitions: result });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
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

function computeTeamStatsFD(teamId, matches, teamName) {
  const finished = (matches || []).filter(m => m.status === "FINISHED" || m.status === "AWARDED");
  const last = finished.slice(-5);
  let wins=0, draws=0, losses=0, gf=0, ga=0; const form = [];
  for (const m of last) {
    const isHome = m.homeTeam?.id === teamId;
    const gFor = isHome ? m.score?.fullTime?.home : m.score?.fullTime?.away;
    const gAgainst = isHome ? m.score?.fullTime?.away : m.score?.fullTime?.home;
    if (gFor == null || gAgainst == null) continue;
    gf += gFor; ga += gAgainst;
    if (gFor > gAgainst) { wins++; form.push("G"); }
    else if (gFor < gAgainst) { losses++; form.push("P"); }
    else { draws++; form.push("E"); }
  }
  const played = wins + draws + losses;
  return { name: teamName, played, wins, draws, losses, gf, ga, avgGF: played ? gf/played:0, avgGA: played ? ga/played:0, winPct: played ? wins/played*100:0, drawPct: played ? draws/played*100:0, lossPct: played ? losses/played*100:0, form: form.join("-") || "N/A", sourceMatches: played };
}

function computeTeamStatsAF(teamId, fixtures, teamName) {
  const finished = (fixtures || []).filter(f => ["FT","AET","PEN"].includes(f.fixture?.status?.short)).sort((a,b)=> new Date(a.fixture.date)-new Date(b.fixture.date));
  const last = finished.slice(-5);
  let wins=0, draws=0, losses=0, gf=0, ga=0; const form = [];
  for (const f of last) {
    const isHome = f.teams?.home?.id === teamId;
    const gFor = isHome ? f.goals?.home : f.goals?.away;
    const gAgainst = isHome ? f.goals?.away : f.goals?.home;
    if (gFor == null || gAgainst == null) continue;
    gf += gFor; ga += gAgainst;
    if (gFor > gAgainst) { wins++; form.push("G"); }
    else if (gFor < gAgainst) { losses++; form.push("P"); }
    else { draws++; form.push("E"); }
  }
  const played = wins + draws + losses;
  return { name: teamName, played, wins, draws, losses, gf, ga, avgGF: played ? gf/played:0, avgGA: played ? ga/played:0, winPct: played ? wins/played*100:0, drawPct: played ? draws/played*100:0, lossPct: played ? losses/played*100:0, form: form.join("-") || "N/A", sourceMatches: played };
}

app.get("/api/match-analysis", async (req, res) => {
  try {
    const { matchId, competition } = req.query;
    if (!matchId) return res.status(400).json({ error: "matchId requerido" });

    if (competition === "LIGAPRO") {
      if (!ensureAF(res)) return;
      const fx = await af(`/fixtures?id=${encodeURIComponent(matchId)}`);
      const f = fx.response?.[0];
      if (!f) return res.status(404).json({ error: "Partido no encontrado en API-Football" });
      const homeId = f.teams?.home?.id; const awayId = f.teams?.away?.id;
      const homeName = f.teams?.home?.name || "Local"; const awayName = f.teams?.away?.name || "Visitante";
      const [homeFx, awayFx] = await Promise.all([
        af(`/fixtures?team=${homeId}&league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&last=10`),
        af(`/fixtures?team=${awayId}&league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&last=10`)
      ]);
      const home = computeTeamStatsAF(homeId, homeFx.response || [], homeName);
      const away = computeTeamStatsAF(awayId, awayFx.response || [], awayName);
      const defaults = getDefaults("LIGAPRO");
      return res.json({
        match: { id: f.fixture?.id, utcDate: f.fixture?.date, status: f.fixture?.status?.short, venue: f.fixture?.venue?.name, competition: { name: "LigaPro Serie A", code: "LIGAPRO" }, homeTeam: { id: homeId, name: homeName, crest: f.teams?.home?.logo }, awayTeam: { id: awayId, name: awayName, crest: f.teams?.away?.logo } },
        home, away,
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
    const [homeData, awayData] = await Promise.all([
      fd(`/teams/${homeId}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&limit=20`),
      fd(`/teams/${awayId}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&limit=20`)
    ]);
    const home = computeTeamStatsFD(homeId, homeData.matches || [], homeName);
    const away = computeTeamStatsFD(awayId, awayData.matches || [], awayName);
    const defaults = getDefaults(m.competition?.code);
    res.json({
      match: { id: m.id, utcDate: m.utcDate, status: m.status, venue: m.venue, competition: m.competition, homeTeam: m.homeTeam, awayTeam: m.awayTeam },
      home, away,
      estimated: { source: "estimated", competitionCode: m.competition?.code || "DEFAULT", note: "Valores estimados por promedio de competición. Editables manualmente.", home: { ...defaults }, away: { ...defaults } }
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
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
  const data = await Promise.all(months.map(m => espn(`/scoreboard?dates=${yyyymm(m)}`)));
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

async function espnBoxStats(eventId, teamId) {
  const data = await espn(`/summary?event=${encodeURIComponent(eventId)}`);
  const t = (data.boxscore?.teams || []).find(x => String(x.team?.id) === String(teamId));
  if (!t) return null;
  return {
    eventId, teamId,
    threePT: boxStat(t, "threePointFieldGoalsMade-threePointFieldGoalsAttempted"),
    rebounds: boxStat(t, "totalRebounds"),
    assists: boxStat(t, "assists"),
    steals: boxStat(t, "steals")
  };
}

function avgOr(values, fallback) {
  const valid = values.filter(v => v != null && !isNaN(v));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : fallback;
}

function computeEspnTeamStats(teamId, events, teamName, boxes = []) {
  const games = (events || []).filter(e => e.completed && (String(e.home?.id) === String(teamId) || String(e.away?.id) === String(teamId))).slice(-5);
  let wins = 0, losses = 0, pf = 0, pa = 0; const form = [];
  for (const g of games) {
    const isHome = String(g.home?.id) === String(teamId);
    const ptsFor = isHome ? g.scoreHome : g.scoreAway;
    const ptsAgainst = isHome ? g.scoreAway : g.scoreHome;
    if (ptsFor == null || ptsAgainst == null) continue;
    pf += ptsFor; pa += ptsAgainst;
    if (ptsFor > ptsAgainst) { wins++; form.push("G"); }
    else { losses++; form.push("P"); }
  }
  const played = wins + losses;
  const mine = boxes.filter(b => String(b.teamId) === String(teamId));
  return {
    name: teamName, played, wins, losses, draws: 0, pf, pa,
    avgPF: played ? pf / played : NBA_DEFAULTS.pointsFor,
    avgPA: played ? pa / played : NBA_DEFAULTS.pointsAgainst,
    winPct: played ? (wins / played) * 100 : 50,
    form: form.join("-") || "N/A",
    sourceMatches: played,
    threePT: avgOr(mine.map(b => b.threePT), NBA_DEFAULTS.threePT),
    steals: avgOr(mine.map(b => b.steals), NBA_DEFAULTS.steals),
    rebounds: avgOr(mine.map(b => b.rebounds), NBA_DEFAULTS.rebounds),
    assists: avgOr(mine.map(b => b.assists), NBA_DEFAULTS.assists),
    statsSource: mine.length ? "real" : "estimated"
  };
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
    const lastFor = id => prior.filter(e => String(e.home?.id) === String(id) || String(e.away?.id) === String(id)).slice(-5);
    const homeLast = lastFor(g.home.id);
    const awayLast = lastFor(g.away.id);
    const boxes = await Promise.all([
      ...homeLast.map(e => espnBoxStats(e.id, g.home.id)),
      ...awayLast.map(e => espnBoxStats(e.id, g.away.id))
    ]);
    const home = computeEspnTeamStats(g.home.id, homeLast, g.home.name, boxes);
    const away = computeEspnTeamStats(g.away.id, awayLast, g.away.name, boxes);
    const real = home.statsSource === "real" && away.statsSource === "real";
    res.json({
      game: { id: g.id, utcDate: g.date, status: g.state, competition: { name: "NBA", code: "NBA" }, homeTeam: g.home, awayTeam: g.away },
      home, away,
      estimated: {
        source: real ? "real" : "estimated",
        note: real
          ? "Promedios reales de los últimos 5 juegos (ESPN). Puedes editarlos manualmente."
          : "Algunos stats no estaban disponibles y se usaron promedios NBA. Puedes editarlos manualmente.",
        home: { threePT: home.threePT, steals: home.steals, rebounds: home.rebounds, assists: home.assists },
        away: { threePT: away.threePT, steals: away.steals, rebounds: away.rebounds, assists: away.assists }
      }
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

function clampB(n, min, max) { return Math.max(min, Math.min(max, n)); }

function poissonB(k, lambda) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function footballModel(a, b) {
  const gdA = clampB((a.avgGF - a.avgGA + 3) / 6, 0, 1);
  const gdB = clampB((b.avgGF - b.avgGA + 3) / 6, 0, 1);
  const sa = (a.played ? a.wins / a.played : 0) * 0.45 + gdA * 0.35 + (a.played ? (a.wins * 3 + a.draws) / (a.played * 3) : 0) * 0.20;
  const sb = (b.played ? b.wins / b.played : 0) * 0.45 + gdB * 0.35 + (b.played ? (b.wins * 3 + b.draws) / (b.played * 3) : 0) * 0.20;
  const sh = sa + 0.03;
  const drawProb = clampB(((a.played ? a.draws / a.played : 0) + (b.played ? b.draws / b.played : 0)) / 2 * 100, 18, 35);
  const remaining = 100 - drawProb;
  const total = sh + sb || 1;
  const home = remaining * (sh / total);
  const away = remaining - home;
  const sum = home + drawProb + away;
  return { home: home / sum * 100, draw: drawProb / sum * 100, away: away / sum * 100 };
}

function goalModelB(a, b) {
  const lh = Math.max(0.05, a.avgGF * 0.7 + b.avgGA * 0.3);
  const la = Math.max(0.05, b.avgGF * 0.7 + a.avgGA * 0.3);
  const ph = [], pa = [];
  for (let i = 0; i <= 10; i++) { ph.push(poissonB(i, lh)); pa.push(poissonB(i, la)); }
  let btts = 0, under25 = 0;
  for (let h = 0; h <= 10; h++) {
    for (let aw = 0; aw <= 10; aw++) {
      const p = ph[h] * pa[aw];
      if (h >= 1 && aw >= 1) btts += p;
      if (h + aw <= 2) under25 += p;
    }
  }
  return { bttsYes: btts * 100, over25: (1 - under25) * 100 };
}

function normalCdfB(x) {
  const z = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + (x < 0 ? -erf : erf));
}

function nbaModel(a, b) {
  const expHome = (a.avgPF + b.avgPA) / 2;
  const expAway = (b.avgPF + a.avgPA) / 2;
  const homeWin = clampB(normalCdfB((expHome - expAway) / 12) * 100, 1, 99);
  return { expHome, expAway, total: expHome + expAway, homeWin, awayWin: 100 - homeWin };
}

function hitPct(hits, total) { return total ? Number((hits / total * 100).toFixed(1)) : 0; }

app.get("/api/backtest/football", async (req, res) => {
  try {
    if (!ensureFD(res)) return;
    const { competition = "PL", days = "60" } = req.query;
    const n = clampB(parseInt(days, 10) || 60, 7, 120);
    const to = new Date();
    const from = new Date(to); from.setDate(from.getDate() - n);
    const data = await fd(`/competitions/${encodeURIComponent(competition)}/matches?status=FINISHED&dateFrom=${toDateStr(from)}&dateTo=${toDateStr(to)}`);
    const matches = (data.matches || [])
      .filter(m => m.score?.fullTime?.home != null && m.score?.fullTime?.away != null)
      .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));
    const rows = [];
    for (const m of matches) {
      const hid = m.homeTeam?.id, aid = m.awayTeam?.id;
      if (!hid || !aid) continue;
      const prior = matches.filter(x => new Date(x.utcDate) < new Date(m.utcDate));
      const hs = computeTeamStatsFD(hid, prior, m.homeTeam?.name || "Local");
      const as = computeTeamStatsFD(aid, prior, m.awayTeam?.name || "Visitante");
      if (!hs.played || !as.played) continue;
      const p = footballModel(hs, as);
      const g = goalModelB(hs, as);
      const pick = p.home >= p.draw && p.home >= p.away ? "L" : p.draw >= p.away ? "E" : "V";
      const hg = m.score.fullTime.home, ag = m.score.fullTime.away;
      const actual = hg > ag ? "L" : hg < ag ? "V" : "E";
      const bttsPred = g.bttsYes >= 50 ? "SI" : "NO";
      const bttsActual = (hg >= 1 && ag >= 1) ? "SI" : "NO";
      const ouPred = g.over25 >= 50 ? "OVER" : "UNDER";
      const ouActual = (hg + ag) >= 3 ? "OVER" : "UNDER";
      rows.push({
        date: m.utcDate,
        match: `${m.homeTeam?.name || "Local"} vs ${m.awayTeam?.name || "Visitante"}`,
        score: `${hg}-${ag}`,
        pick, actual, hit1X2: pick === actual,
        probs: { L: Number(p.home.toFixed(1)), E: Number(p.draw.toFixed(1)), V: Number(p.away.toFixed(1)) },
        bttsPred, bttsActual, hitBTTS: bttsPred === bttsActual, bttsProb: Number(g.bttsYes.toFixed(1)),
        ouPred, ouActual, hitOU25: ouPred === ouActual, overProb: Number(g.over25.toFixed(1))
      });
    }
    const s = {
      total: rows.length,
      hit1X2: rows.filter(r => r.hit1X2).length,
      acc1X2: hitPct(rows.filter(r => r.hit1X2).length, rows.length),
      hitBTTS: rows.filter(r => r.hitBTTS).length,
      accBTTS: hitPct(rows.filter(r => r.hitBTTS).length, rows.length),
      hitOU25: rows.filter(r => r.hitOU25).length,
      accOU25: hitPct(rows.filter(r => r.hitOU25).length, rows.length)
    };
    res.json({ competition, from: toDateStr(from), to: toDateStr(to), summary: s, rows: rows.slice(-60).reverse() });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

app.get("/api/backtest/nba", async (req, res) => {
  try {
    const line = Number(req.query.line) || 220.5;
    const events = await espnEvents(1, 0);
    const completed = events.filter(e => e.completed && e.scoreHome != null && e.scoreAway != null)
      .sort((a, b) => new Date(a.date) - new Date(b.date));
    const rows = [];
    for (const g of completed) {
      const prior = completed.filter(x => new Date(x.date) < new Date(g.date));
      const hs = computeEspnTeamStats(g.home.id, prior, g.home.name, []);
      const as = computeEspnTeamStats(g.away.id, prior, g.away.name, []);
      if (!hs.played || !as.played) continue;
      const p = nbaModel(hs, as);
      const pick = p.homeWin >= 50 ? "L" : "V";
      const actual = g.scoreHome > g.scoreAway ? "L" : "V";
      const ouPred = p.total >= line ? "OVER" : "UNDER";
      const totalActual = g.scoreHome + g.scoreAway;
      const ouActual = totalActual >= line ? "OVER" : "UNDER";
      rows.push({
        date: g.date,
        match: `${g.home.name} vs ${g.away.name}`,
        score: `${g.scoreHome}-${g.scoreAway}`,
        pick, actual, hitWinner: pick === actual,
        winProb: Number(p.homeWin.toFixed(1)),
        expectedTotal: Number(p.total.toFixed(1)),
        totalActual,
        line,
        ouPred, ouActual, hitOU: ouPred === ouActual
      });
    }
    const s = {
      total: rows.length,
      hitWinner: rows.filter(r => r.hitWinner).length,
      accWinner: hitPct(rows.filter(r => r.hitWinner).length, rows.length),
      hitOU: rows.filter(r => r.hitOU).length,
      accOU: hitPct(rows.filter(r => r.hitOU).length, rows.length)
    };
    res.json({ line, summary: s, rows: rows.slice(-60).reverse() });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

const OPENAI_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";

app.post("/api/ai/screenshot", async (req, res) => {
  try {
    if (!OPENAI_KEY || OPENAI_KEY === "PEGA_AQUI_TU_KEY_OPENAI") {
      return res.status(500).json({ error: "Falta OPENAI_API_KEY en .env para leer capturas con IA." });
    }
    const { image, note = "" } = req.body || {};
    if (!image || !String(image).startsWith("data:image/")) {
      return res.status(400).json({ error: "Debes adjuntar una imagen (PNG/JPG)." });
    }
    const prompt = "Analiza la captura de pantalla de un análisis deportivo. Extrae TODAS las líneas visibles y el porcentaje asociado a cada una. No inventes porcentajes: si no aparece, usa null. Devuelve SOLO JSON con esta forma: {\"lines\":[{\"label\":\"Nombre de la línea\",\"percent\":\"70%\",\"raw\":\"texto original\"}],\"note\":\"Observación breve\"}. Contexto adicional del usuario: " + note;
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
      return res.status(response.status).json({ error: data.error?.message || `OpenAI ${response.status}` });
    }
    const content = data.choices?.[0]?.message?.content || "";
    const cleaned = String(content).replace(/```json/gi, "").replace(/```/g, "").trim();
    let parsed; try { parsed = JSON.parse(cleaned); } catch { return res.status(502).json({ error: "La IA no devolvió JSON válido.", raw: content.slice(0, 600) }); }
    const lines = (parsed.lines || []).map(l => ({
      label: String(l.label || l.linea || l.name || ""),
      percent: String(l.percent ?? l.porcentaje ?? l.value ?? ""),
      raw: String(l.raw || l.texto || "")
    }));
    res.json({ lines, note: String(parsed.note || parsed.nota || "") });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

app.listen(PORT, () => { console.log(`FutbolStats Calc corriendo en http://localhost:${PORT}`); });




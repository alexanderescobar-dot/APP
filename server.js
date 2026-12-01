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
  return { name: teamName, played, wins, draws, losses, gf, ga, avgGF: played ? gf/played:0, avgGA: played ? ga/played:0, winPct: played ? wins/played*100:0, drawPct: played ? draws/played*100:0, lossPct: played ? losses/played*100:0, form: form.join("-") || "N/A", formRatio: parseFormRatio(form.join("-")), sourceMatches: played };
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
  return { name: teamName, played, wins, draws, losses, gf, ga, avgGF: played ? gf/played:0, avgGA: played ? ga/played:0, winPct: played ? wins/played*100:0, drawPct: played ? draws/played*100:0, lossPct: played ? losses/played*100:0, form: form.join("-") || "N/A", formRatio: parseFormRatio(form.join("-")), sourceMatches: played };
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
        af(`/fixtures?team=${homeId}&league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&from=2024-01-01&to=2024-12-31`),
        af(`/fixtures?team=${awayId}&league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&from=2024-01-01&to=2024-12-31`)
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

/* ---------- Reconstrucción de un partido ya jugado ---------- */

function strengthExact(t) {
  const gd = clampB((t.avgGF - t.avgGA + 3) / 6, 0, 1);
  const win = t.played ? t.wins / t.played : 0;
  return win * 0.45 + gd * 0.35 + (t.formRatio || 0) * 0.20;
}

function calc1X2Exact(a, b) {
  const sa = strengthExact(a) + 0.03;
  const sb = strengthExact(b);
  const avgDraw = ((a.played ? a.draws / a.played : 0) + (b.played ? b.draws / b.played : 0)) / 2;
  const drawProb = clampB(avgDraw * 100, 18, 35);
  const remaining = 100 - drawProb;
  const total = sa + sb || 1;
  const homeProb = remaining * (sa / total);
  const awayProb = remaining - homeProb;
  const sum = homeProb + drawProb + awayProb;
  return { home: homeProb / sum * 100, draw: drawProb / sum * 100, away: awayProb / sum * 100 };
}

function poissonOverExact(lambda, line) {
  const threshold = Math.floor(line);
  let cum = 0;
  for (let k = 0; k <= threshold; k++) cum += poissonB(k, lambda);
  return { over: (1 - cum) * 100, under: cum * 100 };
}

function goalMarketsExact(a, b) {
  const lambdaH = Math.max(0.05, a.avgGF * 0.7 + b.avgGA * 0.3);
  const lambdaA = Math.max(0.05, b.avgGF * 0.7 + a.avgGA * 0.3);
  const maxGoals = 10;
  const pH = [], pA = [];
  for (let i = 0; i <= maxGoals; i++) { pH.push(poissonB(i, lambdaH)); pA.push(poissonB(i, lambdaA)); }
  const totalDist = Array(21).fill(0);
  let bttsYes = 0;
  for (let h = 0; h <= maxGoals; h++) {
    for (let aw = 0; aw <= maxGoals; aw++) {
      const p = pH[h] * pA[aw];
      const t = h + aw;
      if (t <= 20) totalDist[t] += p;
      if (h >= 1 && aw >= 1) bttsYes += p;
    }
  }
  let under15 = 0, under25 = 0;
  for (let t = 0; t <= 20; t++) {
    if (t <= 1) under15 += totalDist[t];
    if (t <= 2) under25 += totalDist[t];
  }
  return {
    lambdaH, lambdaA, expectedTotal: lambdaH + lambdaA,
    bttsYes: bttsYes * 100, bttsNo: (1 - bttsYes) * 100,
    over15: (1 - under15) * 100, under15: under15 * 100,
    over25: (1 - under25) * 100, under25: under25 * 100
  };
}

function buildFootballAnalysis(a, b, defaults, lines) {
  const p1x2 = calc1X2Exact(a, b);
  const goals = goalMarketsExact(a, b);
  const est = {
    shots: defaults?.shots ?? 12.8, corners: defaults?.corners ?? 5.0,
    yellow: defaults?.yellow ?? 2.0, red: defaults?.red ?? 0.10
  };
  const expCards = est.yellow * 2 + est.red * 2;
  const expShots = est.shots * 2;
  const expCorners = est.corners * 2;
  const cards = { line: lines.cards, expected: expCards, ...poissonOverExact(Math.max(0.1, expCards), lines.cards) };
  const shots = { line: lines.shots, expected: expShots, ...poissonOverExact(Math.max(0.1, expShots), lines.shots) };
  const corners = { line: lines.corners, expected: expCorners, ...poissonOverExact(Math.max(0.1, expCorners), lines.corners) };
  return { p1x2, goals, counts: { cards, shots, corners }, expected: { homeGoals: goals.lambdaH, awayGoals: goals.lambdaA, totalGoals: goals.expectedTotal, cards: expCards, shots: expShots, corners: expCorners } };
}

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

function buildNbaRows(home, away, model, actualScores) {
  const hg = actualScores?.home, ag = actualScores?.away;
  if (hg == null || ag == null) return { rows: [], picks: {}, actuals: {}, expected: {}, totals: {} };
  const actualWinner = hg > ag ? "HOME" : "AWAY";
  const picks = { WINNER: model.homeWin >= 50 ? "HOME" : "AWAY" };
  const actuals = { WINNER: actualWinner };
  const rows = [
    makeHRow("WINNER", "HOME", "Gana " + (home.name || "local"), model.homeWin, actualWinner === "HOME" ? "Ganó local" : "Ganó visitante", actualWinner, picks.WINNER),
    makeHRow("WINNER", "AWAY", "Gana " + (away.name || "visitante"), model.awayWin, actualWinner === "HOME" ? "Ganó local" : "Ganó visitante", actualWinner, picks.WINNER)
  ];
  return {
    rows, picks, actuals,
    expected: { PTS: model.total },
    totals: { PTS: hg + ag }
  };
}

async function backtestNbaMatch(req, res) {
  const { matchId } = req.query;
  if (!matchId) return res.status(400).json({ error: "matchId requerido" });
  const events = await espnEvents(1, 0);
  const g = events.find(e => String(e.id) === String(matchId));
  if (!g) return res.status(404).json({ error: "Juego NBA no encontrado en el rango cargado" });
  const prior = events.filter(e => e.completed && new Date(e.date) < new Date(g.date));
  const lastFor = id => prior.filter(e => String(e.home?.id) === String(id) || String(e.away?.id) === String(id)).slice(-5);
  const home = computeEspnTeamStats(g.home.id, lastFor(g.home.id), g.home.name, []);
  const away = computeEspnTeamStats(g.away.id, lastFor(g.away.id), g.away.name, []);
  const model = nbaModel(home, away);
  const built = buildNbaRows(home, away, model, { home: g.scoreHome, away: g.scoreAway });
  return res.json({
    sport: "nba",
    match: { id: g.id, utcDate: g.date, status: "FINISHED", competition: { name: "NBA", code: "NBA" }, homeTeam: g.home, awayTeam: g.away },
    home, away,
    analysis: { model, expected: built.expected, picks: built.picks },
    actual: { home: g.scoreHome, away: g.scoreAway, totals: built.totals },
    actualStats: { source: "ESPN" },
    rows: built.rows,
    picks: built.picks,
    summary: summarizeBacktest(built.rows, built.picks, built.actuals),
    note: "Reconstruido solo con juegos anteriores al partido. Se muestra el ganador y el marcador final real."
  });
}

app.get("/api/backtest/match", async (req, res) => {
  try {
    const sport = req.query.sport || "football";
    if (sport === "nba") return await backtestNbaMatch(req, res);

    const { matchId, competition } = req.query;
    if (!matchId) return res.status(400).json({ error: "matchId requerido" });
    let matchInfo, home, away, compCode, actual;

    if (competition === "LIGAPRO") {
      if (!ensureAF(res)) return;
      const fx = await af(`/fixtures?id=${encodeURIComponent(matchId)}`);
      const f = fx.response?.[0];
      if (!f) return res.status(404).json({ error: "Partido LigaPro no encontrado" });
      const matchDate = new Date(f.fixture?.date);
      const hid = f.teams?.home?.id, aid = f.teams?.away?.id;
      if (!hid || !aid) return res.status(404).json({ error: "Equipos no resueltos" });
      const fromDate = new Date(matchDate); fromDate.setDate(fromDate.getDate() - 120);
      const range = `from=${toDateStr(fromDate)}&to=${toDateStr(matchDate)}`;
      const [hf, afx] = await Promise.all([
        af(`/fixtures?team=${hid}&league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&${range}`),
        af(`/fixtures?team=${aid}&league=${AF_LIGAPRO_ID}&season=${AF_LIGAPRO_SEASON}&${range}`)
      ]);
      const before = list => (list || []).filter(x => new Date(x.fixture?.date) < matchDate)
        .sort((a, b) => new Date(a.fixture?.date) - new Date(b.fixture?.date));
      home = computeTeamStatsAF(hid, before(hf.response), f.teams?.home?.name || "Local");
      away = computeTeamStatsAF(aid, before(afx.response), f.teams?.away?.name || "Visitante");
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
      const fromDate = new Date(matchDate); fromDate.setDate(fromDate.getDate() - 365);
      const dateRange = `dateFrom=${toDateStr(fromDate)}&dateTo=${toDateStr(matchDate)}`;
      const [hd, ad] = await Promise.all([
        fd(`/teams/${hid}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&${dateRange}&limit=50`),
        fd(`/teams/${aid}/matches?competitions=${encodeURIComponent(comp)}&status=FINISHED&${dateRange}&limit=50`)
      ]);
      const before = list => (list || []).filter(x => new Date(x.utcDate) < matchDate)
        .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate));
      home = computeTeamStatsFD(hid, before(hd.matches), m.homeTeam?.name || "Local");
      away = computeTeamStatsFD(aid, before(ad.matches), m.awayTeam?.name || "Visitante");
      compCode = m.competition?.code;
      matchInfo = { id: m.id, utcDate: m.utcDate, status: m.status, competition: m.competition, homeTeam: m.homeTeam, awayTeam: m.awayTeam, venue: m.venue };
      actual = { home: m.score?.fullTime?.home, away: m.score?.fullTime?.away };
    }

    if (actual.home == null || actual.away == null) return res.status(400).json({ error: "El partido todavía no tiene marcador final" });
    const stats = await espnActualFootballStats(matchInfo);
    const analysis = buildFootballAnalysis(home, away, getDefaults(compCode), { cards: 3.5, shots: 24.5, corners: 9.5 });
    analysis.names = { home: matchInfo.homeTeam?.name, away: matchInfo.awayTeam?.name };
    const built = buildFootballRows(analysis, actual, stats);
    res.json({
      sport: "football",
      match: matchInfo,
      home, away,
      analysis,
      actual,
      actualStats: stats,
      rows: built.rows,
      picks: built.picks,
      summary: summarizeBacktest(built.rows, built.picks, built.actuals),
      note: "Reconstruido solo con partidos anteriores. Tiros, córners y tarjetas reales se toman de ESPN cuando están disponibles."
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, details: e.details }); }
});

function hitPct(hits, total) { return total ? Number((hits / total * 100).toFixed(1)) : 0; }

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
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_FALLBACKS = (process.env.GEMINI_FALLBACK_MODELS || "gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3.8-flash")
  .split(",").map(m => m.trim()).filter(Boolean);

function aiPrompt(note = "") {
  return "Analiza la captura de pantalla de un análisis deportivo. Extrae TODAS las líneas visibles con su porcentaje o su cuota. Reglas: " +
    "1) percent: el porcentaje visible tal cual (ejemplo \"67%\"). " +
    "2) Si NO hay porcentaje pero SÍ hay cuota, calcula el porcentaje implícito = 100 / cuota y redondéalo a 1 decimal (ejemplo cuota 1.85 => \"54.1%\"), marcando calculated=true. " +
    "3) odds: la cuota visible como número (ejemplo 1.85), o null si no aparece. " +
    "4) No inventes datos: si no hay ni porcentaje ni cuota, percent=null y calculated=false. " +
    "Devuelve SOLO JSON con esta forma: {\"lines\":[{\"label\":\"Nombre de la línea\",\"percent\":\"70%\",\"odds\":null,\"calculated\":false,\"raw\":\"texto original\"}],\"note\":\"Observación breve\"}. " +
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
      percent,
      odds: Number.isFinite(oddsNumber) && oddsNumber > 1 ? oddsNumber : null,
      calculated,
      raw
    };
  });
  return { lines, note: String(parsed.note || parsed.nota || "") };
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
    res.json({ ...result, provider: hasGemini ? "gemini" : "openai", model });
  } catch (e) { res.status(e.status || 500).json({ error: e.message, raw: e.raw }); }
});

app.listen(PORT, () => { console.log(`FutbolStats Calc corriendo en http://localhost:${PORT}`); });




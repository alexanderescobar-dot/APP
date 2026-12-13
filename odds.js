/**
 * Cuotas gratuitas de football-data.co.uk.
 *
 * - fixtures.csv: próximos partidos (incluye cuotas de Bet365).
 * - mmz4281/<temporada>/<división>.csv: históricos por temporada.
 *
 * Las cuotas se usan como referencia de mercado: el motor mezcla su
 * probabilidad con la probabilidad justa (sin margen) para reducir el sesgo
 * del modelo. La mezcla nunca elimina la señal propia del partido.
 */

const BASE = "https://www.football-data.co.uk";
const HISTORY_TTL_MS = 6 * 60 * 60 * 1000;
const FIXTURES_TTL_MS = 10 * 60 * 1000;

const DIVISIONS = {
  PL: "E0",
  ELC: "E1",
  PD: "SP1",
  SA: "I1",
  BL1: "D1",
  FL1: "F1",
  DED: "N1",
  PPL: "P1",
  BSA: "B1",
  CL: "CL",
  EC: "EC",
  WC: "WC"
};

// Palabras que no distinguen a un equipo de otro.
const NOISE = new Set([
  "fc", "afc", "cf", "sc", "ac", "club", "cd", "ss", "as", "calcio", "de", "del",
  "the", "rc", "rcd", "ca", "ud", "sd", "fk", "sk", "bc", "ssc", "acf", "us",
  "cfc", "sv", "vfl", "vfb", "tsg", "fsv", "losc", "ogc", "aj", "stade"
]);

// Nombres cortos de football-data.co.uk -> nombre completo normalizado.
const ALIASES = {
  // Premier League / Championship
  wolves: "wolverhamptonwanderers", wolverhamptonwanderers: "wolverhamptonwanderers",
  manutd: "manchesterunited", manchesterunited: "manchesterunited",
  mancity: "manchestercity", manchestercity: "manchestercity",
  nottmforest: "nottinghamforest", nottinghamforest: "nottinghamforest",
  spurs: "tottenhamhotspur", tottenham: "tottenhamhotspur", tottenhamhotspur: "tottenhamhotspur",
  brighton: "brightonhovealbion", brightonhovealbion: "brightonhovealbion",
  westham: "westhamunited", westhamunited: "westhamunited",
  newcastle: "newcastleunited", newcastleunited: "newcastleunited",
  leeds: "leedsunited", leedsunited: "leedsunited",
  hull: "hullcity", hullcity: "hullcity",
  coventry: "coventrycity", coventrycity: "coventrycity",
  ipswich: "ipswichtown", ipswichtown: "ipswichtown",
  bournemouth: "afcbournemouth", afcbournemouth: "afcbournemouth",
  westbrom: "westbromwichalbion", westbromwichalbion: "westbromwichalbion",
  sheffieldweds: "sheffieldwednesday", sheffieldwednesday: "sheffieldwednesday",
  qpr: "queensparkrangers", queensparkrangers: "queensparkrangers",
  stoke: "stokecity", stokecity: "stokecity",
  swansea: "swanseacity", swanseacity: "swanseacity",
  cardiff: "cardiffcity", cardiffcity: "cardiffcity",
  derby: "derbycounty", derbycounty: "derbycounty",
  norwich: "norwichcity", norwichcity: "norwichcity",
  leicester: "leicestercity", leicestercity: "leicestercity",
  // La Liga
  athmadrid: "atleticomadrid", atlmadrid: "atleticomadrid", atleticomadrid: "atleticomadrid",
  athbilbao: "athleticbilbao", athleticbilbao: "athleticbilbao", athletic: "athleticbilbao",
  sociedad: "realsociedad", realsociedad: "realsociedad", realsociedadfutbol: "realsociedad",
  betis: "realbetis", realbetis: "realbetis", realbetisbalompie: "realbetis",
  celta: "celtavigo", celtavigo: "celtavigo",
  vallecano: "rayovallecano", rayovallecano: "rayovallecano",
  alaves: "deportivoalaves", deportivoalaves: "deportivoalaves",
  espanyol: "espanyol", espanyoldbarcelona: "espanyol",
  // Serie A
  inter: "intermilan", intermilan: "intermilan",
  milan: "acmilan", acmilan: "acmilan",
  verona: "hellasverona", hellasverona: "hellasverona",
  // Bundesliga
  monchengladbach: "borussiamonchengladbach", mgaldbach: "borussiamonchengladbach",
  borussiamonchengladbach: "borussiamonchengladbach",
  dortmund: "borussiadortmund", borussiadortmund: "borussiadortmund",
  leverkusen: "bayerleverkusen", bayerleverkusen: "bayerleverkusen",
  einfrankfurt: "eintrachtfrankfurt", eintrachtfrankfurt: "eintrachtfrankfurt",
  stuttgart: "vfbstuttgart", vfbstuttgart: "vfbstuttgart",
  bayern: "bayernmunich", bayernmunich: "bayernmunich", bayernmunchen: "bayernmunich",
  mainz: "mainz05", mainz05: "mainz05",
  // Ligue 1
  parissg: "parissaintgermain", parissaintgermain: "parissaintgermain",
  paris: "parisfc", parisfc: "parisfc",
  marseille: "olympiquemarseille", olympiquemarseille: "olympiquemarseille",
  lyon: "olympiquelyonnais", olympiquelyonnais: "olympiquelyonnais",
  rennes: "staderennais", staderennais: "staderennais",
  strasbourg: "strasbourgalsace", strasbourgalsace: "strasbourgalsace",
  brest: "stadebrestois", stadebrestois: "stadebrestois",
  auxerre: "ajauxerre", ajauxerre: "ajauxerre",
  angers: "angerssco", angerssco: "angerssco"
};

const historyCache = new Map();
let fixturesCache = null;

function stripName(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function teamLookupKey(value) {
  const words = stripName(value)
    .split(/\s+/)
    .filter(w => w && !NOISE.has(w) && !/^\d+$/.test(w));
  const key = words.join("");
  return ALIASES[key] || key;
}

function trigrams(value) {
  const out = new Set();
  const text = ` ${value} `;
  for (let i = 0; i < text.length - 2; i++) out.add(text.slice(i, i + 3));
  return out;
}

function similarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 0.92;
  const ga = trigrams(a), gb = trigrams(b);
  let shared = 0;
  for (const g of ga) if (gb.has(g)) shared++;
  return (2 * shared) / (ga.size + gb.size);
}

function dateOnly(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function parseCsvDate(value) {
  const parts = String(value || "").split("/");
  if (parts.length !== 3) return "";
  let year = parts[2];
  if (year.length === 2) year = "20" + year;
  return `${year}-${String(parts[1]).padStart(2, "0")}-${String(parts[0]).padStart(2, "0")}`;
}

function seasonCode(date) {
  const d = new Date(date);
  let year = d.getUTCFullYear();
  if (d.getUTCMonth() + 1 < 7) year -= 1;
  return `${String(year % 100).padStart(2, "0")}${String((year + 1) % 100).padStart(2, "0")}`;
}

function numberValue(value) {
  const n = Number(String(value ?? "").replace(",", "."));
  return Number.isFinite(n) && n > 1 ? n : null;
}

function parseCsv(text, division) {
  const lines = String(text || "").replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map(h => h.trim());
  const index = Object.fromEntries(headers.map((h, i) => [h, i]));
  const rows = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    if (!cells[index.FTR] && !cells[index.B365H]) continue;
    const homeName = cells[index.HomeTeam];
    const awayName = cells[index.AwayTeam];
    if (!homeName || !awayName) continue;
    const home = numberValue(cells[index.B365H]) ?? numberValue(cells[index.AvgH]);
    const draw = numberValue(cells[index.B365D]) ?? numberValue(cells[index.AvgD]);
    const away = numberValue(cells[index.B365A]) ?? numberValue(cells[index.AvgA]);
    if (!home || !draw || !away) continue;
    const over25 = numberValue(cells[index["B365>2.5"]]) ?? numberValue(cells[index["Avg>2.5"]]);
    const under25 = numberValue(cells[index["B365<2.5"]]) ?? numberValue(cells[index["Avg<2.5"]]);
    rows.push({
      division: division || cells[index.Div] || "",
      date: parseCsvDate(cells[index.Date]),
      homeName,
      awayName,
      homeKey: teamLookupKey(homeName),
      awayKey: teamLookupKey(awayName),
      odds: { home, draw, away, over25, under25 },
      bookmaker: cells[index.B365H] ? "Bet365" : "Promedio"
    });
  }
  return rows;
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`football-data.co.uk ${res.status}`);
  return res.text();
}

async function loadHistory(division, date) {
  const code = seasonCode(date);
  const key = `${BASE}/mmz4281/${code}/${division}.csv`;
  const hit = historyCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.rows;
  const rows = parseCsv(await fetchText(key), division);
  historyCache.set(key, { expires: Date.now() + HISTORY_TTL_MS, rows });
  return rows;
}

async function loadFixtures() {
  if (fixturesCache && fixturesCache.expires > Date.now()) return fixturesCache.rows;
  const rows = parseCsv(await fetchText(`${BASE}/fixtures.csv`));
  fixturesCache = { expires: Date.now() + FIXTURES_TTL_MS, rows };
  return rows;
}

function findRow(rows, date, homeName, awayName) {
  const target = dateOnly(date);
  if (!target) return null;
  const homeKey = teamLookupKey(homeName);
  const awayKey = teamLookupKey(awayName);
  let best = null;
  for (const row of rows) {
    if (!row.date) continue;
    const days = Math.abs(new Date(`${row.date}T12:00:00Z`) - new Date(`${target}T12:00:00Z`)) / 86400000;
    if (days > 1.1) continue;
    const homeScore = similarity(homeKey, row.homeKey);
    const awayScore = similarity(awayKey, row.awayKey);
    if (homeScore < 0.5 || awayScore < 0.5) continue;
    const score = Math.min(homeScore, awayScore) - days * 0.02;
    if (!best || score > best.score) best = { row, score };
  }
  return best?.row || null;
}

/**
 * Devuelve cuotas 1X2 (y over/under 2.5 cuando existen) para un partido.
 * Primero busca en el histórico de la temporada; si no está (partido próximo),
 * busca en el archivo de fixtures.
 */
export async function footballOddsFor({ competition, date, homeName, awayName }) {
  const division = DIVISIONS[competition];
  if (!division) return null;
  let row = null;
  try {
    row = findRow(await loadHistory(division, date), date, homeName, awayName);
  } catch (_) { /* sin históricos para esa temporada */ }
  if (!row) {
    try {
      const fixtures = (await loadFixtures()).filter(r => r.division === division);
      row = findRow(fixtures, date, homeName, awayName);
    } catch (_) { /* sin fixtures */ }
  }
  if (!row) return null;
  return {
    ...row.odds,
    source: "football-data.co.uk",
    bookmaker: row.bookmaker,
    division,
    date: row.date
  };
}

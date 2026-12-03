/* =========================================================================
   SportIntelligence · Motor estadístico central
   Matemática pura y modelos por deporte. Sin dependencias externas.
   ========================================================================= */

export function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function round(n, digits = 2) {
  if (!Number.isFinite(Number(n))) return null;
  const f = 10 ** digits;
  return Math.round(Number(n) * f) / f;
}

export function sum(values) {
  return (values || []).reduce((a, b) => a + (Number(b) || 0), 0);
}

export function mean(values) {
  const v = (values || []).filter(x => Number.isFinite(Number(x)));
  return v.length ? sum(v) / v.length : null;
}

export function variance(values) {
  const v = (values || []).filter(x => Number.isFinite(Number(x)));
  if (v.length < 2) return null;
  const m = mean(v);
  return sum(v.map(x => (x - m) ** 2)) / (v.length - 1);
}

/* ----------------------------- Distribuciones ---------------------------- */

const LANCZOS = [
  676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012,
  9.9843695780195716e-6, 1.5056327351493116e-7
];

export function logGamma(z) {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < LANCZOS.length; i++) x += LANCZOS[i] / (z + i + 1);
  const t = z + LANCZOS.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

export function poissonPmf(k, lambda) {
  if (k < 0 || !Number.isFinite(k)) return 0;
  if (lambda <= 0) return k === 0 ? 1 : 0;
  return Math.exp(-lambda + k * Math.log(lambda) - logGamma(k + 1));
}

export function poissonCdf(k, lambda) {
  if (k < 0) return 0;
  let cum = 0;
  for (let i = 0; i <= k; i++) cum += poissonPmf(i, lambda);
  return clamp(cum, 0, 1);
}

/**
 * Binomial negativa parametrizada por media y dispersión.
 * dispersion = varianza / media. Si dispersion <= 1, usa Poisson.
 */
export function negBinomialPmf(k, meanValue, dispersion = 1) {
  if (k < 0 || !Number.isFinite(k)) return 0;
  const mu = Math.max(1e-9, meanValue);
  if (!Number.isFinite(dispersion) || dispersion <= 1.0001) return poissonPmf(k, mu);
  const r = mu / (dispersion - 1);
  const p = r / (r + mu);
  return Math.exp(
    logGamma(k + r) - logGamma(r) - logGamma(k + 1) +
    r * Math.log(p) + k * Math.log(1 - p)
  );
}

export function negBinomialCdf(k, meanValue, dispersion = 1) {
  if (k < 0) return 0;
  let cum = 0;
  for (let i = 0; i <= k; i++) cum += negBinomialPmf(i, meanValue, dispersion);
  return clamp(cum, 0, 1);
}

export function normalPdf(x, mu = 0, sd = 1) {
  const s = Math.max(1e-9, sd);
  const z = (x - mu) / s;
  return Math.exp(-0.5 * z * z) / (s * Math.sqrt(2 * Math.PI));
}

export function normalCdf(x, mu = 0, sd = 1) {
  const s = Math.max(1e-9, sd);
  const z = (x - mu) / (s * Math.SQRT2);
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + (z < 0 ? -erf : erf));
}

/**
 * Skellam: distribución de la diferencia de dos Poisson independientes.
 * Útil para margen de goles (fútbol) y handicaps de conteo.
 */
export function skellamPmf(d, muHome, muAway) {
  const maxK = 40;
  let p = 0;
  const start = Math.max(0, -d);
  for (let k = start; k <= maxK; k++) {
    p += poissonPmf(k + d, muHome) * poissonPmf(k, muAway);
  }
  return p;
}

export function skellamCdf(d, muHome, muAway) {
  let cum = 0;
  for (let k = -40; k <= d; k++) cum += skellamPmf(k, muHome, muAway);
  return clamp(cum, 0, 1);
}

/* ------------------------------- Cuotas ---------------------------------- */

export function impliedProbability(odds) {
  const o = Number(odds);
  return Number.isFinite(o) && o > 1 ? 1 / o : null;
}

/**
 * Elimina el margen de la casa (método multiplicativo).
 * Recibe cuotas y devuelve probabilidades justas + margen.
 * Debe llamarse con las cuotas de un único mercado (1X2, BTTS, Over/Under,
 * ganador NBA, total NBA...). Nunca se deben mezclar cuotas de mercados
 * distintos: cada mercado se normaliza por separado.
 */
export function removeVig(oddsList) {
  const implied = (oddsList || []).map(o => impliedProbability(o));
  if (implied.some(p => p == null)) return { fair: null, implied, margin: null };
  const total = sum(implied);
  return {
    fair: implied.map(p => p / total),
    implied,
    margin: total - 1
  };
}

export function expectedValue(probability, odds) {
  const p = Number(probability);
  const o = Number(odds);
  if (!Number.isFinite(p) || !Number.isFinite(o) || o <= 1) return null;
  return p * o - 1;
}

export function valueBet(probability, odds, minEdge = 0.02) {
  const ev = expectedValue(probability, odds);
  return ev != null && ev >= minEdge ? { ev, edge: ev } : null;
}

/* --------------------------- Métricas de calidad ------------------------- */

export function brierScore(probs, actualIndex) {
  if (!Array.isArray(probs) || !probs.length) return null;
  let total = 0;
  for (let i = 0; i < probs.length; i++) {
    const y = i === actualIndex ? 1 : 0;
    total += (Number(probs[i] || 0) - y) ** 2;
  }
  return total;
}

export function logLoss(probs, actualIndex) {
  if (!Array.isArray(probs) || !probs.length) return null;
  const p = clamp(Number(probs[actualIndex] || 0), 1e-12, 1);
  return -Math.log(p);
}

export function binaryBrier(probability, outcome) {
  const p = clamp(Number(probability) || 0, 0, 1);
  return (p - (outcome ? 1 : 0)) ** 2;
}

export function binaryLogLoss(probability, outcome) {
  const p = clamp(Number(probability) || 0, 1e-12, 1 - 1e-12);
  return -(outcome ? Math.log(p) : Math.log(1 - p));
}

export function mae(predicted, actual) {
  const p = Number(predicted);
  const a = Number(actual);
  if (!Number.isFinite(p) || !Number.isFinite(a)) return null;
  return Math.abs(p - a);
}

export function calibrationBins(pairs, bins = 10) {
  const groups = Array.from({ length: bins }, (_, i) => ({
    from: i / bins, to: (i + 1) / bins, n: 0, sumPredicted: 0, sumActual: 0
  }));
  for (const item of pairs || []) {
    const p = Number(item.probability);
    const y = item.outcome ? 1 : 0;
    if (!Number.isFinite(p)) continue;
    const idx = clamp(Math.floor(p * bins), 0, bins - 1);
    groups[idx].n++;
    groups[idx].sumPredicted += p;
    groups[idx].sumActual += y;
  }
  return groups.map(g => ({
    from: round(g.from, 2),
    to: round(g.to, 2),
    n: g.n,
    predicted: g.n ? round(g.sumPredicted / g.n, 4) : null,
    observed: g.n ? round(g.sumActual / g.n, 4) : null,
    error: g.n ? round(Math.abs(g.sumPredicted / g.n - g.sumActual / g.n), 4) : null
  }));
}

export function summarizeBinary(pairs) {
  const valid = (pairs || []).filter(x => Number.isFinite(Number(x.probability)));
  if (!valid.length) return { n: 0, brier: null, logLoss: null, calibration: [] };
  const brier = mean(valid.map(x => binaryBrier(x.probability, x.outcome)));
  const ll = mean(valid.map(x => binaryLogLoss(x.probability, x.outcome)));
  return {
    n: valid.length,
    brier: round(brier, 4),
    logLoss: round(ll, 4),
    calibration: calibrationBins(valid)
  };
}

export function summarizeMulticlass(records) {
  const valid = (records || []).filter(x => Array.isArray(x.probs) && x.probs.length);
  if (!valid.length) return { n: 0, brier: null, logLoss: null };
  return {
    n: valid.length,
    brier: round(mean(valid.map(x => brierScore(x.probs, x.actualIndex))), 4),
    logLoss: round(mean(valid.map(x => logLoss(x.probs, x.actualIndex))), 4)
  };
}

/* ------------------------------- Elo ------------------------------------- */

export function eloExpected(ratingA, ratingB, homeAdvantage = 0) {
  const diff = (Number(ratingA) || 1500) + homeAdvantage - (Number(ratingB) || 1500);
  return 1 / (1 + 10 ** (-diff / 400));
}

export function eloUpdate(ratingA, ratingB, scoreA, k = 20, homeAdvantage = 0) {
  const expected = eloExpected(ratingA, ratingB, homeAdvantage);
  const delta = k * (scoreA - expected);
  return { home: ratingA + delta, away: ratingB - delta, expected, delta };
}

/**
 * Calcula Elo cronológicamente a partir de partidos.
 * match: { homeId, awayId, homeScore, awayScore, date }
 */
export function computeEloFromMatches(matches, options = {}) {
  const k = options.k ?? 20;
  const homeAdvantage = options.homeAdvantage ?? 60;
  const base = options.base ?? 1500;
  const ratings = new Map();
  const ordered = [...(matches || [])]
    .filter(m => m.homeScore != null && m.awayScore != null)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  let played = 0;
  for (const m of ordered) {
    const h = String(m.homeId);
    const a = String(m.awayId);
    const rh = ratings.get(h) ?? base;
    const ra = ratings.get(a) ?? base;
    const scoreH = m.homeScore > m.awayScore ? 1 : m.homeScore < m.awayScore ? 0 : 0.5;
    const { home, away } = eloUpdate(rh, ra, scoreH, k, homeAdvantage);
    ratings.set(h, home);
    ratings.set(a, away);
    played++;
  }
  return { ratings, matches: played };
}

/* --------------------------- Pesos y ventanas ---------------------------- */

export const DEFAULT_WINDOW_WEIGHTS = { season: 0.20, last10: 0.30, last5: 0.50 };

export function weightedRate(windows, key, weights = DEFAULT_WINDOW_WEIGHTS) {
  let num = 0;
  let den = 0;
  for (const name of Object.keys(weights)) {
    const w = windows?.[name];
    const weight = Number(weights[name]);
    if (!w || !w.played || !Number.isFinite(weight) || weight <= 0) continue;
    const rate = Number(w[key]) / Number(w.played);
    if (!Number.isFinite(rate)) continue;
    num += rate * weight;
    den += weight;
  }
  return den ? num / den : null;
}

export function shrinkRate(rate, sample, baseline, strength = 5) {
  if (!Number.isFinite(rate)) return baseline;
  const n = Math.max(0, Number(sample) || 0);
  return (rate * n + baseline * strength) / (n + strength);
}

export function blendVenue(overallRate, venueRate, venueGames, venueWeight = 0.4) {
  if (!Number.isFinite(venueRate) || (venueGames || 0) < 2) return overallRate;
  return overallRate * (1 - venueWeight) + venueRate * venueWeight;
}

/* ------------------------------ Fútbol ----------------------------------- */

export function dixonColesTau(h, a, lambdaH, lambdaA, rho) {
  if (h === 0 && a === 0) return 1 - lambdaH * lambdaA * rho;
  if (h === 0 && a === 1) return 1 + lambdaH * rho;
  if (h === 1 && a === 0) return 1 + lambdaA * rho;
  if (h === 1 && a === 1) return 1 - rho;
  return 1;
}

export function scoreMatrix(lambdaH, lambdaA, rho = -0.11, maxGoals = 10) {
  const ph = [];
  const pa = [];
  for (let i = 0; i <= maxGoals; i++) {
    ph[i] = poissonPmf(i, lambdaH);
    pa[i] = poissonPmf(i, lambdaA);
  }
  const matrix = Array.from({ length: maxGoals + 1 }, () => Array(maxGoals + 1).fill(0));
  let total = 0;
  for (let h = 0; h <= maxGoals; h++) {
    for (let a = 0; a <= maxGoals; a++) {
      const p = ph[h] * pa[a] * Math.max(0, dixonColesTau(h, a, lambdaH, lambdaA, rho));
      matrix[h][a] = p;
      total += p;
    }
  }
  if (total > 0) {
    for (let h = 0; h <= maxGoals; h++) {
      for (let a = 0; a <= maxGoals; a++) matrix[h][a] /= total;
    }
  }
  return matrix;
}

export function marketsFromMatrix(matrix) {
  const max = matrix.length - 1;
  const out = {
    home: 0, draw: 0, away: 0,
    bttsYes: 0,
    over05: 0, under05: 0, over15: 0, under15: 0,
    over25: 0, under25: 0, over35: 0, under35: 0, over45: 0, under45: 0,
    scores: [], diffs: []
  };
  const scoreList = [];
  const diffMap = new Map();
  for (let h = 0; h <= max; h++) {
    for (let a = 0; a <= max; a++) {
      const p = matrix[h][a];
      const total = h + a;
      if (h > a) out.home += p; else if (h < a) out.away += p; else out.draw += p;
      if (h >= 1 && a >= 1) out.bttsYes += p;
      if (total >= 1) out.over05 += p; else out.under05 += p;
      if (total >= 2) out.over15 += p; else out.under15 += p;
      if (total >= 3) out.over25 += p; else out.under25 += p;
      if (total >= 4) out.over35 += p; else out.under35 += p;
      if (total >= 5) out.over45 += p; else out.under45 += p;
      scoreList.push({ home: h, away: a, probability: p });
      const d = h - a;
      diffMap.set(d, (diffMap.get(d) || 0) + p);
    }
  }
  out.scores = scoreList.sort((a, b) => b.probability - a.probability).slice(0, 6);
  out.diffs = [...diffMap.entries()]
    .map(([diff, probability]) => ({ diff, probability }))
    .sort((a, b) => Math.abs(a.diff) - Math.abs(b.diff));
  return out;
}

export function elo1x2(eloHome, eloAway, leagueDrawRate = 0.26, homeAdvantage = 60) {
  const expected = eloExpected(eloHome, eloAway, homeAdvantage);
  const diff = (Number(eloHome) || 1500) + homeAdvantage - (Number(eloAway) || 1500);
  const draw = clamp(leagueDrawRate * Math.exp(-Math.abs(diff) / 400), 0.16, 0.34);
  const home = clamp(expected - draw / 2, 0.01, 0.97);
  const away = clamp(1 - home - draw, 0.01, 0.97);
  const total = home + draw + away;
  return { home: home / total, draw: draw / total, away: away / total };
}

function normalizeProbs(obj) {
  const total = sum(Object.values(obj));
  if (!(total > 0)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = v / total;
  return out;
}

function addMarket(list, item) {
  const probability = Number(item.probability);
  if (!Number.isFinite(probability)) return;
  const p = clamp(probability, 0, 1);
  // El EV siempre se calcula con la probabilidad propia del modelo. La
  // probabilidad mostrada puede estar mezclada con el mercado, pero usar esa
  // mezcla para el EV sería circular: el EV mide la ventaja del modelo frente
  // a la cuota, no frente a sí mismo.
  const modelProbability = Number(item.modelProbability);
  const hasModelProbability = Number.isFinite(modelProbability);
  const evProbability = hasModelProbability ? clamp(modelProbability, 0, 1) : p;
  const { modelProbability: _rawModelProbability, ...base } = item;
  const odds = Number(item.odds);
  const hasOdds = Number.isFinite(odds) && odds > 1;
  // Solo se expone la probabilidad propia cuando difiere de la mostrada
  // (por ejemplo, 1X2 mezclado con mercado). Así el EV se puede auditar.
  const showModelProbability = hasOdds && hasModelProbability && Math.abs(evProbability - p) > 0.000001;
  list.push({
    ...base,
    probability: round(p * 100, 1),
    ...(showModelProbability ? { modelProbability: round(evProbability * 100, 1) } : {}),
    odds: hasOdds ? round(odds, 2) : null,
    impliedProbability: hasOdds ? round(impliedProbability(odds) * 100, 1) : null,
    fairProbability: item.fairProbability != null ? round(Number(item.fairProbability) * 100, 1) : null,
    ev: hasOdds ? round(expectedValue(evProbability, odds) * 100, 1) : null
  });
}

function countOver(meanValue, line, dispersion = 1) {
  const threshold = Math.floor(Number(line));
  if (!Number.isFinite(threshold)) return { over: null, under: null };
  const cdf = Number(dispersion) > 1.0001
    ? negBinomialCdf(threshold, Math.max(0.1, meanValue), dispersion)
    : poissonCdf(threshold, Math.max(0.1, meanValue));
  return { over: clamp(1 - cdf, 0, 1), under: clamp(cdf, 0, 1) };
}

export function confidenceLabel(probability) {
  if (probability >= 80) return "Muy alta";
  if (probability >= 70) return "Alta";
  if (probability >= 60) return "Moderada";
  return "Baja";
}

/**
 * Termómetro de confianza.
 * La probabilidad calibrada del pick es la señal principal: en el backtesting
 * los picks con probabilidad más alta aciertan con más frecuencia. El ajuste
 * por desacuerdo con el mercado es deliberadamente pequeño para no romper esa
 * calibración.
 */
export function confidenceBand(score) {
  if (score == null || score === "") return "Sin datos";
  const n = Number(score);
  if (!Number.isFinite(n)) return "Sin datos";
  if (n >= 65) return "Muy alta";
  if (n >= 55) return "Alta";
  if (n >= 45) return "Media";
  return "Baja";
}

export function confidenceScore(probability, options = {}) {
  if (probability == null || probability === "") {
    return { score: null, label: "Sin datos", probability: null };
  }
  const p = Number(probability);
  if (!Number.isFinite(p)) {
    return { score: null, label: "Sin datos", probability: null };
  }
  let score = clamp(p, 0, 1) * 100;
  if (options.agreement === false) score = 50 + (score - 50) * 0.88;
  score = clamp(score, 0, 100);
  return {
    score: round(score, 1),
    label: confidenceBand(score),
    probability: round(clamp(p, 0, 1) * 100, 1)
  };
}

/**
 * Agrupa aciertos por bandas de confianza. Sirve para comprobar que la
 * confianza anunciada se corresponde con la efectividad real.
 */
export function confidenceBins(rows, edges = [0, 45, 55, 65, 100]) {
  const valid = (rows || []).filter(r =>
    r.confidence != null && r.confidence !== "" &&
    Number.isFinite(Number(r.confidence)) && r.hit != null);
  const globalAcc = valid.length ? valid.filter(r => r.hit).length / valid.length : null;
  return edges.slice(0, -1).map((from, i) => {
    const to = edges[i + 1];
    const bin = valid.filter(r => {
      const s = Number(r.confidence);
      return s >= from && (s < to || (to === 100 && s <= 100));
    });
    const hits = bin.filter(r => r.hit).length;
    const acc = bin.length ? hits / bin.length : null;
    return {
      from,
      to,
      label: `${from}–${to === 100 ? "100" : to - 1}`,
      n: bin.length,
      hits,
      acc: acc == null ? null : round(acc * 100, 1),
      avgConfidence: bin.length
        ? round(bin.reduce((a, r) => a + Number(r.confidence), 0) / bin.length, 1)
        : null,
      lift: acc == null || globalAcc == null ? null : round((acc - globalAcc) * 100, 1)
    };
  });
}

/**
 * Resume los mercados con mayor probabilidad evitando picks contradictorios:
 * se elige como máximo una opción por familia (resultado, goles, BTTS, etc.).
 */
function selectHighlights(markets, families, threshold = 60, limit = 5) {
  const picked = [];
  for (const family of families) {
    const candidates = markets
      .filter(m => family.test(m) && Number.isFinite(m.probability))
      .sort((a, b) => b.probability - a.probability)
      .slice(0, family.limit || 1);
    for (const m of candidates) {
      if (m.probability < threshold) continue;
      picked.push({
        group: family.label,
        option: m.option,
        probability: m.probability,
        confidence: confidenceLabel(m.probability)
      });
    }
  }
  return picked.sort((a, b) => b.probability - a.probability).slice(0, limit);
}

const FOOTBALL_HIGHLIGHT_FAMILIES = [
  { label: "Resultado", test: m => m.group === "1X2" || m.group === "Doble oportunidad" },
  { label: "Goles", test: m => m.group === "Goles" },
  { label: "BTTS", test: m => m.group === "BTTS" },
  { label: "Tarjetas", test: m => m.group.startsWith("Tarjetas") },
  { label: "Tiros", test: m => m.group.startsWith("Tiros") },
  { label: "Córners", test: m => m.group.startsWith("Córners") }
];

const NBA_HIGHLIGHT_FAMILIES = [
  { label: "Ganador", test: m => m.group === "Ganador" },
  { label: "Handicap", test: m => m.group === "Handicap" || m.group === "Handicap (umbral)" },
  { label: "Total puntos", test: m => m.group === "Total puntos" || m.group === "Total (umbral)" },
  { label: "Total equipo", test: m => m.group === "Total equipo" || m.group === "Total equipo (umbral)" },
  { label: "Jugador", test: m => m.group === "Jugador", limit: 2 },
  { label: "Triples", test: m => m.group.startsWith("Triples") },
  { label: "Rebotes", test: m => m.group.startsWith("Rebotes") },
  { label: "Asistencias", test: m => m.group.startsWith("Asistencias") }
];


export function footballProjection(input = {}) {
  const home = input.home || {};
  const away = input.away || {};
  const league = input.league || {};
  const lines = input.lines || {};
  const odds = input.odds || {};
  const options = input.options || {};

  const lgHome = Number(league.avgHomeGoals) > 0 ? Number(league.avgHomeGoals) : 1.50;
  const lgAway = Number(league.avgAwayGoals) > 0 ? Number(league.avgAwayGoals) : 1.20;
  const lgDraw = Number(league.drawRate) > 0 ? Number(league.drawRate) : 0.26;
  const eloHomeAdv = Number(league.eloHomeAdvantage) > 0 ? Number(league.eloHomeAdvantage) : 60;

  const homeOverallGF = weightedRate(home.windows, "gf", options.weights);
  const homeOverallGA = weightedRate(home.windows, "ga", options.weights);
  const awayOverallGF = weightedRate(away.windows, "gf", options.weights);
  const awayOverallGA = weightedRate(away.windows, "ga", options.weights);

  const homeSplit = home.windows?.home;
  const awaySplit = away.windows?.away;
  const homeVenueGF = homeSplit?.played ? homeSplit.gf / homeSplit.played : null;
  const homeVenueGA = homeSplit?.played ? homeSplit.ga / homeSplit.played : null;
  const awayVenueGF = awaySplit?.played ? awaySplit.gf / awaySplit.played : null;
  const awayVenueGA = awaySplit?.played ? awaySplit.ga / awaySplit.played : null;

  const venueWeight = clamp(Number(options.venueWeight ?? 0.60), 0, 0.75);
  const homeGFrate = blendVenue(homeOverallGF ?? lgHome, homeVenueGF, homeSplit?.played, venueWeight);
  const homeGArate = blendVenue(homeOverallGA ?? lgHome, homeVenueGA, homeSplit?.played, venueWeight);
  const awayGFrate = blendVenue(awayOverallGF ?? lgAway, awayVenueGF, awaySplit?.played, venueWeight);
  const awayGArate = blendVenue(awayOverallGA ?? lgAway, awayVenueGA, awaySplit?.played, venueWeight);

  const homeN = home.windows?.last5?.played || home.played || 0;
  const awayN = away.windows?.last5?.played || away.played || 0;
  const shrinkStrength = clamp(Number(options.shrinkStrength ?? 4), 0, 20);
  // Cada ataque/defensa se normaliza contra la media que corresponde a su condición.
  // Local ataca contra la media local y defiende contra la media visitante (y viceversa).
  const homeAttack = shrinkRate(homeGFrate, homeN, lgHome, shrinkStrength) / lgHome;
  const homeDefense = shrinkRate(homeGArate, homeN, lgAway, shrinkStrength) / lgAway;
  const awayAttack = shrinkRate(awayGFrate, awayN, lgAway, shrinkStrength) / lgAway;
  const awayDefense = shrinkRate(awayGArate, awayN, lgHome, shrinkStrength) / lgHome;

  const lambdaH = clamp(lgHome * homeAttack * awayDefense, 0.15, 4.5);
  const lambdaA = clamp(lgAway * awayAttack * homeDefense, 0.15, 4.5);

  const rho = Number.isFinite(Number(options.rho)) ? Number(options.rho) : -0.11;
  const matrix = scoreMatrix(lambdaH, lambdaA, rho, options.maxGoals || 10);
  const dc = marketsFromMatrix(matrix);

  const homeElo = Number(home.elo) > 0 ? Number(home.elo) : 1500;
  const awayElo = Number(away.elo) > 0 ? Number(away.elo) : 1500;
  const elo = elo1x2(homeElo, awayElo, lgDraw, eloHomeAdv);
  const eloWeight = clamp(Number(options.eloWeight ?? 0.45), 0, 0.6);
  const raw1x2 = normalizeProbs({
    home: dc.home * (1 - eloWeight) + elo.home * eloWeight,
    draw: dc.draw * (1 - eloWeight) + elo.draw * eloWeight,
    away: dc.away * (1 - eloWeight) + elo.away * eloWeight
  });
  // Calibración opcional: mezcla las probabilidades del modelo con las tasas
  // base de la competición. Un valor pequeño corrige sobreconfianza sin borrar
  // la señal del partido. Por defecto 0 (sin cambios).
  const calibration = clamp(Number(options.calibration ?? 0), 0, 0.6);
  const base1x2 = normalizeProbs({
    home: Number(league.homeWinRate) > 0 ? Number(league.homeWinRate) : 0.45,
    draw: lgDraw,
    away: Number(league.awayWinRate) > 0 ? Number(league.awayWinRate) : 0.29
  });
  const model1x2 = normalizeProbs({
    home: raw1x2.home * (1 - calibration) + base1x2.home * calibration,
    draw: raw1x2.draw * (1 - calibration) + base1x2.draw * calibration,
    away: raw1x2.away * (1 - calibration) + base1x2.away * calibration
  });

  const bttsCalibration = clamp(Number(options.bttsCalibration ?? 0), 0, 0.5);
  const bttsBase = Number(league.bttsRate) > 0 ? Number(league.bttsRate) : 0.50;
  const bttsYes = dc.bttsYes * (1 - bttsCalibration) + bttsBase * bttsCalibration;
  const ouCalibration = clamp(Number(options.ouCalibration ?? 0), 0, 0.5);
  const over25Base = Number(league.over25Rate) > 0 ? Number(league.over25Rate) : 0.52;
  const over25 = dc.over25 * (1 - ouCalibration) + over25Base * ouCalibration;

  const odds1x2 = removeVig([odds.home, odds.draw, odds.away]);
  const bttsOdds = removeVig([odds.bttsYes, odds.bttsNo]);
  const ou25Odds = removeVig([odds.over25, odds.under25]);

  // Mezcla opcional con el mercado. Las cuotas justas (sin margen) son un
  // prior muy informativo; combinarlas al 50% reduce el sesgo del modelo sin
  // sustituirlo. Si no hay cuotas 1X2 el peso efectivo es 0.
  const has1x2 = Array.isArray(odds1x2.fair) && odds1x2.fair.length === 3;
  const marketBlend = clamp(Number(options.marketBlend ?? (has1x2 ? 0.5 : 0)), 0, 1);
  const effectiveBlend = has1x2 ? marketBlend : 0;
  const market1x2 = has1x2
    ? { home: odds1x2.fair[0], draw: odds1x2.fair[1], away: odds1x2.fair[2] }
    : null;
  const p1x2 = market1x2 && effectiveBlend > 0
    ? normalizeProbs({
        home: model1x2.home * (1 - effectiveBlend) + market1x2.home * effectiveBlend,
        draw: model1x2.draw * (1 - effectiveBlend) + market1x2.draw * effectiveBlend,
        away: model1x2.away * (1 - effectiveBlend) + market1x2.away * effectiveBlend
      })
    : model1x2;

  const markets = [];
  addMarket(markets, { group: "1X2", option: "Gana " + (home.name || "local"), probability: p1x2.home, modelProbability: model1x2.home, odds: odds.home, fairProbability: odds1x2.fair?.[0] });
  addMarket(markets, { group: "1X2", option: "Empate", probability: p1x2.draw, modelProbability: model1x2.draw, odds: odds.draw, fairProbability: odds1x2.fair?.[1] });
  addMarket(markets, { group: "1X2", option: "Gana " + (away.name || "visitante"), probability: p1x2.away, modelProbability: model1x2.away, odds: odds.away, fairProbability: odds1x2.fair?.[2] });
  addMarket(markets, { group: "Doble oportunidad", option: "1X", probability: p1x2.home + p1x2.draw, modelProbability: model1x2.home + model1x2.draw });
  addMarket(markets, { group: "Doble oportunidad", option: "12", probability: p1x2.home + p1x2.away, modelProbability: model1x2.home + model1x2.away });
  addMarket(markets, { group: "Doble oportunidad", option: "X2", probability: p1x2.draw + p1x2.away, modelProbability: model1x2.draw + model1x2.away });
  addMarket(markets, { group: "BTTS", option: "Ambos marcan: Sí", probability: bttsYes, modelProbability: bttsYes, odds: odds.bttsYes, fairProbability: bttsOdds.fair?.[0] });
  addMarket(markets, { group: "BTTS", option: "Ambos marcan: No", probability: 1 - bttsYes, modelProbability: 1 - bttsYes, odds: odds.bttsNo, fairProbability: bttsOdds.fair?.[1] });
  addMarket(markets, { group: "Goles", option: "Más de 1.5", probability: dc.over15 });
  addMarket(markets, { group: "Goles", option: "Menos de 1.5", probability: dc.under15 });
  addMarket(markets, { group: "Goles", option: "Más de 2.5", probability: over25, modelProbability: over25, odds: odds.over25, fairProbability: ou25Odds.fair?.[0] });
  addMarket(markets, { group: "Goles", option: "Menos de 2.5", probability: 1 - over25, modelProbability: 1 - over25, odds: odds.under25, fairProbability: ou25Odds.fair?.[1] });
  addMarket(markets, { group: "Goles", option: "Más de 3.5", probability: dc.over35 });
  addMarket(markets, { group: "Goles", option: "Menos de 3.5", probability: dc.under35 });

  const teamCards = t => {
    const total = Number(t.counts?.cards);
    if (Number.isFinite(total) && total > 0) return total;
    return Number(t.counts?.yellow ?? 0) + Number(t.counts?.red ?? 0);
  };
  const cardsMean = teamCards(home) + teamCards(away);
  const shotsMean = Number(home.counts?.shots ?? 0) + Number(away.counts?.shots ?? 0);
  const cornersMean = Number(home.counts?.corners ?? 0) + Number(away.counts?.corners ?? 0);

  const counts = {};
  const countConfig = [
    ["cards", cardsMean, lines.cards, home.counts?.cardsDispersion],
    ["shots", shotsMean, lines.shots, home.counts?.shotsDispersion],
    ["corners", cornersMean, lines.corners, home.counts?.cornersDispersion]
  ];
  for (const [key, meanValue, line, dispersion] of countConfig) {
    if (!(meanValue > 0) || line == null) continue;
    const model = Number(dispersion) > 1.0001 ? "neg-binomial" : "poisson";
    const ou = countOver(meanValue, line, dispersion);
    counts[key] = { line: Number(line), expected: meanValue, ...ou, model };
  }
  for (const [key, label] of [["cards", "Tarjetas"], ["shots", "Tiros"], ["corners", "Córners"]]) {
    const c = counts[key];
    if (!c) continue;
    addMarket(markets, { group: label + " (est.)", option: "Más de " + c.line, probability: c.over });
    addMarket(markets, { group: label + " (est.)", option: "Menos de " + c.line, probability: c.under });
  }

  for (const s of dc.scores) {
    addMarket(markets, { group: "Marcador exacto", option: s.home + "-" + s.away, probability: s.probability });
  }

  const valueBets = markets.filter(m => m.ev != null && m.ev > 0);
  const highlights = selectHighlights(markets, FOOTBALL_HIGHLIGHT_FAMILIES);

  return {
    sport: "football",
    model: {
      name: "Dixon-Coles + Elo + ventanas ponderadas",
      goals: "Dixon-Coles (Poisson bivariado corregido)",
      counts: Object.values(counts).some(c => c.model === "neg-binomial") ? "Binomial negativa / Poisson" : "Poisson",
      rho,
      eloWeight,
      venueWeight,
      shrinkStrength,
      calibration,
      bttsCalibration,
      ouCalibration,
      marketBlend: effectiveBlend,
      marketBlended: Boolean(market1x2 && effectiveBlend > 0),
      windowWeights: options.weights || DEFAULT_WINDOW_WEIGHTS
    },
    expected: {
      homeGoals: lambdaH,
      awayGoals: lambdaA,
      totalGoals: lambdaH + lambdaA,
      cards: cardsMean || null,
      shots: shotsMean || null,
      corners: cornersMean || null
    },
    probabilities: {
      home: p1x2.home,
      draw: p1x2.draw,
      away: p1x2.away,
      bttsYes,
      bttsNo: 1 - bttsYes,
      over15: dc.over15, under15: dc.under15,
      over25, under25: 1 - over25,
      over35: dc.over35, under35: dc.under35
    },
    modelProbabilities: {
      home: model1x2.home,
      draw: model1x2.draw,
      away: model1x2.away
    },
    counts,
    elo: {
      home: round(homeElo, 0),
      away: round(awayElo, 0),
      homeWin: elo.home,
      draw: elo.draw,
      awayWin: elo.away
    },
    league: {
      avgHomeGoals: lgHome,
      avgAwayGoals: lgAway,
      drawRate: lgDraw,
      eloHomeAdvantage: eloHomeAdv
    },
    odds: {
      oneX2: odds1x2.fair ? { fair: odds1x2.fair.map(x => round(x, 4)), margin: round(odds1x2.margin, 4) } : null,
      btts: bttsOdds.fair ? { fair: bttsOdds.fair.map(x => round(x, 4)), margin: round(bttsOdds.margin, 4) } : null,
      ou25: ou25Odds.fair ? { fair: ou25Odds.fair.map(x => round(x, 4)), margin: round(ou25Odds.margin, 4) } : null
    },
    markets,
    valueBets,
    highlights,
    likelyScore: dc.scores?.[0] || null,
    warnings: [
      !home.windows?.home?.played ? "Sin muestra local suficiente: se usó el rendimiento global." : null,
      !away.windows?.away?.played ? "Sin muestra visitante suficiente: se usó el rendimiento global." : null,
      !Number.isFinite(Number(odds.home)) ? "Sin cuotas 1X2: no se pudo calcular EV ni margen de la casa." : null
    ].filter(Boolean)
  };
}

/* -------------------------------- NBA ------------------------------------ */

export function nbaProjection(input = {}) {
  const home = input.home || {};
  const away = input.away || {};
  const league = input.league || {};
  const lines = input.lines || {};
  const odds = input.odds || {};
  const options = input.options || {};

  const lgAvg = Number(league.avgPoints) > 0 ? Number(league.avgPoints) : 114;
  const hca = Number(options.homeCourt) > 0
    ? Number(options.homeCourt)
    : Number(league.homeCourt) > 0 ? Number(league.homeCourt) : 3.0;
  const sdMargin = Number(options.marginSd) > 0
    ? Number(options.marginSd)
    : Number(league.marginSd) > 0 ? Number(league.marginSd) : 11.5;
  const sdTotal = Number(options.totalSd) > 0
    ? Number(options.totalSd)
    : Number(league.totalSd) > 0 ? Number(league.totalSd) : 17.0;

  const homePF = weightedRate(home.windows, "pf", options.weights) ?? home.avgPF ?? lgAvg;
  const homePA = weightedRate(home.windows, "pa", options.weights) ?? home.avgPA ?? lgAvg;
  const awayPF = weightedRate(away.windows, "pf", options.weights) ?? away.avgPF ?? lgAvg;
  const awayPA = weightedRate(away.windows, "pa", options.weights) ?? away.avgPA ?? lgAvg;

  const homeSplit = home.windows?.home;
  const awaySplit = away.windows?.away;
  const homeVenuePF = homeSplit?.played ? homeSplit.pf / homeSplit.played : null;
  const awayVenuePF = awaySplit?.played ? awaySplit.pf / awaySplit.played : null;
  const venueWeight = clamp(Number(options.venueWeight ?? 0.35), 0, 0.75);
  const homeOff = blendVenue(homePF, homeVenuePF, homeSplit?.played, venueWeight);
  const awayOff = blendVenue(awayPF, awayVenuePF, awaySplit?.played, venueWeight);

  // Cuánto pesa el ataque propio frente a la defensa del rival. 0.5 = promedio.
  const offenseWeight = clamp(Number(options.offenseWeight ?? 0.5), 0, 1);
  const rawHome = homeOff * offenseWeight + awayPA * (1 - offenseWeight) + hca / 2;
  const rawAway = awayOff * offenseWeight + homePA * (1 - offenseWeight) - hca / 2;
  // Los totales y márgenes de una muestra corta suelen ser demasiado extremos.
  // La regresión hacia la media corrige esa sobreconfianza sin borrar la señal.
  const totalRegress = clamp(Number(options.totalRegress ?? 0.50), 0, 1);
  const marginRegress = clamp(Number(options.marginRegress ?? 1), 0, 1);
  const totalMean = 2 * lgAvg;
  const margin = (rawHome - rawAway) * marginRegress;
  const total = totalMean + ((rawHome + rawAway) - totalMean) * totalRegress;
  const expectedHome = (total + margin) / 2;
  const expectedAway = (total - margin) / 2;

  const pHomeModel = clamp(normalCdf(margin, 0, sdMargin), 0.01, 0.99);
  const homeElo = Number(home.elo) > 0 ? Number(home.elo) : 1500;
  const awayElo = Number(away.elo) > 0 ? Number(away.elo) : 1500;
  const eloHome = eloExpected(homeElo, awayElo, Number(league.eloHomeAdvantage) > 0 ? Number(league.eloHomeAdvantage) : 100);
  const eloWeight = clamp(Number(options.eloWeight ?? 0.30), 0, 0.6);
  const rawHomeProb = clamp(pHomeModel * (1 - eloWeight) + eloHome * eloWeight, 0.01, 0.99);
  const calibration = clamp(Number(options.calibration ?? 0), 0, 0.5);
  const baseHome = Number(league.homeWinRate) > 0 ? Number(league.homeWinRate) : 0.55;
  const pHome = clamp(rawHomeProb * (1 - calibration) + baseHome * calibration, 0.01, 0.99);

  const markets = [];
  const mlOdds = removeVig([odds.home, odds.away]);
  addMarket(markets, { group: "Ganador", option: "Gana " + (home.name || "local"), probability: pHome, modelProbability: pHome, odds: odds.home, fairProbability: mlOdds.fair?.[0] });
  addMarket(markets, { group: "Ganador", option: "Gana " + (away.name || "visitante"), probability: 1 - pHome, modelProbability: 1 - pHome, odds: odds.away, fairProbability: mlOdds.fair?.[1] });

  const spreadLine = Number(lines.spread);
  if (Number.isFinite(spreadLine)) {
    // spreadLine es el handicap del local (ej. -5.5). Cubre si margen + handicap > 0.
    const coverHome = clamp(1 - normalCdf(-spreadLine, margin, sdMargin), 0.01, 0.99);
    addMarket(markets, { group: "Handicap", option: `${home.name || "Local"} ${spreadLine > 0 ? "+" : ""}${spreadLine}`, probability: coverHome, odds: odds.spreadHome });
    addMarket(markets, { group: "Handicap", option: `${away.name || "Visitante"} ${-spreadLine > 0 ? "+" : ""}${-spreadLine}`, probability: 1 - coverHome, odds: odds.spreadAway });
  }

  const totalLine = Number(lines.total);
  if (Number.isFinite(totalLine)) {
    const over = clamp(1 - normalCdf(totalLine, total, sdTotal), 0.01, 0.99);
    const ouOdds = removeVig([odds.over, odds.under]);
    addMarket(markets, { group: "Total puntos", option: "Más de " + totalLine, probability: over, modelProbability: over, odds: odds.over, fairProbability: ouOdds.fair?.[0] });
    addMarket(markets, { group: "Total puntos", option: "Menos de " + totalLine, probability: 1 - over, modelProbability: 1 - over, odds: odds.under, fairProbability: ouOdds.fair?.[1] });
  }

  const teamTotals = [
    ["home", home.name || "Local", expectedHome, Number(lines.teamHome)],
    ["away", away.name || "Visitante", expectedAway, Number(lines.teamAway)]
  ];
  for (const [key, name, expected, line] of teamTotals) {
    if (!Number.isFinite(line)) continue;
    const over = clamp(1 - normalCdf(line, expected, 10.5), 0.01, 0.99);
    addMarket(markets, { group: "Total equipo", option: name + " más de " + line, probability: over, odds: odds["team" + key[0].toUpperCase() + "Over"] });
    addMarket(markets, { group: "Total equipo", option: name + " menos de " + line, probability: 1 - over, odds: odds["team" + key[0].toUpperCase() + "Under"] });
  }

  const statLines = [
    ["3PT", "Triples", (home.counts?.threePT || 0) + (away.counts?.threePT || 0), lines.threePT, 4],
    ["STL", "Robos", (home.counts?.steals || 0) + (away.counts?.steals || 0), lines.steals, 3],
    ["REB", "Rebotes", (home.counts?.rebounds || 0) + (away.counts?.rebounds || 0), lines.rebounds, 6],
    ["AST", "Asistencias", (home.counts?.assists || 0) + (away.counts?.assists || 0), lines.assists, 5]
  ];
  const counts = {};
  for (const [key, label, meanValue, line, sd] of statLines) {
    if (!(meanValue > 0) || !Number.isFinite(Number(line))) continue;
    const over = clamp(1 - normalCdf(Number(line), meanValue, sd), 0.01, 0.99);
    counts[key] = { line: Number(line), expected: meanValue, over, under: 1 - over, model: "normal" };
    addMarket(markets, { group: label + " (est.)", option: "Más de " + line, probability: over });
    addMarket(markets, { group: label + " (est.)", option: "Menos de " + line, probability: 1 - over });
  }

  // Umbrales conservadores para el resumen de "muy probable". No son líneas
  // de casa de apuestas: son umbrales derivados de la distribución del motor.
  const extraMarkets = [];
  const halfLine = value => Math.round(value - 0.5) + 0.5;
  const safe = 0.9;
  const totalLow = halfLine(total - sdTotal * safe);
  const totalHigh = halfLine(total + sdTotal * safe);
  addMarket(extraMarkets, { group: "Total (umbral)", option: "Más de " + totalLow, probability: 1 - normalCdf(totalLow, total, sdTotal) });
  addMarket(extraMarkets, { group: "Total (umbral)", option: "Menos de " + totalHigh, probability: normalCdf(totalHigh, total, sdTotal) });

  const marginLine = halfLine(sdMargin * safe);
  addMarket(extraMarkets, { group: "Handicap (umbral)", option: `${home.name || "Local"} +${marginLine}`, probability: 1 - normalCdf(-marginLine, margin, sdMargin) });
  addMarket(extraMarkets, { group: "Handicap (umbral)", option: `${away.name || "Visitante"} +${marginLine}`, probability: normalCdf(marginLine, margin, sdMargin) });

  for (const [name, expected] of [[home.name || "Local", expectedHome], [away.name || "Visitante", expectedAway]]) {
    const low = halfLine(expected - 10.5 * safe);
    const high = halfLine(expected + 10.5 * safe);
    addMarket(extraMarkets, { group: "Total equipo (umbral)", option: name + " más de " + low, probability: 1 - normalCdf(low, expected, 10.5) });
    addMarket(extraMarkets, { group: "Total equipo (umbral)", option: name + " menos de " + high, probability: normalCdf(high, expected, 10.5) });
  }

  return {
    sport: "nba",
    model: {
      name: "Ratings ofensivos/defensivos + Elo + margen normal",
      margin: "Normal (margen de puntos)",
      totals: "Normal (puntos totales)",
      marginSd: sdMargin,
      totalSd: sdTotal,
      eloWeight,
      venueWeight,
      offenseWeight,
      totalRegress,
      marginRegress,
      calibration,
      windowWeights: options.weights || DEFAULT_WINDOW_WEIGHTS
    },
    expected: {
      homePoints: expectedHome,
      awayPoints: expectedAway,
      total,
      margin,
      threePT: (home.counts?.threePT || 0) + (away.counts?.threePT || 0),
      steals: (home.counts?.steals || 0) + (away.counts?.steals || 0),
      rebounds: (home.counts?.rebounds || 0) + (away.counts?.rebounds || 0),
      assists: (home.counts?.assists || 0) + (away.counts?.assists || 0)
    },
    probabilities: {
      homeWin: pHome,
      awayWin: 1 - pHome,
      homeCover: Number.isFinite(spreadLine) ? clamp(1 - normalCdf(spreadLine, margin, sdMargin), 0.01, 0.99) : null,
      over: Number.isFinite(totalLine) ? clamp(1 - normalCdf(totalLine, total, sdTotal), 0.01, 0.99) : null
    },
    counts,
    elo: { home: round(homeElo, 0), away: round(awayElo, 0), homeWin: eloHome },
    league: { avgPoints: lgAvg, homeCourt: hca, marginSd: sdMargin, totalSd: sdTotal },
    odds: {
      moneyline: mlOdds.fair ? { fair: mlOdds.fair.map(x => round(x, 4)), margin: round(mlOdds.margin, 4) } : null
    },
    markets,
    valueBets: markets.filter(m => m.ev != null && m.ev > 0),
    highlights: selectHighlights(markets.concat(extraMarkets), NBA_HIGHLIGHT_FAMILIES, 60),
    warnings: [
      !Number.isFinite(Number(odds.home)) ? "Sin cuotas de ganador: no se pudo calcular EV." : null
    ].filter(Boolean)
  };
}

/* ---------------------- Líneas de jugadores (props) ---------------------- */

/** Línea de casa con medio punto, evitando empates (push). */
export function propLine(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return null;
  return round(Math.round(v - 0.5) + 0.5, 1);
}

/**
 * Proyección de una estadística de jugador a partir de sus últimos juegos.
 * Pondera más lo reciente, calcula desviación real y probabilidad normal.
 */
export function playerStatProjection(input = {}) {
  const values = (input.games || [])
    .filter(g => g && !g.dnp && Number.isFinite(Number(g.value)))
    .map(g => Number(g.value));
  const n = values.length;
  if (!n) {
    return { mean: null, sd: null, line: input.line ?? null, over: null, under: null, n: 0, reliability: 0 };
  }
  const maxGames = clamp(Math.round(Number(input.maxGames) || 8), 3, 20);
  const decay = clamp(Number(input.decay) || 0.85, 0.5, 0.99);
  const recent = values.slice(-maxGames);
  let weightSum = 0;
  let weighted = 0;
  recent.forEach((v, i) => {
    const w = Math.pow(decay, recent.length - 1 - i);
    weightSum += w;
    weighted += v * w;
  });
  let rawMean = weightSum ? weighted / weightSum : mean(recent);
  // Regresión suave hacia el promedio de toda la muestra disponible. Reduce
  // el ruido de rachas cortas sin eliminar la ponderación por recencia.
  const priorStrength = clamp(Number(input.priorStrength) || 0, 0, 20);
  const overall = mean(values);
  if (priorStrength > 0 && overall != null) {
    rawMean = (rawMean * recent.length + overall * priorStrength) / (recent.length + priorStrength);
  }
  const factor = clamp(Number(input.factor) > 0 ? Number(input.factor) : 1, 0.85, 1.15);
  const projected = rawMean * factor;
  const sampleSd = recent.length > 1 ? Math.sqrt(variance(recent)) : null;
  const floor = Number(input.sdFloor) > 0 ? Number(input.sdFloor) : 1;
  const sd = Math.max(Number.isFinite(sampleSd) ? sampleSd : 0, floor);
  const line = Number.isFinite(Number(input.line)) ? Number(input.line) : propLine(projected);
  const over = line == null ? null : clamp(1 - normalCdf(line, projected, sd), 0.01, 0.99);
  return {
    stat: input.stat || null,
    mean: round(projected, 2),
    sd: round(sd, 2),
    line,
    over: over == null ? null : round(over, 4),
    under: over == null ? null : round(1 - over, 4),
    n,
    reliability: round(n / (n + 4), 3)
  };
}

/* ------------------------- Evaluación de backtesting --------------------- */

export function evaluateFootballMatch(projection, actual) {  const hg = Number(actual?.home);
  const ag = Number(actual?.away);
  if (!Number.isFinite(hg) || !Number.isFinite(ag)) return null;
  const actual1x2 = hg > ag ? 0 : hg === ag ? 1 : 2;
  const probs = [projection.probabilities.home, projection.probabilities.draw, projection.probabilities.away];
  const btts = hg >= 1 && ag >= 1;
  const over25 = hg + ag >= 3;
  return {
    multiclass: { probs, actualIndex: actual1x2 },
    btts: { probability: projection.probabilities.bttsYes, outcome: btts },
    over25: { probability: projection.probabilities.over25, outcome: over25 },
    bttsPair: { probability: projection.probabilities.bttsYes, outcome: btts },
    over25Pair: { probability: projection.probabilities.over25, outcome: over25 },
    goals: { predicted: projection.expected.totalGoals, actual: hg + ag },
    brier: brierScore(probs, actual1x2),
    logLoss: logLoss(probs, actual1x2),
    bttsBrier: binaryBrier(projection.probabilities.bttsYes, btts),
    bttsLogLoss: binaryLogLoss(projection.probabilities.bttsYes, btts),
    ouBrier: binaryBrier(projection.probabilities.over25, over25),
    ouLogLoss: binaryLogLoss(projection.probabilities.over25, over25),
    maeGoals: mae(projection.expected.totalGoals, hg + ag)
  };
}

export function evaluateNbaMatch(projection, actual) {
  const hg = Number(actual?.home);
  const ag = Number(actual?.away);
  if (!Number.isFinite(hg) || !Number.isFinite(ag)) return null;
  const homeWon = hg > ag;
  const totalLine = Number(actual?.line);
  const over = projection.probabilities.over;
  const hasOver = over != null && Number.isFinite(totalLine);
  const overHit = hasOver ? hg + ag > totalLine : null;
  return {
    winner: { probability: projection.probabilities.homeWin, outcome: homeWon },
    brier: binaryBrier(projection.probabilities.homeWin, homeWon),
    logLoss: binaryLogLoss(projection.probabilities.homeWin, homeWon),
    ouPair: hasOver ? { probability: over, outcome: overHit } : null,
    ouBrier: hasOver ? binaryBrier(over, overHit) : null,
    ouLogLoss: hasOver ? binaryLogLoss(over, overHit) : null,
    maeTotal: mae(projection.expected.total, hg + ag),
    maeMargin: mae(projection.expected.margin, hg - ag),
    totalError: (hg + ag) - projection.expected.total,
    marginError: (hg - ag) - projection.expected.margin
  };
}

export function aggregateEvaluations(records) {
  const valid = (records || []).filter(Boolean);
  if (!valid.length) {
    return {
      n: 0,
      brier: null, logLoss: null,
      bttsBrier: null, bttsLogLoss: null,
      ouBrier: null, ouLogLoss: null,
      maeGoals: null, maeTotal: null, maeMargin: null,
      calibration: []
    };
  }
  const avg = key => {
    const vals = valid.map(r => r[key]).filter(v => Number.isFinite(Number(v)));
    return vals.length ? round(mean(vals), 4) : null;
  };
  return {
    n: valid.length,
    brier: avg("brier"),
    logLoss: avg("logLoss"),
    bttsBrier: avg("bttsBrier"),
    bttsLogLoss: avg("bttsLogLoss"),
    ouBrier: avg("ouBrier"),
    ouLogLoss: avg("ouLogLoss"),
    maeGoals: avg("maeGoals"),
    maeTotal: avg("maeTotal"),
    maeMargin: avg("maeMargin"),
    calibration: calibrationBins(
      valid.flatMap(r => [r.winner, r.bttsPair, r.over25Pair, r.ouPair]).filter(Boolean),
      10
    )
  };
}

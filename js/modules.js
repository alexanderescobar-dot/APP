(function(){
  var API_BASE = window.location.protocol === "file:" ? "http://localhost:3002" : "";
  function el(id){ return document.getElementById(id); }
  function fmt(n, d){ if(n == null || isNaN(n)) return "-"; return Number(n).toFixed(d == null ? 1 : d); }

  function setStatus(id, msg, isError){
    var s = el(id); if(!s) return;
    s.textContent = msg || "";
    s.className = "status" + (isError ? " error" : "");
  }

  async function fetchJson(url, options){
    var res;
    try { res = await fetch(API_BASE + url, options); }
    catch(e){ throw new Error("No se pudo conectar al servidor local. Inicia FutbolStats.bat o npm.cmd start."); }
    var data = await res.json().catch(function(){ return {}; });
    if(!res.ok) throw new Error(data.error || ("Error HTTP " + res.status));
    return data;
  }

  function addCell(tr, value){
    var td = document.createElement("td");
    td.textContent = value == null ? "-" : String(value);
    tr.appendChild(td);
  }

  function addProb(box, label, value, suffix){
    var d = document.createElement("div");
    d.className = "prob-box";
    d.innerHTML = "<div>" + label + "</div><div class='value'>" + value + (suffix || "") + "</div>";
    (box || el("bt-summary")).appendChild(d);
  }

  var btMatches = [];

  async function loadBtCompetitions(){
    var sel = el("bt-competition");
    if (el("bt-sport").value === "nba") {
      sel.innerHTML = '<option value="NBA">NBA</option>';
      return;
    }
    try {
      var data = await fetchJson("/api/competitions");
      sel.innerHTML = "";
      (data.competitions || []).forEach(function(c){
        var opt = document.createElement("option");
        opt.value = c.code || c.id;
        opt.textContent = c.name + (c.area ? " (" + c.area + ")" : "");
        sel.appendChild(opt);
      });
      if(!sel.options.length) sel.innerHTML = '<option value="">Sin competiciones</option>';
    } catch(e){
      setStatus("bt-status", "No se pudieron cargar competiciones: " + e.message, true);
    }
  }

  function renderBtMatches(){
    var q = (el("bt-search").value || "").toLowerCase();
    var list = el("bt-matches");
    list.innerHTML = "";
    var filtered = btMatches.filter(function(m){
      if(!q) return true;
      var hay = ((m.homeTeam?.name || "") + " " + (m.awayTeam?.name || "") + " " +
        (m.homeTeam?.shortName || "") + " " + (m.awayTeam?.shortName || "")).toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    if(!filtered.length){
      list.innerHTML = '<div class="status">No hay partidos para ese filtro. Aumenta los días o carga de nuevo.</div>';
      return;
    }
    filtered.forEach(function(m){
      var date = new Date(m.utcDate);
      var ds = isNaN(date) ? m.utcDate : date.toLocaleString();
      var score = m.score ? (m.score.home + " - " + m.score.away) : "";
      var item = document.createElement("div");
      item.className = "match-item";
      item.innerHTML = '<div><div class="match-teams">' + (m.homeTeam?.name || "Local") + ' vs ' + (m.awayTeam?.name || "Visitante") + '</div>' +
        '<div class="match-meta">' + ds + ' · ' + (m.competition?.name || "") + ' · ' + score + '</div></div>' +
        '<button type="button" class="secondary">Ver análisis</button>';
      item.querySelector("button").addEventListener("click", function(){ selectBtMatch(m.id); });
      list.appendChild(item);
    });
  }

  async function loadBtMatches(){
    var sport = el("bt-sport").value;
    var comp = sport === "nba" ? "NBA" : el("bt-competition").value;
    if(!comp){ setStatus("bt-status", "Selecciona una competición.", true); return; }
    setStatus("bt-status", "Cargando partidos pasados...");
    try {
      var days = comp === "LIGAPRO" ? 120 : 60;
      var url = "/api/history/matches?competition=" + encodeURIComponent(comp) + "&days=" + days;
      var data = await fetchJson(url);
      btMatches = data.matches || [];
      el("bt-selected").hidden = true;
      el("bt-result-card").hidden = true;
      renderBtMatches();
      setStatus("bt-status", btMatches.length
        ? ("Se cargaron " + btMatches.length + " partidos pasados.")
        : "No hay partidos en ese rango. Aumenta los días.");
    } catch(e){
      setStatus("bt-status", "Error: " + e.message, true);
    }
  }

  async function selectBtMatch(id){
    var sport = el("bt-sport").value;
    setStatus("bt-status", "Reconstruyendo el análisis previo al partido...");
    try {
      var url = "/api/backtest/match?sport=" + sport + "&matchId=" + encodeURIComponent(id);
      if(sport === "football"){
        url += "&competition=" + encodeURIComponent(el("bt-competition").value);
      }
      var data = await fetchJson(url);
      renderBtResult(data, sport);
      setStatus("bt-status", "Análisis listo.");
    } catch(e){
      setStatus("bt-status", "Error: " + e.message, true);
    }
  }

  function addStatRow(label, va, vb){
    var tr = document.createElement("tr");
    addCell(tr, label); addCell(tr, va); addCell(tr, vb);
    el("bt-stats-rows").appendChild(tr);
  }

  function addRealRow(label, va, vb, total){
    var tr = document.createElement("tr");
    addCell(tr, label); addCell(tr, va); addCell(tr, vb); addCell(tr, total);
    el("bt-real-rows").appendChild(tr);
  }

  function renderBtResult(data, sport){
    var m = data.match || {};
    var d = new Date(m.utcDate);
    var ds = isNaN(d) ? m.utcDate : d.toLocaleString();
    var score = data.actual ? (data.actual.home + " - " + data.actual.away) : "-";

    var selected = el("bt-selected");
    selected.hidden = false;
    var marketNote = data.analysis?.market?.blended
      ? " · 1X2 mezclado con cuotas justas" + (data.analysis.market.bookmaker ? " (" + data.analysis.market.bookmaker + ")" : "")
      : "";
    selected.innerHTML = "<strong>Partido:</strong> " + (m.homeTeam?.name || "Local") + " vs " + (m.awayTeam?.name || "Visitante") +
      "<br><span class='hint'>" + ds + " · " + (m.competition?.name || "") + " · Marcador: " + score + marketNote + "</span>" +
      (data.note ? "<br><span class='hint'>" + data.note + "</span>" : "");

    var box = el("bt-summary"); box.innerHTML = "";
    var s = data.summary || {};
    addProb(box, "Pronósticos correctos", (s.correct || 0) + "/" + (s.checked || 0), "");
    addProb(box, "Efectividad", fmt(s.acc, 1), "%");
    addProb(box, "Mejor línea cumplida", s.bestHit ? fmt(s.bestHit.probability, 1) : "-", s.bestHit ? "%" : "");
    addProb(box, "Marcador real", score, "");
    var metrics = s.metrics || data.metrics || {};
    if (metrics.brier != null) addProb(box, "Brier (menor mejor)", fmt(metrics.brier, 4), "");
    if (metrics.logLoss != null) addProb(box, "Log Loss (menor mejor)", fmt(metrics.logLoss, 4), "");
    if (metrics.maeGoals != null) addProb(box, "MAE goles", fmt(metrics.maeGoals, 2), "");
    if (metrics.maeTotal != null) addProb(box, "MAE puntos", fmt(metrics.maeTotal, 2), "");
    el("bt-note").textContent = s.bestHit
      ? ("Línea cumplida con mayor probabilidad: " + s.bestHit.option + " (" + fmt(s.bestHit.probability, 1) + "%).")
      : "No hay líneas verificables para este partido.";

    el("bt-th-home").textContent = (data.home?.name || "Local") + " (Local)";
    el("bt-th-away").textContent = (data.away?.name || "Visitante") + " (Visitante)";
    var statsBody = el("bt-stats-rows"); statsBody.innerHTML = "";
    if(sport === "football"){
      addStatRow("Partidos analizados", data.home?.played, data.away?.played);
      addStatRow("Victorias", data.home?.wins, data.away?.wins);
      addStatRow("Empates", data.home?.draws, data.away?.draws);
      addStatRow("Derrotas", data.home?.losses, data.away?.losses);
      addStatRow("Goles a favor", data.home?.gf, data.away?.gf);
      addStatRow("Goles en contra", data.home?.ga, data.away?.ga);
      addStatRow("Prom. goles a favor", fmt(data.home?.avgGF, 2), fmt(data.away?.avgGF, 2));
      addStatRow("Prom. goles en contra", fmt(data.home?.avgGA, 2), fmt(data.away?.avgGA, 2));
      addStatRow("% victorias", fmt(data.home?.winPct, 1) + "%", fmt(data.away?.winPct, 1) + "%");
      addStatRow("Muestra temporada", data.home?.windows?.season?.played ?? data.home?.played, data.away?.windows?.season?.played ?? data.away?.played);
      addStatRow("Muestra local/visitante", data.home?.venueGames ?? "-", data.away?.venueGames ?? "-");
      addStatRow("Elo", fmt(data.home?.elo, 0), fmt(data.away?.elo, 0));
      addStatRow("Forma", data.home?.form, data.away?.form);
    } else {
      addStatRow("Juegos analizados", data.home?.played, data.away?.played);
      addStatRow("Victorias", data.home?.wins, data.away?.wins);
      addStatRow("Derrotas", data.home?.losses, data.away?.losses);
      addStatRow("Prom. puntos a favor", fmt(data.home?.avgPF, 1), fmt(data.away?.avgPF, 1));
      addStatRow("Prom. puntos en contra", fmt(data.home?.avgPA, 1), fmt(data.away?.avgPA, 1));
      addStatRow("Prom. 3PT", fmt(data.home?.threePT, 1), fmt(data.away?.threePT, 1));
      addStatRow("Prom. robos", fmt(data.home?.steals, 1), fmt(data.away?.steals, 1));
      addStatRow("Prom. rebotes", fmt(data.home?.rebounds, 1), fmt(data.away?.rebounds, 1));
      addStatRow("Prom. asistencias", fmt(data.home?.assists, 1), fmt(data.away?.assists, 1));
      addStatRow("Forma", data.home?.form, data.away?.form);
    }

    var rowsBody = el("bt-rows"); rowsBody.innerHTML = "";
    (data.rows || []).forEach(function(r){
      var tr = document.createElement("tr");
      tr.className = r.status === "hit" ? "hit-row" : r.status === "miss" ? "miss-row" : "unknown-row";
      addCell(tr, r.group);
      addCell(tr, r.option + (r.isTop ? " ⭐" : ""));
      addCell(tr, r.probability == null ? "-" : fmt(r.probability, 1) + "%");
      addCell(tr, r.actual);
      addCell(tr, r.status === "hit" ? "✔ cumplido" : r.status === "miss" ? "✘ fallado" : "— sin dato");
      rowsBody.appendChild(tr);
    });

    el("bt-real-home").textContent = data.home?.name || "Local";
    el("bt-real-away").textContent = data.away?.name || "Visitante";
    var realBody = el("bt-real-rows"); realBody.innerHTML = "";
    var st = data.actualStats || {};
    if(sport === "football" && st.home){
      addRealRow("Tiros", st.home.shots, st.away.shots, st.totals?.shots);
      addRealRow("Córners", st.home.corners, st.away.corners, st.totals?.corners);
      addRealRow("Tarjetas amarillas", st.home.yellow, st.away.yellow, null);
      addRealRow("Tarjetas rojas", st.home.red, st.away.red, null);
      addRealRow("Tarjetas totales", null, null, st.totals?.cards);
    } else if(sport === "nba"){
      addRealRow("Marcador final", data.actual?.home, data.actual?.away, (data.actual?.home || 0) + (data.actual?.away || 0));
    } else {
      addRealRow("Estadísticas reales", "Sin dato", "Sin dato", "-");
    }
    if (window.ConfidenceThermometer && data.analysis && data.analysis.confidence) {
      window.ConfidenceThermometer.show(data.analysis.confidence, {
        title: sport === "nba" ? "NBA · Ganador" : "Fútbol · Ambos marcan",
        note: sport === "nba"
          ? "Basado en la probabilidad calibrada del ganador. No es una garantía."
          : "Mide la confianza del pick de BTTS (Sí/No). Úsalo como filtro, no como garantía."
      });
    }
    el("bt-result-card").hidden = false;
  }

  function prepareImage(file){
    return new Promise(function(resolve, reject){
      var reader = new FileReader();
      reader.onload = function(){
        var img = new Image();
        img.onload = function(){
          var max = 1800;
          var scale = Math.min(1, max / Math.max(img.width, img.height));
          var w = Math.round(img.width * scale);
          var h = Math.round(img.height * scale);
          var canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          var url = canvas.toDataURL("image/jpeg", 0.9);
          resolve({ dataUrl: url, preview: url, width: w, height: h });
        };
        img.onerror = function(){ reject(new Error("No se pudo abrir la imagen. Usa PNG o JPG.")); };
        img.src = reader.result;
      };
      reader.onerror = function(){ reject(new Error("No se pudo leer la imagen.")); };
      reader.readAsDataURL(file);
    });
  }

  function showAiPreview(file){
    var box = el("ai-preview");
    if(!box) return;
    prepareImage(file).then(function(img){
      box.src = img.preview;
      box.hidden = false;
      setStatus("ai-status", "Captura cargada (" + img.width + "x" + img.height + "). Pulsa Leer porcentajes.");
    }).catch(function(e){ setStatus("ai-status", e.message, true); });
  }

  async function runAi(){
    var file = el("ai-file").files && el("ai-file").files[0];
    if(!file){ setStatus("ai-status", "Selecciona una captura primero.", true); return; }
    setStatus("ai-status", "Leyendo captura con IA...");
    try {
      var img = await prepareImage(file);
      var box = el("ai-preview");
      if(box){ box.src = img.preview; box.hidden = false; }
      var data = await fetchJson("/api/ai/screenshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: img.dataUrl, note: el("ai-note").value || "" })
      });
      var body = el("ai-rows"); body.innerHTML = "";
      var lines = data.lines || [];
      lines.forEach(function(line){
        var tr = document.createElement("tr");
        addCell(tr, line.label);
        addCell(tr, line.group || "-");
        addCell(tr, line.percent ? line.percent + (line.calculated ? " (calc.)" : "") : "-");
        addCell(tr, line.fairPercent != null ? fmt(line.fairPercent, 1) + "%" : "-");
        addCell(tr, line.raw);
        body.appendChild(tr);
      });
      var groupText = (data.groups || []).map(function(g){
        return g.group + ": " + g.lines + " líneas, margen " + fmt(g.margin, 1) + "%";
      }).join(" · ");
      el("ai-note-out").textContent = (data.note || "") + (groupText ? " | " + groupText : "");
      el("ai-result-card").hidden = false;
      var provider = data.provider === "gemini" ? " · Gemini" : data.provider === "openai" ? " · OpenAI" : "";
      if(lines.length === 0){
        setStatus("ai-status", "No se detectaron líneas en la captura. Prueba con una imagen más nítida o recortada." , true);
      } else {
        var calc = lines.filter(function(l){ return l.calculated; }).length;
        var groups = data.groups || [];
        var withVig = groups.filter(function(g){ return g.margin > 0.5; });
        var vigText = withVig.length ? " · " + withVig.length + " grupos con margen normalizado" : "";
        setStatus("ai-status", "Listo: " + lines.length + " líneas detectadas" + (calc ? " (" + calc + " calculadas desde cuota)" : "") + vigText + provider + ".");
      }
    } catch(e){
      setStatus("ai-status", "Error: " + e.message, true);
    }
  }

  function resetBt(){ 
    btMatches = [];
    el("bt-matches").innerHTML = "";
    el("bt-selected").hidden = true;
    el("bt-result-card").hidden = true;
    setStatus("bt-status", "");
  }

  el("bt-load").addEventListener("click", loadBtMatches);
  el("bt-search").addEventListener("input", renderBtMatches);
  el("bt-competition").addEventListener("change", function(){ resetBt(); loadBtMatches(); });
  el("bt-sport").addEventListener("change", async function(){
    resetBt();
    await loadBtCompetitions();
    loadBtMatches();
  });
  var btTab = document.querySelector('.tab[data-tab="backtest"]');
  if(btTab) btTab.addEventListener("click", function(){ if(!btMatches.length) loadBtMatches(); });
  el("ai-run").addEventListener("click", runAi);
  el("ai-file").addEventListener("change", function(){
    var f = el("ai-file").files && el("ai-file").files[0];
    if(f) showAiPreview(f);
  });
  async function runPlayerBacktest(){
    setStatus("bt-players-status", "Verificando líneas de jugadores... puede tardar unos segundos.");
    try {
      var data = await fetchJson("/api/backtest/nba-players?games=20&samples=20");
      var order = ["PTS", "REB", "AST"];
      var rows = el("bt-players-rows"); rows.innerHTML = "";
      order.forEach(function(key){
        var s = data.stats[key];
        var tr = document.createElement("tr");
        addCell(tr, key);
        addCell(tr, s.n);
        addCell(tr, s.mae == null ? "-" : fmt(s.mae, 2));
        addCell(tr, s.bias == null ? "-" : (s.bias > 0 ? "+" : "") + fmt(s.bias, 2));
        addCell(tr, s.pickAcc == null ? "-" : fmt(s.pickAcc, 1) + "%");
        addCell(tr, s.brier == null ? "-" : fmt(s.brier, 4));
        addCell(tr, s.highConfidence.n ? fmt(s.highConfidence.acc, 1) + "% (" + s.highConfidence.n + ")" : "-");
        addCell(tr, s.dnp);
        rows.appendChild(tr);
      });
      var totalN = order.reduce(function(a, k){ return a + (data.stats[k].n || 0); }, 0);
      var box = el("bt-players-summary"); box.innerHTML = "";
      addProb(box, "Líneas evaluadas", totalN, "");
      addProb(box, "Juegos verificados", data.games, "");
      addProb(box, "Jugadores que jugaron", data.availability.played + "/" + data.availability.projected, "");
      addProb(box, "DNP detectados", data.availability.dnp, "");
      var confBody = el("bt-players-confidence-rows"); confBody.innerHTML = "";
      (data.confidenceBins || []).forEach(function(b){
        var tr = document.createElement("tr");
        addCell(tr, b.label);
        addCell(tr, b.n);
        addCell(tr, b.acc == null ? "-" : fmt(b.acc, 1) + "%");
        addCell(tr, b.lift == null ? "-" : (b.lift > 0 ? "+" : "") + fmt(b.lift, 1) + " pp");
        confBody.appendChild(tr);
      });
      el("bt-players-confidence-wrap").hidden = !(data.confidenceBins || []).some(function(b){ return b.n > 0; });
      var sbody = el("bt-players-samples"); sbody.innerHTML = "";
      var sampleCount = 0;
      order.forEach(function(key){
        (data.samples[key] || []).forEach(function(r){
          sampleCount++;
          var tr = document.createElement("tr");
          tr.className = r.hit === true ? "hit-row" : r.hit === false ? "miss-row" : "unknown-row";
          var d = new Date(r.date);
          addCell(tr, isNaN(d) ? r.date : d.toLocaleDateString());
          addCell(tr, r.team || "-");
          addCell(tr, key);
          addCell(tr, r.player);
          addCell(tr, fmt(r.line, 1));
          addCell(tr, fmt(r.probOver * 100, 1) + "%");
          addCell(tr, r.probUnder == null ? fmt((1 - r.probOver) * 100, 1) + "%" : fmt(r.probUnder * 100, 1) + "%");

          var pickTd = document.createElement("td");
          pickTd.textContent = r.pick || (r.probOver >= 0.5 ? "OVER" : "UNDER");
          pickTd.className = (r.pick || (r.probOver >= 0.5 ? "OVER" : "UNDER")) === "OVER" ? "pick-over" : "pick-under";
          tr.appendChild(pickTd);

          addCell(tr, fmt(r.predicted, 1));
          addCell(tr, r.actual == null ? "-" : fmt(r.actual, 0));

          var resTd = document.createElement("td");
          if (r.hit === true) { resTd.textContent = "✔ Acertó"; resTd.className = "cell-hit"; }
          else if (r.hit === false) { resTd.textContent = "✘ Falló"; resTd.className = "cell-miss"; }
          else { resTd.textContent = "— sin dato"; resTd.className = "cell-unknown"; }
          tr.appendChild(resTd);
          sbody.appendChild(tr);
        });
      });
      el("bt-players-table-wrap").hidden = false;
      el("bt-players-samples-wrap").hidden = false;
      var sNote = el("bt-players-samples-note");
      if (sNote) sNote.textContent = "Mostrando " + sampleCount + " líneas (" + (data.samplesPerStat || 20) + " como máximo por estadística, las más recientes). ";
      box.hidden = false;
      el("bt-players-note").textContent = data.note || "";
      setStatus("bt-players-status", "Listo: " + totalN + " líneas evaluadas en " + data.games + " juegos.");
    } catch(e){
      setStatus("bt-players-status", "Error: " + e.message, true);
    }
  }

  function fmtKickoff(iso){
    if(!iso) return "";
    var d = new Date(iso);
    if(isNaN(d.getTime())) return "";
    try {
      return d.toLocaleString("es-ES", { weekday:"short", day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit" });
    } catch(e){ return d.toLocaleString(); }
  }

  function pctClass(p){
    if(p >= 65) return "pct-high";
    if(p >= 55) return "pct-mid";
    return "pct-low";
  }

  function parlayReason(l){
    return l.reason || l.validationLabel || l.validation || "-";
  }

  function buildLineTable(lines, includeMatch){
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    thead.innerHTML = includeMatch
      ? "<tr><th>Partido</th><th>Línea</th><th>%</th><th>Por qué</th></tr>"
      : "<tr><th>Línea</th><th>%</th><th>Por qué</th></tr>";
    table.appendChild(thead);
    var tbody = document.createElement("tbody");
    lines.forEach(function(l){
      var tr = document.createElement("tr");
      if(includeMatch) addCell(tr, l.match || "-");
      addCell(tr, l.market || "-");
      var pct = document.createElement("td");
      pct.className = pctClass(l.probability);
      pct.textContent = l.probability == null ? "-" : fmt(l.probability, 1) + "%";
      tr.appendChild(pct);
      var why = document.createElement("td");
      why.className = "parlay-reason";
      why.textContent = parlayReason(l);
      tr.appendChild(why);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
  }

  function renderParlayTier(container, title, tier, note){
    var wrap = document.createElement("div");
    wrap.className = "table-wrap";
    var h = document.createElement("h3");
    if (!tier || !tier.legs || !tier.legs.length){
      h.textContent = title;
      wrap.appendChild(h);
      var empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = (tier && tier.note) || "Sin líneas suficientes.";
      wrap.appendChild(empty);
      container.appendChild(wrap);
      return;
    }
    h.textContent = title + " · " + fmt(tier.probability, 1) + "% (" + (tier.label || "-") + ")";
    wrap.appendChild(h);
    wrap.appendChild(buildLineTable(tier.legs, true));
    var p = document.createElement("p");
    p.className = "hint";
    p.textContent = note;
    wrap.appendChild(p);
    container.appendChild(wrap);
  }

  function renderMatchBreakdown(container, lines){
    container.innerHTML = "";
    var title = document.createElement("h2");
    title.textContent = "Líneas por partido";
    container.appendChild(title);

    var groups = new Map();
    (lines || []).forEach(function(l){
      var key = l.matchId || l.match;
      if(!groups.has(key)){
        groups.set(key, {
          match: l.match || "-",
          competition: l.competition || "",
          kickoff: l.kickoff,
          lines: []
        });
      }
      groups.get(key).lines.push(l);
    });

    if(!groups.size){
      var empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "No hay líneas para mostrar.";
      container.appendChild(empty);
      return;
    }

    var list = Array.from(groups.values());
    list.forEach(function(g){
      g.best = Math.max.apply(null, g.lines.map(function(l){ return Number(l.probability) || 0; }));
    });
    list.sort(function(a, b){ return b.best - a.best; });

    list.forEach(function(g){
      var h = document.createElement("h3");
      h.className = "parlay-match";
      h.textContent = g.match;
      container.appendChild(h);

      var meta = document.createElement("p");
      meta.className = "parlay-match-meta";
      meta.textContent = [g.competition, fmtKickoff(g.kickoff)].filter(Boolean).join(" · ");
      container.appendChild(meta);

      var sorted = g.lines.slice().sort(function(a, b){
        return (Number(b.probability) || 0) - (Number(a.probability) || 0);
      });
      var high = sorted.filter(function(l){ return Number(l.probability) >= 65; });
      var low = sorted.filter(function(l){ return Number(l.probability) < 65; });

      if(high.length){
        var hs = document.createElement("p");
        hs.className = "parlay-sub";
        hs.textContent = "Alta probabilidad · 65% o más";
        container.appendChild(hs);
        container.appendChild(buildLineTable(high, false));
      } else {
        var none = document.createElement("p");
        none.className = "hint";
        none.textContent = "Sin líneas de alta probabilidad en este partido.";
        container.appendChild(none);
      }

      if(low.length){
        var ls = document.createElement("p");
        ls.className = "parlay-sub parlay-sub-low";
        ls.textContent = "Menor probabilidad · ordenadas de mayor a menor";
        container.appendChild(ls);
        container.appendChild(buildLineTable(low, false));
      }
    });
  }

  async function runParlay(){
    setStatus("bt-parlay-status", "Analizando partidos y líneas del día...");
    try {
      var daysSel = el("bt-parlay-days");
      var days = daysSel ? daysSel.value : "2";
      var data = await fetchJson("/api/parlay/football?days=" + encodeURIComponent(days));
      var s = data.summary || {};
      var all = data.lines || [];
      var highCount = all.filter(function(l){ return Number(l.probability) >= 65; }).length;
      var p = data.parlay || {};
      var box = el("bt-parlay-summary"); box.innerHTML = "";
      addProb(box, "Partidos", s.matches == null ? 0 : s.matches, "");
      addProb(box, "Líneas alta prob.", highCount, "");
      addProb(box, "Parley combinado", p.probability == null ? "-" : fmt(p.probability, 1), p.probability == null ? "" : "%");
      box.hidden = false;

      var tiers = el("bt-parlay-tiers"); tiers.innerHTML = "";
      renderParlayTier(tiers, "Parley recomendado", data.parlay,
        "Las líneas más probables entre mercados validados y de modelo. Cada línea extra baja el porcentaje final.");
      renderParlayTier(tiers, "Parley conservador", data.conservative,
        "Solo BTTS y O/U 2.5, los mercados base con validación histórica.");
      renderParlayTier(tiers, "Parley ampliado", data.extended,
        "Incluye una línea estimada por familia. Es el más riesgoso.");

      renderMatchBreakdown(el("bt-parlay-matches"), all);

      el("bt-parlay-note").textContent = "Ningún parley es 100% seguro. La probabilidad combinada es el producto de las líneas ya ajustadas. Verde = 65% o más, ámbar = 55–65%, rojo = menos de 55%.";
      setStatus("bt-parlay-status", s.matches
        ? ("Listo: " + s.matches + " partidos, " + s.lines + " líneas (" + highCount + " de alta probabilidad).")
        : "No hay partidos próximos en las competiciones disponibles.");
    } catch(e){
      setStatus("bt-parlay-status", "Error: " + e.message, true);
    }
  }

  async function runConfidenceValidation(){
    var sport = el("bt-sport").value;
    var comp = sport === "nba" ? "NBA" : el("bt-competition").value;
    if(!comp){ setStatus("bt-confidence-status", "Selecciona una competición.", true); return; }
    var days = comp === "LIGAPRO" ? 120 : 60;
    var url = sport === "nba"
      ? "/api/backtest/nba?line=220.5"
      : "/api/backtest/football?competition=" + encodeURIComponent(comp) + "&days=" + days;
    setStatus("bt-confidence-status", "Validando bandas con partidos pasados...");
    try {
      var data = await fetchJson(url);
      var s = data.summary || {};
      var bins = s.confidenceBins || [];
      var scope = sport === "nba"
        ? "NBA: ganador del juego."
        : "Fútbol: pick de ambos marcan (BTTS).";
      var box = el("bt-confidence-summary"); box.innerHTML = "";
      var cases = bins.reduce(function(a, b){ return a + (b.n || 0); }, 0);
      var hits = bins.reduce(function(a, b){ return a + (b.hits || 0); }, 0);
      addProb(box, "Casos con confianza", cases, "");
      addProb(box, "Acierto global", cases ? fmt(hits / cases * 100, 1) : "-", cases ? "%" : "");
      addProb(box, "Partidos evaluados", s.total != null ? s.total : "-", "");
      box.hidden = false;

      var body = el("bt-confidence-rows"); body.innerHTML = "";
      bins.forEach(function(b){
        var tr = document.createElement("tr");
        addCell(tr, b.label);
        addCell(tr, b.n);
        addCell(tr, b.hits);
        addCell(tr, b.acc == null ? "-" : fmt(b.acc, 1) + "%");
        addCell(tr, b.lift == null ? "-" : (b.lift > 0 ? "+" : "") + fmt(b.lift, 1) + " pp");
        addCell(tr, b.avgConfidence == null ? "-" : fmt(b.avgConfidence, 1));
        body.appendChild(tr);
      });
      el("bt-confidence-wrap").hidden = false;
      var usable = bins.filter(function(b){ return b.n >= 5; });
      var monotonic = usable.every(function(b, i){
        return i === 0 || b.acc == null || usable[i - 1].acc == null || b.acc >= usable[i - 1].acc - 5;
      });
      el("bt-confidence-note").textContent =
        scope + " Una banda superior debería acertar más que una inferior. " +
        (usable.length < 2
          ? "Hay pocos casos por banda; amplía el rango de días para una lectura más estable."
          : monotonic
            ? "En esta muestra las bandas altas rinden igual o mejor que las bajas."
            : "En esta muestra hay una banda que no sigue el orden esperado; conviene tomar el termómetro con cautela.") +
        " Diferencia vs media = puntos porcentuales sobre el acierto global." +
        (sport !== "nba" && s.accTeamHome != null
          ? " Backtest de líneas del parley: local marca " + fmt(s.accTeamHome, 1) + "%, visitante marca " +
            fmt(s.accTeamAway, 1) + "%, 1ª mitad +0.5 " + fmt(s.accFH05, 1) + "% (" + s.fhSample +
            " partidos), 1ª mitad +1.5 " + fmt(s.accFH15, 1) + "%, +1.5 goles " + fmt(s.accOver15, 1) +
            "%, +3.5 goles " + fmt(s.accOver35, 1) + "%."
          : "");
      setStatus("bt-confidence-status", "Listo: " + cases + " casos evaluados en " + (s.total != null ? s.total : "-") + " partidos.");
    } catch(e){
      setStatus("bt-confidence-status", "Error: " + e.message, true);
    }
  }

  el("bt-confidence-btn").addEventListener("click", runConfidenceValidation);
  el("bt-players-btn").addEventListener("click", runPlayerBacktest);
  var parlayBtn = el("bt-parlay-btn");
  if (parlayBtn) parlayBtn.addEventListener("click", runParlay);

  var upcomingLoaded = false;
  var upcomingLoading = false;
  var playerViewButtons = document.querySelectorAll("#bt-players-tabs .subtab");

  function switchPlayerView(view){
    playerViewButtons.forEach(function(b){
      b.classList.toggle("active", b.getAttribute("data-view") === view);
    });
    el("bt-players-history").hidden = view !== "history";
    el("bt-players-upcoming").hidden = view !== "upcoming";
    if(view === "upcoming" && !upcomingLoaded && !upcomingLoading) runUpcomingProjections();
  }

  function statCellInfo(stat){
    if(!stat || stat.line == null || stat.over == null || stat.under == null){
      return { text: "-", strength: 0, title: "" };
    }
    var over = stat.over >= 0.5;
    var strength = Math.max(stat.over, stat.under) * 100;
    return {
      text: fmt(stat.line, 1) + " · " + (over ? "O" : "U") + " " + fmt(strength, 0) + "%",
      strength: strength,
      title: "Over " + fmt(stat.over * 100, 1) + "% · Under " + fmt(stat.under * 100, 1) + "%"
    };
  }

  function renderUpcomingGame(g){
    var card = document.createElement("div");
    card.className = "upcoming-game";
    var head = document.createElement("div");
    head.className = "upcoming-head";
    var d = new Date(g.date);
    var dateText = isNaN(d)
      ? g.date
      : d.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    var homeName = (g.home && g.home.name) ? g.home.name : "Local";
    var awayName = (g.away && g.away.name) ? g.away.name : "Visitante";
    head.innerHTML = '<div class="upcoming-teams"><span class="team-away">' + awayName +
      '</span> <span class="at">@</span> <span class="team-home">' + homeName + '</span></div>' +
      '<div class="upcoming-date">' + dateText + '</div>';
    card.appendChild(head);

    if (window.ConfidenceThermometer && g.confidence) {
      var thermo = window.ConfidenceThermometer.inline(g.confidence, {
        title: "Termómetro del juego",
        note: "Promedio de las 3 líneas más probables de esta mesa, ajustado por jugadores disponibles."
      });
      if (thermo) card.appendChild(thermo);
    }

    var wrap = document.createElement("div");
    wrap.className = "table-wrap";
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    thead.innerHTML = "<tr><th>Equipo</th><th>Jugador</th><th>Estado</th><th>Min</th><th>PTS</th><th>REB</th><th>AST</th></tr>";
    var tbody = document.createElement("tbody");
    var colored = [];
    (g.players || []).forEach(function(p){
      var tr = document.createElement("tr");
      if(p.available === false) tr.className = "unknown-row";
      addCell(tr, p.team || "-");
      addCell(tr, p.name || "-");
      addCell(tr, p.status || (p.available === false ? "No disponible" : "Sin reporte"));
      addCell(tr, fmt(p.minutes, 0));
      ["pts", "reb", "ast"].forEach(function(key){
        var info = statCellInfo(p[key]);
        var td = document.createElement("td");
        td.textContent = info.text;
        td.title = info.title;
        if(p.available !== false && info.strength >= 55) colored.push({ td: td, strength: info.strength, player: p.name || "-", stat: key.toUpperCase(), text: info.text, title: info.title });
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    // Las 3 líneas más probables del juego en verde fuerte; el resto (>=55%) en verde suave.
    var top = new Set(
      colored.slice()
        .sort(function(a, b){ return b.strength - a.strength; })
        .slice(0, 3)
        .map(function(c){ return c.td; })
    );
    colored.forEach(function(c){
      c.td.classList.add(top.has(c.td) ? "prop-strong" : "prop-mid");
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    card.appendChild(wrap);

    if (colored.length) {
      var picks = document.createElement("div");
      picks.className = "upcoming-picks";
      var label = document.createElement("span");
      label.className = "upcoming-picks-label";
      label.textContent = "Líneas más probables:";
      picks.appendChild(label);
      colored.slice().sort(function(a, b){ return b.strength - a.strength; }).slice(0, 3).forEach(function(c){
        var chip = document.createElement("span");
        chip.className = "pick-chip";
        chip.textContent = c.player + " " + c.stat + " · " + c.text;
        chip.title = c.title;
        picks.appendChild(chip);
      });
      card.appendChild(picks);
    }
    return card;
  }

  async function runUpcomingProjections(){
    if(upcomingLoading) return;
    upcomingLoading = true;
    setStatus("bt-upcoming-status", "Calculando proyecciones de los próximos juegos... puede tardar unos segundos.");
    try {
      var data = await fetchJson("/api/nba/upcoming-players?games=6");
      var list = el("bt-upcoming-list");
      list.innerHTML = "";
      if(!data.games || !data.games.length){
        setStatus("bt-upcoming-status", "No hay partidos próximos disponibles.");
      } else {
        data.games.forEach(function(g){ list.appendChild(renderUpcomingGame(g)); });
        setStatus("bt-upcoming-status", "Listo: " + data.games.length + " partidos proyectados.");
        upcomingLoaded = true;
      }
      el("bt-upcoming-note").textContent = data.note || "";
    } catch(e){
      setStatus("bt-upcoming-status", "Error: " + e.message, true);
      upcomingLoaded = false;
    } finally {
      upcomingLoading = false;
    }
  }

  playerViewButtons.forEach(function(b){
    b.addEventListener("click", function(){ switchPlayerView(b.getAttribute("data-view")); });
  });
  el("bt-upcoming-btn").addEventListener("click", runUpcomingProjections);

  loadBtCompetitions();
})();

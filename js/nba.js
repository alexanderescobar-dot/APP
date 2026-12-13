(function(){
  function num(id){ var v=document.getElementById(id).value; return v===""?null:Number(v); }
  function text(id){ return document.getElementById(id).value.trim(); }
  function setVal(id,v){ var el=document.getElementById(id); if(el) el.value = v ?? ""; }
  function fmt(n,d){ if(n==null||isNaN(n)) return "-"; return Number(n).toFixed(d==null?1:d); }
  function clamp(n,min,max){ return Math.max(min,Math.min(max,n)); }
  function markEst(id, state){
    var el=document.getElementById("est-"+id); if(!el) return;
    var s = state === true ? "estimated" : state === false ? "manual" : state;
    el.textContent = s === "real" ? "real" : s === "manual" ? "manual" : "estimado";
    el.className = "badge-est" + (s === "manual" ? " manual" : s === "real" ? " real" : "");
  }

  var API_BASE = window.location.protocol === "file:" ? "http://localhost:3002" : "";
  var currentGames = []; var selectedGame = null; var currentPlayers = null;

  function confidenceClass(label){
    return "conf-" + String(label || "").toLowerCase().replace(/\s+/g, "-");
  }

  function renderHighlights(highlights){
    var box = document.getElementById("nba-highlights");
    if(!box) return;
    box.innerHTML = "";
    if(!highlights || !highlights.length){ box.hidden = true; return; }
    var title = document.createElement("h3");
    title.textContent = "Lo más probable según el modelo";
    box.appendChild(title);
    var grid = document.createElement("div");
    grid.className = "highlight-grid";
    highlights.forEach(function(item){
      var div = document.createElement("div");
      div.className = "highlight-item";
      var group = document.createElement("span");
      group.className = "highlight-group";
      group.textContent = item.group;
      var option = document.createElement("strong");
      option.textContent = item.option;
      var prob = document.createElement("span");
      prob.className = "highlight-prob";
      prob.textContent = fmt(item.probability, 1) + "%";
      var conf = document.createElement("span");
      conf.className = "badge-conf " + confidenceClass(item.confidence);
      conf.textContent = item.confidence;
      div.appendChild(group); div.appendChild(option); div.appendChild(prob); div.appendChild(conf);
      grid.appendChild(div);
    });
    box.appendChild(grid);
    var note = document.createElement("p");
    note.className = "hint";
    note.textContent = "Los umbrales de total/handicap son estimaciones del motor, no líneas de casa de apuestas. No son garantías.";
    box.appendChild(note);
    box.hidden = false;
  }

  function statCell(stat){
    if(!stat || stat.line == null) return "-";
    if(stat.over == null) return fmt(stat.line, 1);
    var over = stat.over * 100;
    var pick = over >= 50 ? "O" : "U";
    var pct = over >= 50 ? over : 100 - over;
    return fmt(stat.line, 1) + " · " + fmt(pct, 0) + "% " + pick;
  }

  function statTitle(stat){
    if(!stat || stat.over == null) return "";
    return "Over " + fmt(stat.over * 100, 1) + "% · Under " + fmt(stat.under * 100, 1) + "%";
  }

  function propStrength(stat){
    if(!stat || stat.over == null) return 0;
    return Math.max(stat.over, 1 - stat.over) * 100;
  }

  function renderPlayers(players){
    var block = document.getElementById("nba-players-block");
    var body = document.getElementById("nba-players-body");
    if(!block || !body) return;
    var hasAny = players && ((players.home || []).length || (players.away || []).length);
    if(!hasAny){ block.hidden = true; return; }
    body.innerHTML = "";
    var names = {
      home: selectedGame?.homeTeam?.name || "Local",
      away: selectedGame?.awayTeam?.name || "Visitante"
    };
    var propCells = [];
    ["home", "away"].forEach(function(side){
      (players[side] || []).forEach(function(p){
        var tr = document.createElement("tr");
        if(p.available === false) tr.className = "unknown-row";
        var cells = [
          names[side],
          p.name,
          p.position || "-",
          p.status || (p.available === false ? "No disponible" : "Sin reporte"),
          fmt(p.minutes, 0),
          statCell(p.pts),
          statCell(p.reb),
          statCell(p.ast)
        ];
        cells.forEach(function(value, i){
          var td = document.createElement("td");
          td.textContent = value;
          if(i === 5) td.title = statTitle(p.pts);
          if(i === 6) td.title = statTitle(p.reb);
          if(i === 7) td.title = statTitle(p.ast);
          if(i === 3 && p.statusNote) td.title = p.statusNote;
          if(i >= 5 && p.available !== false){
            var stat = i === 5 ? p.pts : i === 6 ? p.reb : p.ast;
            propCells.push({ td: td, strength: propStrength(stat) });
          }
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
    });
    // Las 3 líneas más probables del juego se pintan en verde fuerte; el resto
    // con 55% o más queda en verde suave.
    var strongSet = new Set(
      propCells
        .filter(function(c){ return c.strength >= 55; })
        .sort(function(a, b){ return b.strength - a.strength; })
        .slice(0, 3)
        .map(function(c){ return c.td; })
    );
    propCells.forEach(function(c){
      if(strongSet.has(c.td)) c.td.classList.add("prop-strong");
      else if(c.strength >= 55) c.td.classList.add("prop-mid");
    });
    block.hidden = false;
  }

  function setStatus(msg, err){ var el=document.getElementById("nba-status"); el.textContent=msg||""; el.className="status"+(err?" error":""); }
  async function fetchJson(url, options){
    var opts = options || {};
    if(!opts.signal && window.AbortSignal && AbortSignal.timeout) opts = Object.assign({}, opts, { signal: AbortSignal.timeout(150000) });
    var res;
    try { res = await fetch(API_BASE + url, opts); }
    catch(e){
      if(e && (e.name === "TimeoutError" || e.name === "AbortError")) throw new Error("El servidor tardó demasiado. Vuelve a intentarlo en unos segundos.");
      throw new Error("No se pudo conectar al servidor local. Inicia FutbolStats.bat o npm.cmd start.");
    }
    var data = await res.json().catch(function(){return {};});
    if(!res.ok) throw new Error(data.error || ("Error HTTP "+res.status));
    return data;
  }

  function normalCDF(x, mean, sd){
    var z = (x-mean)/(sd*Math.sqrt(2));
    var t = 1/(1+0.3275911*Math.abs(z));
    var a1=0.254829592,a2=-0.284496736,a3=1.421413741,a4=-1.453152027,a5=1.061405429;
    var erf = 1 - (((((a5*t+a4)*t)+a3)*t+a2)*t+a1)*t*Math.exp(-z*z);
    var sign = z < 0 ? -1 : 1;
    return 0.5*(1+sign*erf);
  }

  var selectedWindows = { home: null, away: null };
  var selectedLeague = null;
  var teamElo = { A: null, B: null };

  function getTeam(prefix){
    var played=num("nba-played"+prefix)||1, wins=num("nba-wins"+prefix)||0, losses=num("nba-losses"+prefix)||0;
    var role = prefix === "A" ? "home" : "away";
    return {
      name: text("nba-name"+prefix)||("Equipo "+prefix),
      played, wins, losses,
      avgPF: num("nba-pf"+prefix)||112,
      avgPA: num("nba-pa"+prefix)||112,
      threePT: num("nba-3pt"+prefix)||12.5,
      steals: num("nba-stl"+prefix)||7.5,
      rebounds: num("nba-reb"+prefix)||44.0,
      assists: num("nba-ast"+prefix)||26.0,
      elo: teamElo[prefix] ?? null,
      windows: selectedWindows[role]?.windows || null,
      venueGames: selectedWindows[role]?.venueGames ?? null
    };
  }

  function teamPayload(t, role){
    var played = t.played || 1;
    var base = { played: played, wins: t.wins, losses: t.losses, pf: t.avgPF * played, pa: t.avgPA * played };
    var saved = selectedWindows[role];
    var windows = { season: base, last10: base, last5: base };
    if (saved && saved.windows) {
      windows.season = saved.windows.season || base;
      windows.last10 = saved.windows.last10 || base;
      windows[role] = saved.windows[role] || base;
    } else {
      windows[role] = base;
    }
    return {
      name: t.name, elo: t.elo, played: t.played, wins: t.wins, losses: t.losses,
      avgPF: t.avgPF, avgPA: t.avgPA,
      windows: windows,
      counts: { threePT: t.threePT, steals: t.steals, rebounds: t.rebounds, assists: t.assists }
    };
  }

  function readOdds(){
    return { home: num("nba-oddHome"), away: num("nba-oddAway"), over: num("nba-oddOver"), under: num("nba-oddUnder") };
  }

  function renderProjection(a,b,projection){
    var p = projection.probabilities, e = projection.expected;
    var homeWin = p.homeWin * 100, awayWin = p.awayWin * 100;

    document.getElementById("nba-labelA").textContent="Local: "+a.name;
    document.getElementById("nba-labelB").textContent="Visitante: "+b.name;
    document.getElementById("nba-probability").innerHTML =
      '<div class="prob-box"><div>'+a.name+' gana</div><div class="value">'+fmt(homeWin,1)+'%</div></div>' +
      '<div class="prob-box"><div>Total pts esperado</div><div class="value">'+fmt(e.total,1)+'</div></div>' +
      '<div class="prob-box"><div>'+b.name+' gana</div><div class="value">'+fmt(awayWin,1)+'%</div></div>';

    var mb=document.getElementById("nba-markets-body"); mb.innerHTML="";
    function row(m,r,pr,title){ var tr=document.createElement("tr"); if(title) tr.title=title; tr.innerHTML="<td>"+m+"</td><td>"+r+"</td><td><strong>"+pr+"</strong></td>"; mb.appendChild(tr); }
    (projection.markets || []).forEach(function(m){
      var prob = (m.modelProbability != null ? "mezcla " : "") + fmt(m.probability,1)+"%";
      if (m.modelProbability != null) prob += " · modelo "+fmt(m.modelProbability,1)+"%";
      if (m.odds != null) prob += " · cuota "+fmt(m.odds,2);
      if (m.fairProbability != null) prob += " · justa "+fmt(m.fairProbability,1)+"%";
      if (m.ev != null) prob += " · EV modelo "+(m.ev>0?"+":"")+fmt(m.ev,1)+"%";
      row(m.group, m.option, prob);
    });
    if (!(projection.markets || []).length) {
      row("Ganador", a.name, fmt(homeWin,1)+"%");
      row("Ganador", b.name, fmt(awayWin,1)+"%");
    }

    var fav = homeWin>=awayWin ? a.name : b.name;
    renderHighlights(projection.highlights);
    renderPlayers(currentPlayers);
    var warn = (projection.warnings || []).length ? " Avisos: " + projection.warnings.join(" ") : "";
    document.getElementById("nba-summary-text").textContent =
      (selectedGame ? (selectedGame.homeTeam.name+" (Local) vs "+selectedGame.awayTeam.name+" (Visitante). ") : "") +
      "Modelo: "+(projection.model?.name || "motor central")+". El motor estima favorito a "+fav+". Puntos esperados: "+fmt(e.homePoints,1)+"-"+fmt(e.awayPoints,1)+" (total "+fmt(e.total,1)+"). "+
      "Margen esperado: "+fmt(e.margin,1)+". "+
      "3PT, robos, rebotes y asistencias son estimados por defecto y editables."+warn+
      " Estimación estadística, no garantía.";
    document.getElementById("nba-results").hidden = false;
  }

  async function render(a,b){
    try {
      var data = await fetchJson("/api/calc/nba", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          home: teamPayload(a, "home"),
          away: teamPayload(b, "away"),
          league: selectedLeague || {},
          lines: {
            total: num("nba-linePts") ?? 220.5,
            threePT: num("nba-line3") ?? 24.5,
            steals: num("nba-lineStl") ?? 14.5,
            rebounds: num("nba-lineReb") ?? 88.5,
            assists: num("nba-lineAst") ?? 51.5
          },
          odds: readOdds()
        })
      });
      renderProjection(a,b,data.projection);
    } catch(e){
      setStatus("Error al calcular con el motor central: "+e.message, true);
    }
  }

  function renderGames(){
    var q = text("nba-search").toLowerCase();
    var list = document.getElementById("nba-games-list"); list.innerHTML="";
    var filtered = currentGames.filter(function(g){ return !q || (g.homeTeam.name+" "+g.awayTeam.name).toLowerCase().indexOf(q)!==-1; });
    if(!filtered.length){ list.innerHTML='<div class="status">No hay juegos para ese filtro.</div>'; return; }
    filtered.forEach(function(g){
      var item=document.createElement("div"); item.className="match-item";
      var d=new Date(g.utcDate); var ds=isNaN(d)?g.utcDate:d.toLocaleString();
      item.innerHTML='<div><div class="match-teams">'+g.homeTeam.name+' (Local) vs '+g.awayTeam.name+' (Visitante)</div><div class="match-meta">'+ds+' · NBA</div></div><button type="button" class="secondary">Analizar</button>';
      item.querySelector("button").addEventListener("click", function(){ selectGame(g.id); });
      list.appendChild(item);
    });
  }

  async function loadGames(){
    setStatus("Cargando juegos NBA...");
    try {
      var data = await fetchJson("/api/nba/games");
      currentGames = data.games || [];
      renderGames();
      setStatus(currentGames.length ? ("Se cargaron "+currentGames.length+" juegos.") : "No se encontraron juegos próximos.");
    } catch(e){ setStatus("Error: "+e.message, true); }
  }

  async function selectGame(id){
    setStatus("Cargando análisis NBA...");
    try {
      var data = await fetchJson("/api/nba/game-analysis?eventId="+encodeURIComponent(id));
      selectedGame = data.game;
      selectedWindows.home = data.home;
      selectedWindows.away = data.away;
      selectedLeague = data.league || null;
      currentPlayers = data.players || null;
      teamElo.A = data.home?.elo ?? null;
      teamElo.B = data.away?.elo ?? null;
      var h=data.home, a=data.away, est=data.estimated, statsSource = est?.source || "estimated";
      setVal("nba-nameA",h.name); setVal("nba-playedA",h.played||5); setVal("nba-winsA",h.wins||0); setVal("nba-lossesA",h.losses||0); setVal("nba-pfA",fmt(h.avgPF,1)); setVal("nba-paA",fmt(h.avgPA,1));
      setVal("nba-nameB",a.name); setVal("nba-playedB",a.played||5); setVal("nba-winsB",a.wins||0); setVal("nba-lossesB",a.losses||0); setVal("nba-pfB",fmt(a.avgPF,1)); setVal("nba-paB",fmt(a.avgPA,1));
      setVal("nba-3ptA", est.home.threePT); setVal("nba-stlA", est.home.steals); setVal("nba-rebA", est.home.rebounds); setVal("nba-astA", est.home.assists);
      setVal("nba-3ptB", est.away.threePT); setVal("nba-stlB", est.away.steals); setVal("nba-rebB", est.away.rebounds); setVal("nba-astB", est.away.assists);
      ["nba3A","nbastlA","nbarebA","nbaastA","nba3B","nbastlB","nbarebB","nbaastB"].forEach(function(k){ markEst(k, statsSource); });
      var box=document.getElementById("nba-selected"); var d=new Date(selectedGame.utcDate);
      box.hidden=false; box.innerHTML="<strong>Juego seleccionado:</strong> "+h.name+" (Local) vs "+a.name+" (Visitante)<br><span class='hint' style='color:#bbf7d0'>"+(isNaN(d)?selectedGame.utcDate:d.toLocaleString())+" · NBA</span><br><span class='hint' style='color:#fcd34d'>"+(est.note||"")+"</span>";
      setStatus("Datos cargados. Puedes editar y calcular.");
      await render(getTeam("A"), getTeam("B"));
    } catch(e){ setStatus("Error: "+e.message, true); }
  }

  ["nba-3ptA","nba-stlA","nba-rebA","nba-astA","nba-3ptB","nba-stlB","nba-rebB","nba-astB"].forEach(function(id, i){
    var keys=["nba3A","nbastlA","nbarebA","nbaastA","nba3B","nbastlB","nbarebB","nbaastB"];
    var el=document.getElementById(id); if(el) el.addEventListener("input", function(){ markEst(keys[i], "manual"); });
  });

  document.getElementById("nba-load-btn").addEventListener("click", loadGames);
  document.getElementById("nba-search").addEventListener("input", renderGames);
  document.getElementById("nba-form").addEventListener("submit", function(e){ e.preventDefault(); render(getTeam("A"), getTeam("B")); });

  document.querySelectorAll(".tab").forEach(function(btn){
    btn.addEventListener("click", function(){
      document.querySelectorAll(".tab").forEach(function(b){ b.classList.remove("active"); });
      btn.classList.add("active");
      var tab = btn.getAttribute("data-tab");
      document.querySelectorAll(".module").forEach(function(m){ m.hidden = m.id !== ("module-" + tab); });
    });
  });
})();

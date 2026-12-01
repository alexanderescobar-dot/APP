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
    el("bt-summary").appendChild(d);
  }

  async function loadBtCompetitions(){
    try {
      var data = await fetchJson("/api/competitions");
      var sel = el("bt-competition");
      sel.innerHTML = "";
      (data.competitions || []).forEach(function(c){
        var opt = document.createElement("option");
        opt.value = c.code || c.id;
        opt.textContent = c.name + (c.area ? " (" + c.area + ")" : "");
        sel.appendChild(opt);
      });
      if(!sel.options.length) sel.innerHTML = "<option value=''>Sin competiciones</option>";
    } catch(e){
      setStatus("bt-status", "No se pudieron cargar competiciones: " + e.message, true);
    }
  }

  function renderBacktest(data, sport){
    var box = el("bt-summary"); box.innerHTML = "";
    var s = data.summary || {};
    if(sport === "football"){
      addProb(box, "Partidos analizados", s.total, "");
      addProb(box, "Aciertos 1X2", fmt(s.acc1X2, 1), "%");
      addProb(box, "Aciertos BTTS", fmt(s.accBTTS, 1), "%");
      addProb(box, "Aciertos Over/Under 2.5", fmt(s.accOU25, 1), "%");
    } else {
      addProb(box, "Partidos analizados", s.total, "");
      addProb(box, "Aciertos ganador", fmt(s.accWinner, 1), "%");
      addProb(box, "Aciertos Over/Under " + fmt(data.line, 1), fmt(s.accOU, 1), "%");
    }

    var body = el("bt-rows"); body.innerHTML = "";
    (data.rows || []).forEach(function(r){
      var tr = document.createElement("tr");
      var d = new Date(r.date);
      var ds = isNaN(d) ? r.date : d.toLocaleDateString();
      addCell(tr, ds);
      addCell(tr, r.match);
      addCell(tr, r.score);
      if(sport === "football"){
        addCell(tr, r.pick + " (" + fmt(r.probs.L,1) + "/" + fmt(r.probs.E,1) + "/" + fmt(r.probs.V,1) + "%)");
        addCell(tr, r.actual);
        addCell(tr, "1X2 " + (r.hit1X2 ? "✓" : "✗") + " · BTTS " + (r.hitBTTS ? "✓" : "✗") + " · O2.5 " + (r.hitOU25 ? "✓" : "✗"));
      } else {
        addCell(tr, r.pick + " (" + fmt(r.winProb,1) + "%) · total " + fmt(r.expectedTotal,1));
        addCell(tr, r.actual + " · total " + r.totalActual);
        addCell(tr, "Ganador " + (r.hitWinner ? "✓" : "✗") + " · " + r.ouPred + " " + (r.hitOU ? "✓" : "✗"));
      }
      body.appendChild(tr);
    });
    el("bt-result-card").hidden = false;
  }

  async function runBacktest(){
    var sport = el("bt-sport").value;
    setStatus("bt-status", "Analizando partidos pasados...");
    try {
      var url = sport === "football"
        ? "/api/backtest/football?competition=" + encodeURIComponent(el("bt-competition").value || "PL") + "&days=" + encodeURIComponent(el("bt-days").value || 45)
        : "/api/backtest/nba?line=" + encodeURIComponent(el("bt-line").value || 220.5);
      var data = await fetchJson(url);
      renderBacktest(data, sport);
      setStatus("bt-status", "Listo: " + (data.summary?.total || 0) + " partidos analizados.");
    } catch(e){
      setStatus("bt-status", "Error: " + e.message, true);
    }
  }

  function fileToDataURL(file){
    return new Promise(function(resolve, reject){
      var reader = new FileReader();
      reader.onload = function(){ resolve(reader.result); };
      reader.onerror = function(){ reject(new Error("No se pudo leer la imagen.")); };
      reader.readAsDataURL(file);
    });
  }

  async function runAi(){
    var file = el("ai-file").files && el("ai-file").files[0];
    if(!file){ setStatus("ai-status", "Selecciona una captura primero.", true); return; }
    setStatus("ai-status", "Leyendo captura con IA...");
    try {
      var image = await fileToDataURL(file);
      var data = await fetchJson("/api/ai/screenshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: image, note: el("ai-note").value || "" })
      });
      var body = el("ai-rows"); body.innerHTML = "";
      (data.lines || []).forEach(function(line){
        var tr = document.createElement("tr");
        addCell(tr, line.label);
        addCell(tr, line.percent || "-");
        addCell(tr, line.raw);
        body.appendChild(tr);
      });
      el("ai-note-out").textContent = data.note || "";
      el("ai-result-card").hidden = false;
      setStatus("ai-status", "Listo: " + (data.lines || []).length + " líneas detectadas.");
    } catch(e){
      setStatus("ai-status", "Error: " + e.message, true);
    }
  }

  el("bt-run").addEventListener("click", runBacktest);
  el("ai-run").addEventListener("click", runAi);
  loadBtCompetitions();
})();

(function(){
  "use strict";

  var side = null;

  function clamp(n, min, max){ return Math.max(min, Math.min(max, n)); }

  function fmt(n, d){
    if(n == null || isNaN(n)) return "-";
    return Number(n).toFixed(d == null ? 0 : d);
  }

  function numOrNull(value){
    if(value == null || value === "") return null;
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function bandClass(label){
    return "band-" + String(label || "").toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, "-");
  }

  function normalize(confidence){
    if(!confidence) return null;
    var score = Number(confidence.score);
    if(!Number.isFinite(score)) return null;
    return {
      score: clamp(score, 0, 100),
      label: confidence.label || "Sin datos",
      probability: numOrNull(confidence.probability),
      pickName: confidence.pickName || null,
      pick: confidence.pick || null,
      sample: numOrNull(confidence.sample),
      agreement: typeof confidence.agreement === "boolean" ? confidence.agreement : null,
      availability: numOrNull(confidence.availability),
      available: numOrNull(confidence.available),
      total: numOrNull(confidence.total),
      n: numOrNull(confidence.n),
      context: confidence.context || null,
      advice: confidence.advice || null
    };
  }

  function detailRows(c){
    var rows = [];
    if(c.pickName){
      rows.push(["Pick", c.pickName + (c.probability == null ? "" : " · " + fmt(c.probability, 1) + "%")]);
    } else if(c.probability != null){
      rows.push(["Probabilidad del pick", fmt(c.probability, 1) + "%"]);
    }
    if(c.agreement != null) rows.push(["Acuerdo con el mercado", c.agreement ? "Sí" : "No"]);
    if(c.advice) rows.push(["Recomendación", c.advice]);
    if(c.sample != null) rows.push(["Muestra", c.sample + " partidos"]);
    if(c.availability != null) rows.push(["Jugadores disponibles", fmt(c.availability, 0) + "% (" + c.available + "/" + c.total + ")"]);
    if(c.n != null) rows.push(["Líneas consideradas", c.n]);
    if(c.context) rows.push(["Base", c.context]);
    return rows;
  }

  function gauge(c){
    var wrap = document.createElement("div");
    wrap.className = "thermo-gauge";
    wrap.setAttribute("aria-hidden", "true");
    var track = document.createElement("div");
    track.className = "thermo-track";
    var fill = document.createElement("div");
    fill.className = "thermo-fill " + bandClass(c.label);
    fill.style.height = c.score + "%";
    var needle = document.createElement("div");
    needle.className = "thermo-needle";
    needle.style.bottom = c.score + "%";
    track.appendChild(fill);
    track.appendChild(needle);
    var top = document.createElement("span");
    top.className = "thermo-mark thermo-mark-top";
    top.textContent = "100";
    var bottom = document.createElement("span");
    bottom.className = "thermo-mark thermo-mark-bottom";
    bottom.textContent = "0";
    wrap.appendChild(top);
    wrap.appendChild(track);
    wrap.appendChild(bottom);
    return wrap;
  }

  function readout(c){
    var box = document.createElement("div");
    box.className = "confidence-readout";
    var score = document.createElement("div");
    score.className = "confidence-score";
    score.textContent = fmt(c.score, 0);
    var band = document.createElement("div");
    band.className = "confidence-band " + bandClass(c.label);
    band.textContent = c.label;
    box.appendChild(score);
    box.appendChild(band);
    if(c.context){
      var context = document.createElement("div");
      context.className = "confidence-context";
      context.textContent = c.context;
      box.appendChild(context);
    }
    return box;
  }

  function details(c){
    var rows = detailRows(c);
    if(!rows.length) return null;
    var list = document.createElement("dl");
    list.className = "confidence-details";
    rows.forEach(function(row){
      var dt = document.createElement("dt");
      dt.textContent = row[0];
      var dd = document.createElement("dd");
      dd.textContent = row[1];
      list.appendChild(dt);
      list.appendChild(dd);
    });
    return list;
  }

  function renderSide(confidence, options){
    options = options || {};
    if(!side) side = document.getElementById("confidence-side");
    if(!side) return;
    var c = normalize(confidence);
    if(!c){
      side.hidden = true;
      side.innerHTML = "";
      return;
    }
    side.innerHTML = "";
    var card = document.createElement("div");
    card.className = "confidence-side-card " + bandClass(c.label);

    var head = document.createElement("div");
    head.className = "confidence-side-head";
    var title = document.createElement("span");
    title.className = "confidence-side-title";
    title.textContent = options.title || "Termómetro de confianza";
    var close = document.createElement("button");
    close.type = "button";
    close.className = "confidence-close";
    close.setAttribute("aria-label", "Cerrar termómetro");
    close.textContent = "×";
    close.addEventListener("click", function(){ side.hidden = true; });
    head.appendChild(title);
    head.appendChild(close);
    card.appendChild(head);

    var body = document.createElement("div");
    body.className = "confidence-side-body";
    body.appendChild(gauge(c));
    body.appendChild(readout(c));
    card.appendChild(body);

    var list = details(c);
    if(list) card.appendChild(list);

    var note = document.createElement("p");
    note.className = "confidence-note";
    note.textContent = options.note || "Basado en la probabilidad calibrada del pick. No es una garantía.";
    card.appendChild(note);

    side.appendChild(card);
    side.hidden = false;
  }

  function renderInline(confidence, options){
    options = options || {};
    var c = normalize(confidence);
    if(!c) return null;
    var box = document.createElement("div");
    box.className = "confidence-inline " + bandClass(c.label);
    box.setAttribute("role", "button");
    box.setAttribute("tabindex", "0");
    box.title = "Ver detalle del termómetro";

    var top = document.createElement("div");
    top.className = "confidence-inline-top";
    var label = document.createElement("span");
    label.textContent = options.title || "Termómetro del juego";
    var value = document.createElement("strong");
    value.textContent = fmt(c.score, 0) + " · " + c.label;
    top.appendChild(label);
    top.appendChild(value);

    var bar = document.createElement("div");
    bar.className = "confidence-inline-bar";
    var fill = document.createElement("span");
    fill.className = bandClass(c.label);
    fill.style.width = c.score + "%";
    bar.appendChild(fill);

    var meta = document.createElement("div");
    meta.className = "confidence-inline-meta";
    var bits = [];
    if(c.probability != null) bits.push("Prob. pick " + fmt(c.probability, 1) + "%");
    if(c.availability != null) bits.push("Disponibles " + fmt(c.availability, 0) + "%");
    if(c.n != null) bits.push(c.n + " líneas top");
    meta.textContent = bits.join(" · ") || "Confianza estimada";

    box.appendChild(top);
    box.appendChild(bar);
    box.appendChild(meta);

    function open(){
      renderSide(c, { title: options.title || "Termómetro del juego", note: options.note });
    }
    box.addEventListener("click", open);
    box.addEventListener("keydown", function(e){
      if(e.key === "Enter" || e.key === " "){ e.preventDefault(); open(); }
    });
    return box;
  }

  window.ConfidenceThermometer = {
    show: renderSide,
    inline: renderInline,
    hide: function(){ if(side) side.hidden = true; }
  };
})();

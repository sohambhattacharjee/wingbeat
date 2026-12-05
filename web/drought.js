(() => {
  "use strict";

  const element = id => document.getElementById("drought-" + id);
  const preset = {day: 142, fork: 129, shift: 14};
  const availableShifts = [7, 14, 21];
  const storedKey = "wingbeat-drought-v1";
  const monthOffsets = [0, 30, 61, 91, 122, 153, 183];
  const formatDate = new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
  const formatShort = new Intl.DateTimeFormat("en-US", {month: "short", day: "numeric", timeZone: "UTC"});
  const mapLayerTitles = {
    soil: ["Modeled soil storage", "0%", "100%", "#8b4425,#b68049,#e1c380,#66b9b1,#245d74"],
    vegetation: ["Modeled vegetation index", "0", "100", "#79513c,#ac834a,#cfc17d,#78ad77,#24634e"],
    rain: ["Daily rainfall", "0", "42+ mm", "#39393a,#3d7784,#60bec0,#b4ebdf"],
  };
  const monitorLabels = [
    ["None", "#36484a"], ["D0", "#f3da94"], ["D1", "#eaba6a"],
    ["D2", "#e58e51"], ["D3", "#c45649"], ["D4", "#782f41"],
  ];
  const tones = {reference: "#ebd9a6", alternate: "#9adde0"};
  const dateFor = (day, formatter = formatDate) => formatter.format(Date.UTC(2012, 3, 1 + day));
  const percentage = value => (value / 10).toFixed(1) + "%";
  const indexValue = value => (value / 10).toFixed(1);
  const rainfall = value => (value / 10).toFixed(1) + " mm";
  const defaultMode = () => window.innerWidth < 760 ? "swipe" : "side";

  let geometry;
  let atlas;
  let worker;
  let frame = null;
  let timer = null;
  let requested = 0;
  let responseInFlight = false;
  let layer = "soil";
  let chartMetric = "soil";
  let selected = null;
  let state = null;
  let swipe = .5;
  let expanded = false;

  function legalFork(day, shift) {
    return Number.isInteger(day) && day >= 0 && availableShifts.includes(shift)
      && day + 2 * shift < geometry.days;
  }

  function loadSettings() {
    try {
      const record = JSON.parse(localStorage.getItem(storedKey));
      if (record && Number.isInteger(record.day) && record.day >= 0 && record.day < geometry.days
          && availableShifts.includes(record.shift)
          && (record.fork === null || legalFork(record.fork, record.shift))) {
        return record;
      }
    } catch {
      // A fresh replay also works when browser storage is unavailable.
    }
    return {...preset};
  }

  function save() {
    try {
      localStorage.setItem(storedKey, JSON.stringify({day: frame.day, fork: frame.fork, shift: state.shift}));
    } catch {
      // The current replay is still available for the life of this page.
    }
  }

  function readFrame(buffer) {
    const data = new DataView(buffer);
    const day = data.getUint16(0, true);
    const fork = data.getUint16(2, true);
    const days = data.getUint16(4, true);
    const startOfTrends = 6 + geometry.width * geometry.height * 14;
    return {
      day, fork: fork === 65535 ? null : fork, days,
      cellValue: (index, offset) => data.getUint16(6 + index * 14 + offset * 2, true),
      temperature: (index, upper) => data.getInt8(6 + index * 14 + (upper ? 13 : 12)),
      hasWeather: index => data.getInt8(6 + index * 14 + 12) !== -128,
      metric: (dayIndex, offset) => data.getUint16(startOfTrends + dayIndex * 12 + offset * 2, true),
    };
  }

  function setNotice(message) {
    element("notice").textContent = message;
  }

  function request(action, options = {}) {
    const serial = ++requested;
    responseInFlight = true;
    worker.postMessage({action: "drought-" + action, serial, day: state.day, ...options});
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    element("play").textContent = "Play";
  }

  function goTo(day) {
    state.day = Math.min(geometry.days - 1, Math.max(0, day));
    element("day").value = state.day;
    element("date").textContent = dateFor(state.day);
    request("seek");
  }

  function runPreset() {
    pause();
    Object.assign(state, preset);
    element("shift").value = state.shift;
    element("day").value = state.day;
    if (layer === "monitor") setLayer("soil");
    request("fork", {fork: state.fork, shift: state.shift});
    setNotice("The Aug 23–Sep 5 rainfall window is moved to Aug 9–22. The two windows exchange dates.");
  }

  function setLayer(next) {
    layer = next;
    for (const button of document.querySelectorAll("[data-drought-layer]")) {
      button.setAttribute("aria-pressed", String(button.dataset.droughtLayer === next));
    }
    updateMap();
  }

  function selectPosition(position, name = null) {
    selected = {...position, name};
    if (!name) element("place").value = "";
    updateInspector();
    updateMap();
  }

  function cityLabel(city) {
    return city[4] ? city[0] + ", " + city[4] : city[0];
  }

  function updateMap() {
    if (!frame) return;
    const monitorIndex = geometry.monitorDates.findLastIndex(day => day <= frame.day);
    const compare = frame.fork !== null && layer !== "monitor";
    const mode = compare ? element("mode").value : "single";
    element("mode").disabled = !compare;
    element("right-key").hidden = mode !== "side" && mode !== "swipe";
    element("divider").hidden = mode !== "swipe";
    element("divider-control").hidden = mode !== "swipe";
    element("divider").style.setProperty("--wipe-at", swipe * 100 + "%");
    element("right-key").textContent = "Rain " + state.shift + " days earlier";
    if (layer === "monitor") {
      element("left-key").textContent = monitorIndex < 0 ? "First assessment: Apr 3"
        : "Archived assessment · " + dateFor(geometry.monitorDates[monitorIndex], formatShort);
    } else {
      element("left-key").textContent = mode === "difference" ? "Altered minus historical" : "Recorded weather";
    }
    updateLegend(mode);
    atlas.display({frame, layer, mode, swipe, monitorIndex, selected, scale: element("scale")});
  }

  function updateLegend(mode) {
    const root = element("legend");
    root.replaceChildren();
    if (layer === "monitor") {
      for (const [label, color] of monitorLabels) {
        const legend = document.createElement("span");
        const square = document.createElement("i");
        square.className = "drought-swatch";
        square.style.backgroundColor = color;
        legend.append(square, label);
        root.append(legend);
      }
      const note = document.createElement("span");
      note.textContent = "D0 abnormally dry · D4 exceptional drought";
      root.append(note);
      return;
    }
    const title = document.createElement("span");
    const left = document.createElement("span");
    const gradient = document.createElement("i");
    const right = document.createElement("span");
    const [label, low, high, palette] = mapLayerTitles[layer];
    const [less, more] = layer === "soil" ? ["−30 pp", "+30 pp"]
      : layer === "rain" ? ["−22 mm", "+22 mm"] : ["−30 points", "+30 points"];
    title.textContent = label;
    left.textContent = mode === "difference" ? less : low;
    right.textContent = mode === "difference" ? more : high;
    gradient.className = "drought-ramp";
    gradient.style.backgroundImage = "linear-gradient(to right," +
      (mode === "difference" ? "#b76843,#363d3c,#9ee0d1" : palette) + ")";
    root.append(title, left, gradient, right);
  }

  function updateInspector() {
    if (!selected || !frame) return;
    const column = Math.min(geometry.width - 1, Math.floor(selected.x * geometry.width));
    const row = Math.min(geometry.height - 1, Math.floor(selected.y * geometry.height));
    const cell = row * geometry.width + column;
    const {lon, lat} = atlas.unproject((column + .5) / geometry.width, (row + .5) / geometry.height);
    const coordinates = lat.toFixed(2) + "°N, " + Math.abs(lon).toFixed(2) + "°W";
    element("location").textContent = selected.name ? selected.name + " · " + coordinates : coordinates;
    const target = element("cell-values");
    if (!frame.hasWeather(cell)) {
      const status = document.createElement("p");
      status.textContent = "This cell is outside the weather dataset.";
      target.replaceChildren(status);
      return;
    }
    const isForked = frame.fork !== null;
    const table = document.createElement("table");
    table.className = "drought-cell-table";
    const heading = table.createTHead().insertRow();
    for (const label of ["Metric", "Historical", ...(isForked ? ["Early rain"] : [])]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      heading.append(th);
    }
    const values = table.createTBody();
    const matched = [
      ["Soil storage", 0, percentage],
      ["Vegetation index", 2, indexValue],
      ["Daily rainfall", 4, rainfall],
    ];
    const addRow = (label, historical, altered) => {
      const row = values.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = label;
      row.append(th);
      row.insertCell().textContent = historical;
      if (isForked) row.insertCell().textContent = altered;
    };
    for (const [label, offset, format] of matched) {
      addRow(label, format(frame.cellValue(cell, offset)), format(frame.cellValue(cell, offset + 1)));
    }
    const air = frame.temperature(cell, false) + "–" + frame.temperature(cell, true) + " °C";
    addRow("Air temperature", air, air);
    target.replaceChildren(table);
  }

  function drawChart() {
    if (!frame) return;
    const canvas = element("chart");
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const ctx = canvas.getContext("2d");
    ctx.scale(pixelRatio, pixelRatio);
    const offset = chartMetric === "soil" ? 0 : 1;
    const label = chartMetric === "soil" ? "Soil storage" : "Vegetation index";
    const formatter = chartMetric === "soil" ? percentage : indexValue;
    const series = [
      Array.from({length: frame.days}, (_, day) => frame.metric(day, offset)),
      Array.from({length: frame.days}, (_, day) => frame.metric(day, offset + 3)),
    ];
    const maxValue = Math.max(200, Math.ceil(Math.max(...series[0], ...series[1]) / 200) * 200);
    const x = day => 38 + day / (frame.days - 1) * (width - 50);
    const y = value => (height - 23) - value / maxValue * (height - 35);
    if (frame.fork !== null) {
      ctx.fillStyle = "#a2d8d51d";
      const end = Math.min(frame.days - 1, frame.fork + 2 * state.shift);
      ctx.fillRect(x(frame.fork), 11, x(end) - x(frame.fork), height - 34);
    }
    ctx.font = "11px ui-monospace, monospace";
    ctx.fillStyle = "#bbc5bc";
    ctx.textAlign = "right";
    for (let mark = 0; mark <= 4; mark++) {
      const value = mark * maxValue / 4;
      ctx.strokeStyle = "#384949";
      ctx.beginPath();
      ctx.moveTo(x(0), y(value));
      ctx.lineTo(x(frame.days - 1), y(value));
      ctx.stroke();
      ctx.fillText(Math.round(value / 10), x(0) - 6, y(value) + 3);
    }
    ctx.textAlign = "center";
    const labels = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"];
    monthOffsets.forEach((day, i) => ctx.fillText(labels[i], x(day), height - 5));
    for (const [index, points] of series.entries()) {
      if (index && frame.fork === null) break;
      const start = index ? frame.fork : 0;
      ctx.strokeStyle = index ? tones.alternate : tones.reference;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x(start), y(points[start]));
      for (let day = start + 1; day < points.length; day++) ctx.lineTo(x(day), y(points[day]));
      ctx.stroke();
    }
    ctx.strokeStyle = "#f3f0df99";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x(frame.day), 10);
    ctx.lineTo(x(frame.day), height - 23);
    ctx.stroke();
    const base = formatter(series[0][frame.day]);
    const alt = formatter(series[1][frame.day]);
    element("chart-values").textContent = frame.fork === null
      ? label + " · Historical " + base
      : label + " · Historical " + base + " · Early rain " + alt;
  }

  function render() {
    const {day, fork} = frame;
    element("day").value = day;
    element("date").textContent = dateFor(day);
    element("day").setAttribute("aria-valuetext", dateFor(day));
    element("day").disabled = false;
    element("play").disabled = false;
    element("back").disabled = day === 0;
    element("forward").disabled = day >= frame.days - 1;
    element("preset").disabled = false;
    element("clear").disabled = fork === null;
    element("fork").disabled = !legalFork(day, Number(element("shift").value));
    element("fork-status").textContent = fork === null
      ? "Choose a date to fork the observed weather."
      : "Forked " + dateFor(fork, formatShort) + " · " + state.shift + "-day shift inside the outlined area";
    updateMap();
    updateInspector();
    drawChart();
  }

  function start() {
    if (worker) {
      updateMap();
      drawChart();
      return;
    }
    try {
      geometry = JSON.parse(document.getElementById("drought-geometry").textContent);
      const monitor = Uint8Array.from(atob(document.getElementById("drought-monitor-data").textContent), char => char.charCodeAt(0));
      const relief = document.getElementById("drought-relief-data").textContent;
      atlas = new window.WingbeatDroughtMap(element("map"), geometry, monitor, relief, selectPosition);
      state = loadSettings();
      const dates = ["Apr 1", "May", "Jun", "Jul", "Aug", "Sep", "Oct 31"];
      for (const label of dates) {
        const tick = document.createElement("span");
        tick.textContent = label;
        element("dates").append(tick);
      }
      const cityOptions = geometry.cities.map((city, index) => ({name: cityLabel(city), index}));
      cityOptions.sort((a, b) => a.name.localeCompare(b.name));
      for (const {name, index} of cityOptions) {
        const option = document.createElement("option");
        option.textContent = name;
        option.value = index;
        element("place").append(option);
      }
      const initialIndex = geometry.cities.findIndex(city => city[0] === "North Platte");
      const index = initialIndex < 0 ? 0 : initialIndex;
      const initial = geometry.cities[index];
      selected = {...atlas.project(initial[1], initial[2]), name: cityLabel(initial)};
      element("place").value = index;
      element("shift").value = state.shift;
      element("mode").value = defaultMode();
      const url = URL.createObjectURL(new Blob([document.getElementById("wingbeat-worker").textContent], {type: "text/javascript"}));
      worker = new Worker(url);
      URL.revokeObjectURL(url);
      worker.onerror = () => setNotice("The browser could not load the historical replay worker.");
      worker.onmessage = ({data}) => {
        if (data.serial !== undefined && data.serial !== requested) return;
        responseInFlight = false;
        if (data.error) { setNotice(data.error); return; }
        frame = readFrame(data.frame);
        state.day = frame.day;
        state.fork = frame.fork;
        render();
        save();
      };
      request("init", {fork: state.fork, shift: state.shift});
    } catch (error) {
      setNotice("The historical replay could not start. " + error.message);
    }
  }

  function setExpanded(next) {
    expanded = next;
    document.body.classList.toggle("drought-full-map", expanded);
    element("map-card").classList.toggle("expanded", expanded);
    element("expand").setAttribute("aria-expanded", String(expanded));
    element("expand").textContent = expanded ? "Exit expanded map" : "Expand map";
    atlas?.draw();
  }

  element("day").addEventListener("input", event => { pause(); goTo(Number(event.target.value)); });
  element("back").addEventListener("click", () => { pause(); goTo(state.day - 7); });
  element("forward").addEventListener("click", () => { pause(); goTo(state.day + 7); });
  element("play").addEventListener("click", () => {
    if (timer !== null) { pause(); return; }
    if (state.day === geometry.days - 1) goTo(0);
    element("play").textContent = "Pause";
    timer = setInterval(() => {
      if (responseInFlight) return;
      if (state.day >= geometry.days - 1) pause();
      else goTo(state.day + 1);
    }, 100);
  });
  element("shift").addEventListener("change", () => { if (frame) render(); });
  element("preset").addEventListener("click", runPreset);
  element("fork").addEventListener("click", () => {
    pause();
    const shift = Number(element("shift").value);
    if (!legalFork(state.day, shift)) return;
    state.shift = shift;
    request("fork", {fork: state.day, shift});
    setNotice("The later rainfall window will play first in the alternate branch.");
  });
  element("clear").addEventListener("click", () => {
    pause();
    request("clear");
    setNotice("Fork removed.");
  });
  element("mode").addEventListener("change", updateMap);
  element("swipe").addEventListener("input", event => { swipe = Number(event.target.value) / 100; updateMap(); });
  element("place").addEventListener("change", event => {
    const city = event.target.value === "" ? null : geometry.cities[Number(event.target.value)];
    if (!city) return;
    const position = atlas.project(city[1], city[2]);
    selectPosition(position, cityLabel(city));
    atlas.focus(position);
  });
  element("zoom-in").addEventListener("click", () => atlas?.zoom(1.3));
  element("zoom-out").addEventListener("click", () => atlas?.zoom(1 / 1.3));
  element("reset-view").addEventListener("click", () => atlas?.reset());
  element("expand").addEventListener("click", () => setExpanded(!expanded));
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && expanded) {
      setExpanded(false);
      element("expand").focus();
    }
  });
  for (const button of document.querySelectorAll("[data-drought-layer]")) {
    button.addEventListener("click", () => setLayer(button.dataset.droughtLayer));
  }
  for (const button of document.querySelectorAll("[data-drought-metric]")) {
    button.addEventListener("click", () => {
      chartMetric = button.dataset.droughtMetric;
      for (const option of document.querySelectorAll("[data-drought-metric]")) {
        option.setAttribute("aria-pressed", String(option === button));
      }
      drawChart();
    });
  }
  new ResizeObserver(drawChart).observe(element("chart"));
  window.addEventListener("wingbeat:view", ({detail}) => {
    if (detail === "drought") start();
    else { pause(); setExpanded(false); }
  });
})();

(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const ui = Object.fromEntries([
    "seed", "seed-form", "time", "play", "step", "tick-label", "tip-label", "fork-marker",
    "cooling", "cooling-out", "fork", "clear-fork", "fork-placeholder", "reference-map",
    "alternate-map", "alternate-state", "reference-population", "reference-tolerance",
    "alternate-population", "alternate-tolerance", "history", "difference", "inspect-hint", "organism-detail", "status",
    "earth-notes", "earth-sources", "earth-cell-detail", "history-title", "cooling-duration", "focus-region", "inspector-title",
  ].map(id => [id, byId(id)]));
  const maxTick = 5000;
  const saveKey = scenario => scenario === "earth" ? "wingbeat-earth-v1" : "wingbeat-experiment-v1";
  const activeScenarioKey = "wingbeat-active-scenario";
  const formatter = new Intl.NumberFormat(undefined);
  const degree = value => (value < 0 ? "−" + Math.abs(value) : "+" + value) + " °C";
  const colors = {reference: "#9de0b6", alternate: "#9abce9"};
  const mapTiles = document.createElement("canvas");
  const tileContext = mapTiles.getContext("2d");
  let worker;
  let busy = false;
  let unavailable = false;
  let timer = null;
  let frame = null;
  let selection = null;
  let cellSelection = null;
  let layer = "ecosystem";
  let metric = "population";
  let seed = 42;
  let scenario = "procedural";
  let earth = null;
  let earthHash = null;
  let focusRegion = false;
  let saveAvailable = true;
  let storageTimer = null;
  const queue = [];

  function loadSave(scenario) {
    const start = scenario === "earth" ? 60 : 240;
    const preset = {action: "restore", scenario, seed: 42, end: start, fork: null, forkEnd: 0, view: start, cooling: -9};
    try {
      const raw = localStorage.getItem(saveKey(scenario));
      if (!raw) return preset;
      const record = JSON.parse(raw);
      const tick = n => Number.isInteger(n) && n >= 0 && n <= maxTick;
      const validFork = record.fork === null || (
        tick(record.fork) && tick(record.forkEnd) && record.fork <= record.forkEnd
        && record.forkEnd <= record.end && record.view <= record.forkEnd
      );
      if (record.schema === 1 && Number.isInteger(record.seed) && record.seed >= 0 && record.seed <= 0xffffffff
          && tick(record.view) && tick(record.end) && record.view <= record.end && validFork
          && Number.isInteger(record.cooling) && record.cooling >= -16 && record.cooling <= -2) {
        return {...record, scenario, action: "restore"};
      }
    } catch {
      // An unreadable record can be replaced with a fresh experiment.
    }
    return preset;
  }

  function save() {
    if (!frame || unavailable || seed !== frame.seed || scenario !== frame.scenario) return;
    try {
      localStorage.setItem(saveKey(scenario), JSON.stringify({
        schema: 1, seed, view: frame.tick, end: frame.end, fork: frame.fork,
        earthHash: scenario === "earth" ? earthHash : undefined,
        cooling: -Number(ui.cooling.value), forkEnd: frame.altHistory?.end ?? 0,
      }));
      localStorage.setItem(activeScenarioKey, scenario);
      saveAvailable = true;
    } catch {
      saveAvailable = false;
      ui.status.textContent = "Local saving is unavailable in this browser.";
    }
  }

  function parseFrame(buffer, seed, scenario) {
    const view = new DataView(buffer);
    let offset = 0;
    const u8 = () => view.getUint8(offset++);
    const i8 = () => view.getInt8(offset++);
    const u16 = () => { const value = view.getUint16(offset, true); offset += 2; return value; };
    const u32 = () => { const value = view.getUint32(offset, true); offset += 4; return value; };
    const width = u16();
    const height = u16();
    const tick = u16();
    const end = u16();
    const start = u16();
    const fork = start === 65535 ? null : start;
    const difference = {population: u16(), tolerance: u16()};
    const coolingTicks = u16();
    const cooling = i8();

    function readWorld() {
      const activeCooling = i8();
      const organismCount = u16();
      const population = u16();
      const toleranceSum = u16();
      const cells = new Uint8Array(buffer, offset, width * height * 4);
      offset += cells.length;
      const organisms = new Map();
      for (let index = 0; index < organismCount; index++) {
        const position = u16();
        const id = u32();
        const parent = u32();
        const tolerance = u8();
        const energy = u8();
        const age = u16();
        organisms.set(id, {id, parent, position, tolerance, energy, age});
      }
      return {activeCooling, cells, organisms, population, mean: population ? toleranceSum / population : null};
    }
    function readHistory() {
      const end = u16();
      const samples = [];
      for (let tick = u16(); tick !== 65535; tick = u16()) {
        const population = u16();
        const total = u16();
        samples.push({tick, population, tolerance: population ? total / population : null});
      }
      return {samples, end};
    }
    const reference = readWorld();
    const alternate = fork === null ? null : readWorld();
    const history = readHistory();
    const altHistory = fork === null ? null : readHistory();
    return {width, height, tick, end, fork, difference, cooling, coolingTicks, reference, alternate, history, altHistory, seed, scenario};
  }

  function send(request) {
    if (unavailable) return;
    if (request.action === "seek" && queue.at(-1)?.action === "seek") {
      queue[queue.length - 1] = request;
    } else {
      queue.push(request);
    }
    pump();
  }

  function pump() {
    if (busy || unavailable || queue.length === 0) return;
    busy = true;
    worker.postMessage(queue.shift());
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    ui.play.textContent = "Play";
  }

  function fail(message) {
    unavailable = true;
    pause();
    for (const element of [ui.play, ui.step, ui.time, ui.fork, ui["clear-fork"]]) element.disabled = true;
    ui.status.textContent = "Simulation could not start. " + message;
  }

  function colorCell(terrain, resource, capacity, temperature) {
    if (!capacity) return [9 + terrain * .078, 27 + terrain * .18, 40 + terrain * .24];
    const richness = resource / capacity;
    if (layer === "temperature") {
      const warmth = Math.max(0, Math.min(1, (temperature + 12) / 43));
      return [30 + warmth * 170, 102 + warmth * 36, 168 - warmth * 120];
    }
    if (layer === "resources") return [19 + richness * 65, 45 + richness * 135, 42 + richness * 61];
    const stone = Math.max(0, (terrain - 155) / 115);
    return [22 + richness * 24 + stone * 97,
      55 + richness * 48 + stone * 38, 52 + richness * 27 + stone * 24];
  }

  function earthCell(index) {
    const start = 8 + index * 21;
    return {
      land: earth.getUint8(start), water: earth.getUint8(start + 1),
      rain: earth.getUint8(start + 2) / 10, people: earth.getUint32(start + 3, true),
      plants: earth.getUint8(start + 19), animals: earth.getUint8(start + 20),
    };
  }

  function earthColor(index, resource, capacity, temperature) {
    const data = earthCell(index);
    if (!data.land && !data.water && !data.people) return [10, 29, 47];
    let intensity;
    let tint;
    switch (layer) {
      case "temperature":
        if (temperature === -128) return [57, 69, 80];
        intensity = Math.max(0, Math.min(1, (temperature + 32) / 67));
        return [34 + intensity * 191, 110 + intensity * 21, 185 - intensity * 137];
      case "people":
        intensity = Math.log10(data.people + 1) / 8;
        tint = [248, 183, 102];
        break;
      case "plants":
        intensity = Math.min(1, data.plants / 3);
        tint = [119, 227, 130];
        break;
      case "animals":
        intensity = Math.min(1, data.animals / 3);
        tint = [245, 175, 112];
        break;
      case "rain":
        intensity = Math.min(1, data.rain / 12);
        tint = [77, 209, 235];
        break;
      case "water":
        intensity = Math.min(1, Math.sqrt(data.water / 26));
        tint = [86, 185, 242];
        break;
      default:
        intensity = capacity ? resource / capacity : .18;
        tint = [80, 156, 113];
    }
    const coast = data.land / 100;
    const base = [18 + coast * 22, 39 + coast * 16, 52 + coast * 8];
    return base.map((value, channel) => value + Math.min(1, intensity) * (tint[channel] - value));
  }

  function drawMap(canvas, world, branch) {
    const {width, height} = frame;
    if (mapTiles.width !== width || mapTiles.height !== height) {
      mapTiles.width = width;
      mapTiles.height = height;
    }
    const thumbnail = tileContext.createImageData(width, height);
    for (let index = 0; index < world.cells.length; index += 4) {
      const terrain = world.cells[index];
      const resource = world.cells[index + 1];
      const capacity = world.cells[index + 2];
      const rawTemperature = world.cells[index + 3];
      const temperature = (rawTemperature << 24) >> 24;
      const [red, green, blue] = frame.scenario === "earth" && earth
        ? earthColor(index / 4, resource, capacity, temperature)
        : colorCell(terrain, resource, capacity, temperature);
      thumbnail.data[index] = red;
      thumbnail.data[index + 1] = green;
      thumbnail.data[index + 2] = blue;
      thumbnail.data[index + 3] = 255;
    }
    tileContext.putImageData(thumbnail, 0, 0);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    const view = mapBounds();
    ctx.drawImage(mapTiles, view.x, view.y, view.width, view.height, 0, 0, canvas.width, canvas.height);
    if (!branch) return;
    const scaleX = canvas.width / view.width;
    const scaleY = canvas.height / view.height;
    if (frame.scenario === "procedural" || layer === "ecosystem" || layer === "resources") {
      ctx.fillStyle = branch === "reference" ? "#f6d28d" : "#d9eeff";
      for (const organism of world.organisms.values()) {
        const x = (organism.position % width - view.x) * scaleX;
        const y = (Math.floor(organism.position / width) - view.y) * scaleY;
        ctx.globalAlpha = .59 + organism.tolerance * .02;
        ctx.fillRect(x + 1, y + 1, scaleX - 1, scaleY - 1);
      }
    }
    ctx.globalAlpha = 1;
    if (frame.scenario === "earth") {
      ctx.strokeStyle = "#fbf295";
      ctx.lineWidth = 1.35;
      ctx.strokeRect((20 - view.x) * scaleX, (15 - view.y) * scaleY, 3 * scaleX, 6 * scaleY);
    }
    const highlighted = selection?.branch === branch && world.organisms.get(selection.id);
    if (highlighted) {
      ctx.strokeStyle = "white";
      ctx.lineWidth = 2;
      ctx.strokeRect((highlighted.position % width - view.x) * scaleX - 4,
        (Math.floor(highlighted.position / width) - view.y) * scaleY - 4, scaleX + 8, scaleY + 8);
    }
  }

  function mapBounds() {
    if (frame.scenario === "earth" && focusRegion) return {x: 15, y: 12, width: 13, height: 12};
    return {x: 0, y: 0, width: frame.width, height: frame.height};
  }

  function drawChart() {
    if (!frame) return;
    ui.difference.hidden = frame.fork === null;
    if (frame.fork !== null) {
      const label = metric === "population" ? "Population" : "Mean cold tolerance";
      const at = frame.difference[metric];
      ui.difference.textContent = at === 65535 ? label + " matches so far."
        : label + " first differs at tick " + formatter.format(at) + ".";
    }
    const canvas = ui.history;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    const bounds = {left: 42, top: 12, right: width - 10, bottom: height - 24};
    const records = [frame.history.samples, frame.altHistory?.samples ?? []];
    const observed = records.flatMap(samples => samples.map(sample => sample[metric] ?? 0));
    const maximum = Math.max(...observed);
    const unit = maximum >= 300 ? 100 : maximum >= 60 ? 20 : 5;
    const step = metric === "population" ? Math.max(unit, Math.ceil(maximum / (unit * 3)) * unit)
      : Math.max(2, Math.ceil(maximum / 3));
    const limit = step * 3;
    const x = tick => bounds.left + (tick / Math.max(1, frame.end)) * (bounds.right - bounds.left);
    const y = value => bounds.bottom - value / limit * (bounds.bottom - bounds.top);
    if (frame.fork !== null) {
      const start = x(frame.fork);
      const stop = x(Math.min(frame.end, frame.fork + frame.coolingTicks));
      ctx.fillStyle = "#9abce919";
      ctx.fillRect(start, bounds.top, stop - start, bounds.bottom - bounds.top);
    }
    ctx.font = "12px ui-monospace, monospace";
    ctx.fillStyle = "#a7b7b6";
    for (let line = 0; line <= 3; line++) {
      ctx.strokeStyle = "#27383f";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bounds.left, y(line * step));
      ctx.lineTo(bounds.right, y(line * step));
      ctx.stroke();
      ctx.textAlign = "right";
      ctx.fillText(formatter.format(line * step), bounds.left - 6, y(line * step) + 4);
    }
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = "#a7b7b6";
    ctx.beginPath();
    ctx.moveTo(x(frame.tick), bounds.top);
    ctx.lineTo(x(frame.tick), bounds.bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    records.forEach((samples, index) => {
      ctx.strokeStyle = index === 0 ? colors.reference : colors.alternate;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let connected = false;
      for (const sample of samples) {
        const value = sample[metric];
        if (value === null) { connected = false; continue; }
        if (connected) ctx.lineTo(x(sample.tick), y(value));
        else ctx.moveTo(x(sample.tick), y(value));
        connected = true;
      }
      ctx.stroke();
    });
    ctx.textAlign = "left";
    ctx.fillText("0", bounds.left, height - 6);
    ctx.textAlign = "right";
    ctx.fillText(formatter.format(frame.end) + " ticks", bounds.right, height - 6);
  }

  function drawInspector() {
    drawCellInspector();
    const organism = selection && frame[selection.branch]?.organisms.get(selection.id);
    ui["organism-detail"].hidden = !organism;
    ui["inspect-hint"].hidden = Boolean(organism);
    if (!organism) {
      ui["inspect-hint"].textContent = selection
        ? "This organism isn’t present at the selected tick."
        : "Select a point on a world map to inspect a nearby organism.";
      return;
    }
    const rows = [
      ["World", selection.branch === "reference" ? "Baseline" : "Alternate"],
      ["Organism", "#" + organism.id],
      ["Parent", organism.parent ? "#" + organism.parent : "Founder"],
      ["Cold tolerance", organism.tolerance],
      ["Energy", organism.energy],
      ["Age", organism.age + " ticks"],
    ];
    writeDetails(ui["organism-detail"], rows);
  }

  function writeDetails(element, rows) {
    element.replaceChildren(...rows.flatMap(([label, value]) => {
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      return [dt, dd];
    }));
  }

  function drawCellInspector() {
    const detail = ui["earth-cell-detail"];
    const selected = cellSelection && frame[cellSelection.branch];
    detail.hidden = !selected || frame.scenario !== "earth" || !earth;
    if (detail.hidden) return;
    const position = cellSelection.index;
    const data = earthCell(position);
    const raw = selected.cells[position * 4 + 3];
    const temperature = (raw << 24) >> 24;
    const latitude = 90 - (Math.floor(position / frame.width) + .5) * 180 / frame.height;
    const longitude = -180 + (position % frame.width + .5) * 360 / frame.width;
    const coordinate = (n, suffix) => Math.abs(n).toFixed(1) + "°" + suffix;
    writeDetails(detail, [
      ["Earth cell", coordinate(latitude, latitude < 0 ? "S" : "N") + " " + coordinate(longitude, longitude < 0 ? "W" : "E")],
      ["Temperature", temperature === -128 ? "No data" : temperature + " °C"],
      ["Mean rainfall", data.rain.toFixed(1) + " mm/day"],
      ["Inland water", data.water + "% of cell"],
      ["Estimated residents", formatter.format(data.people)],
      ["Sampled plant taxa", formatter.format(data.plants)],
      ["Sampled animal taxa", formatter.format(data.animals)],
    ]);
  }

  function draw() {
    if (frame?.scenario !== scenario) return;
    drawMap(ui["reference-map"], frame.reference, "reference");
    drawMap(ui["alternate-map"], frame.alternate ?? frame.reference, frame.alternate ? "alternate" : null);
    drawChart();
    drawInspector();
  }

  function render() {
    const {tick, end, fork, reference, alternate, cooling} = frame;
    ui["cooling-duration"].textContent = frame.coolingTicks + " ticks";
    ui.time.max = end;
    if (!ui.time.matches(":active")) ui.time.value = tick;
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    ui["tick-label"].textContent = "Tick " + formatter.format(tick)
      + (frame.scenario === "earth" ? " · " + months[(2 + Math.floor(tick / 30)) % 12] : "");
    ui["tip-label"].textContent = formatter.format(end);
    ui["fork-marker"].hidden = fork === null;
    if (fork !== null) {
      const position = Math.min(92, Math.max(8, fork / Math.max(1, end) * 100));
      ui["fork-marker"].style.setProperty("--fork-pos", position + "%");
      ui["fork-marker"].textContent = "Fork · " + formatter.format(fork);
    }
    ui["fork-placeholder"].hidden = fork !== null;
    ui["alternate-map"].tabIndex = fork === null ? -1 : 0;
    ui["alternate-map"].setAttribute("aria-hidden", String(fork === null));
    ui["alternate-state"].textContent = fork === null ? "Awaiting fork"
      : tick <= fork ? "Shared history"
      : alternate.activeCooling ? degree(cooling) + " cold snap" : "Climate recovered";
    ui["reference-population"].textContent = formatter.format(reference.population);
    ui["reference-tolerance"].textContent = reference.mean?.toFixed(1) ?? "—";
    ui["alternate-population"].textContent = alternate ? formatter.format(alternate.population) : "—";
    ui["alternate-tolerance"].textContent = alternate?.mean?.toFixed(1) ?? "—";
    ui.fork.hidden = fork !== null;
    ui.fork.disabled = tick >= maxTick;
    ui.fork.textContent = "Fork at tick " + formatter.format(tick);
    ui["clear-fork"].hidden = fork === null;
    ui.cooling.disabled = fork !== null;
    ui.time.disabled = false;
    ui.play.disabled = tick === maxTick;
    ui.step.disabled = tick === maxTick;
    if (tick === maxTick) pause();
    draw();
  }

  function selectOrganism(branch, canvas, event) {
    const world = frame?.[branch];
    if (!world) return;
    const rect = canvas.getBoundingClientRect();
    const view = mapBounds();
    const x = event ? view.x + (event.clientX - rect.left) / rect.width * view.width
      : frame.scenario === "earth" ? 21.5 : frame.width / 2;
    const y = event ? view.y + (event.clientY - rect.top) / rect.height * view.height
      : frame.scenario === "earth" ? 17.5 : frame.height / 2;
    if (frame.scenario === "earth") {
      const cellX = Math.max(0, Math.min(frame.width - 1, Math.floor(x)));
      const cellY = Math.max(0, Math.min(frame.height - 1, Math.floor(y)));
      cellSelection = {branch, index: cellY * frame.width + cellX};
    }
    let best = null;
    let closest = frame.scenario === "earth" ? .71 ** 2 : event ? 5.5 ** 2 : Infinity;
    for (const organism of world.organisms.values()) {
      const distance = (x - organism.position % frame.width - .5) ** 2
        + (y - Math.floor(organism.position / frame.width) - .5) ** 2;
      if (distance < closest) { best = organism; closest = distance; }
    }
    selection = best ? {branch, id: best.id} : null;
    draw();
    if (!best) ui["inspect-hint"].textContent = "No organism is close to that point.";
  }

  function prepareScenario(preset) {
    scenario = preset.scenario;
    seed = preset.seed;
    ui.seed.value = seed;
    ui.cooling.value = Math.abs(preset.cooling);
    ui["cooling-out"].textContent = degree(preset.cooling);
    for (const control of [ui.time, ui.play, ui.step, ui.fork, ui["clear-fork"]]) control.disabled = true;
    const isEarth = scenario === "earth";
    document.body.classList.toggle("earth-active", isEarth);
    for (const button of document.querySelectorAll("[data-scenario]")) {
      button.setAttribute("aria-pressed", String(button.dataset.scenario === scenario));
    }
    for (const button of document.querySelectorAll("[data-earth]")) button.hidden = !isEarth;
    ui["earth-notes"].hidden = !isEarth;
    ui["earth-sources"].hidden = !isEarth;
    ui["focus-region"].hidden = !isEarth;
    ui["inspector-title"].textContent = isEarth ? "Earth cell and organisms" : "Organism inspector";
    ui["history-title"].textContent = isEarth ? "Great Plains history" : "History";
    for (const label of document.querySelectorAll("[data-pop-caption]")) {
      label.textContent = isEarth ? "Great Plains organisms" : "Population";
    }
    for (const canvas of [ui["reference-map"], ui["alternate-map"]]) canvas.height = isEarth ? 240 : 320;
  }

  let initialScenario = "procedural";
  try {
    if (localStorage.getItem(activeScenarioKey) === "earth") initialScenario = "earth";
  } catch {
    // Start from the procedural world when browser storage is unavailable.
  }
  const preset = loadSave(initialScenario);
  prepareScenario(preset);
  function startSandbox() {
    if (worker || unavailable) return;
    try {
      const source = byId("wingbeat-worker").textContent;
      const url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
      worker = new Worker(url);
      URL.revokeObjectURL(url);
      worker.onerror = error => fail(error.message || "The browser blocked the simulation worker.");
      worker.onmessage = ({data}) => {
        if (data.error) { fail(data.error); return; }
        busy = false;
        if (data.seed !== seed || data.scenario !== scenario) { pump(); return; }
        if (data.earth) {
          earth = new DataView(data.earth);
          earthHash = data.earthHash;
        }
        frame = parseFrame(data.frame, data.seed, data.scenario);
        ui["clear-fork"].disabled = false;
        render();
        if (saveAvailable && data.action === "restore") ui.status.textContent = "Progress is saved in this browser.";
        if (data.datasetChanged) ui.status.textContent = "A new Earth dataset is loaded. This experiment starts from its current baseline.";
        if (saveAvailable && data.action === "fork") ui.status.textContent = "Fork created. Play or advance to compare what happens next.";
        if (saveAvailable && data.action === "clear") ui.status.textContent = "Fork removed. You can run a new experiment.";
        if (data.action === "fork") ui.step.focus({preventScroll: true});
        if (data.action === "clear") ui.fork.focus({preventScroll: true});
        clearTimeout(storageTimer);
        storageTimer = setTimeout(save, data.action === "seek" ? 150 : 0);
        pump();
      };
      send(preset);
    } catch (error) {
      fail(error.message);
    }
  }
  window.addEventListener("wingbeat:view", ({detail}) => detail === "sandbox" ? startSandbox() : pause());

  ui.time.addEventListener("input", () => {
    pause();
    const tick = Number(ui.time.value);
    ui["tick-label"].textContent = "Tick " + formatter.format(tick);
    ui.fork.textContent = "Fork at tick " + formatter.format(tick);
    send({action: "seek", tick});
  });
  ui.play.addEventListener("click", () => {
    if (timer !== null) { pause(); return; }
    ui.play.textContent = "Pause";
    timer = setInterval(() => {
      if (!busy && frame && frame.tick < maxTick) send({action: "seek", tick: frame.tick + 2});
    }, 65);
  });
  ui.step.addEventListener("click", () => {
    pause();
    if (frame) send({action: "seek", tick: Math.min(maxTick, Number(ui.time.value) + 20)});
  });
  ui.cooling.addEventListener("input", () => {
    ui["cooling-out"].textContent = degree(-Number(ui.cooling.value));
    save();
  });
  ui.fork.addEventListener("click", () => {
    pause();
    if (!frame || frame.fork !== null) return;
    ui.fork.disabled = true;
    send({action: "fork", tick: Number(ui.time.value), cooling: -Number(ui.cooling.value)});
  });
  ui["clear-fork"].addEventListener("click", () => {
    pause();
    if (selection?.branch === "alternate") selection = null;
    if (cellSelection?.branch === "alternate") cellSelection = null;
    send({action: "clear"});
  });
  ui["seed-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (unavailable) return;
    pause();
    selection = null;
    cellSelection = null;
    seed = Number(ui.seed.value);
    queue.length = 0;
    const start = scenario === "earth" ? 60 : 240;
    send({action: "restore", scenario, seed, end: start, view: start, fork: null, forkEnd: 0, cooling: -Number(ui.cooling.value)});
  });
  for (const button of document.querySelectorAll("[data-scenario]")) {
    button.addEventListener("click", () => {
      const next = button.dataset.scenario;
      if (next === scenario || unavailable) return;
      pause();
      save();
      queue.length = 0;
      selection = null;
      cellSelection = null;
      ui["earth-cell-detail"].hidden = true;
      const settings = loadSave(next);
      prepareScenario(settings);
      layer = next === "earth" ? "temperature" : "ecosystem";
      for (const option of document.querySelectorAll("[data-layer]")) {
        option.setAttribute("aria-pressed", String(option.dataset.layer === layer));
      }
      send(settings);
    });
  }
  ui["focus-region"].addEventListener("click", () => {
    focusRegion = !focusRegion;
    ui["focus-region"].setAttribute("aria-pressed", String(focusRegion));
    ui["focus-region"].textContent = focusRegion ? "Show whole Earth" : "Focus Great Plains";
    draw();
  });
  for (const button of document.querySelectorAll("[data-layer]")) {
    button.addEventListener("click", () => {
      layer = button.dataset.layer;
      for (const option of document.querySelectorAll("[data-layer]")) option.setAttribute("aria-pressed", String(option === button));
      draw();
    });
  }
  for (const button of document.querySelectorAll("[data-metric]")) {
    button.addEventListener("click", () => {
      metric = button.dataset.metric;
      for (const option of document.querySelectorAll("[data-metric]")) option.setAttribute("aria-pressed", String(option === button));
      drawChart();
    });
  }
  for (const branch of ["reference", "alternate"]) {
    const canvas = ui[branch + "-map"];
    canvas.addEventListener("click", event => selectOrganism(branch, canvas, event));
    canvas.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectOrganism(branch, canvas);
      }
    });
  }
  new ResizeObserver(drawChart).observe(ui.history);
  window.addEventListener("pagehide", save);
})();

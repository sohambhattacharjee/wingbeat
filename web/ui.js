(() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const ui = Object.fromEntries([
    "seed", "seed-form", "time", "play", "step", "tick-label", "tip-label", "fork-marker",
    "cooling", "cooling-out", "fork", "clear-fork", "fork-placeholder", "reference-map",
    "alternate-map", "alternate-state", "reference-population", "reference-tolerance",
    "alternate-population", "alternate-tolerance", "history", "difference", "inspect-hint", "organism-detail", "status",
  ].map(id => [id, byId(id)]));
  const maxTick = 5000;
  const coolingTicks = 160;
  const saveKey = "wingbeat-experiment-v1";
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
  let layer = "ecosystem";
  let metric = "population";
  let seed = 42;
  let saveAvailable = true;
  let storageTimer = null;
  const queue = [];

  function loadSave() {
    const preset = {action: "restore", seed: 42, end: 240, fork: null, forkEnd: 0, view: 240, cooling: -9};
    try {
      const raw = localStorage.getItem(saveKey);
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
        return {...record, action: "restore"};
      }
    } catch {
      // An unreadable record can be replaced with a fresh experiment.
    }
    return preset;
  }

  function save() {
    if (!frame || unavailable || seed !== frame.seed) return;
    try {
      localStorage.setItem(saveKey, JSON.stringify({
        schema: 1, seed, view: frame.tick, end: frame.end, fork: frame.fork,
        cooling: -Number(ui.cooling.value), forkEnd: frame.altHistory?.end ?? 0,
      }));
      saveAvailable = true;
    } catch {
      saveAvailable = false;
      ui.status.textContent = "Local saving is unavailable in this browser.";
    }
  }

  function parseFrame(buffer, seed) {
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
    const cooling = i8();

    function readWorld() {
      const activeCooling = i8();
      const population = u16();
      const cells = new Uint8Array(buffer, offset, width * height * 4);
      offset += cells.length;
      let sum = 0;
      const organisms = new Map();
      for (let index = 0; index < population; index++) {
        const position = u16();
        const id = u32();
        const parent = u32();
        const tolerance = u8();
        const energy = u8();
        const age = u16();
        organisms.set(id, {id, parent, position, tolerance, energy, age});
        sum += tolerance;
      }
      return {activeCooling, cells, organisms, population, mean: population ? sum / population : null};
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
    return {width, height, tick, end, fork, difference, cooling, reference, alternate, history, altHistory, seed};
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

  function drawMap(canvas, world, branch) {
    const {width, height} = frame;
    if (mapTiles.width !== width || mapTiles.height !== height) {
      mapTiles.width = width;
      mapTiles.height = height;
    }
    const thumbnail = tileContext.createImageData(width, height);
    for (let index = 0; index < world.cells.length; index += 4) {
      const [red, green, blue] = colorCell(world.cells[index], world.cells[index + 1],
        world.cells[index + 2], (world.cells[index + 3] << 24) >> 24);
      thumbnail.data[index] = red;
      thumbnail.data[index + 1] = green;
      thumbnail.data[index + 2] = blue;
      thumbnail.data[index + 3] = 255;
    }
    tileContext.putImageData(thumbnail, 0, 0);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mapTiles, 0, 0, canvas.width, canvas.height);
    if (!branch) return;
    const size = canvas.width / width;
    for (const organism of world.organisms.values()) {
      const x = (organism.position % width) * size;
      const y = Math.floor(organism.position / width) * size;
      ctx.fillStyle = branch === "reference" ? "#f6d28d" : "#d9eeff";
      ctx.globalAlpha = .59 + organism.tolerance * .02;
      ctx.fillRect(x + 1, y + 1, size - 1, size - 1);
    }
    ctx.globalAlpha = 1;
    const highlighted = selection?.branch === branch && world.organisms.get(selection.id);
    if (highlighted) {
      ctx.strokeStyle = "white";
      ctx.lineWidth = 2;
      ctx.strokeRect((highlighted.position % width) * size - 4,
        Math.floor(highlighted.position / width) * size - 4, size + 8, size + 8);
    }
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
    const step = metric === "population" ? Math.max(100, Math.ceil(Math.max(...observed) / 300) * 100)
      : Math.max(2, Math.ceil(Math.max(...observed) / 3));
    const limit = step * 3;
    const x = tick => bounds.left + (tick / Math.max(1, frame.end)) * (bounds.right - bounds.left);
    const y = value => bounds.bottom - value / limit * (bounds.bottom - bounds.top);
    if (frame.fork !== null) {
      const start = x(frame.fork);
      const stop = x(Math.min(frame.end, frame.fork + coolingTicks));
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
    ui["organism-detail"].replaceChildren(...rows.flatMap(([label, value]) => {
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      return [dt, dd];
    }));
  }

  function draw() {
    if (!frame) return;
    drawMap(ui["reference-map"], frame.reference, "reference");
    drawMap(ui["alternate-map"], frame.alternate ?? frame.reference, frame.alternate ? "alternate" : null);
    drawChart();
    drawInspector();
  }

  function render() {
    const {tick, end, fork, reference, alternate, cooling} = frame;
    ui.time.max = end;
    if (!ui.time.matches(":active")) ui.time.value = tick;
    ui["tick-label"].textContent = "Tick " + formatter.format(tick);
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
    const x = event ? (event.clientX - rect.left) / rect.width * frame.width : frame.width / 2;
    const y = event ? (event.clientY - rect.top) / rect.height * frame.height : frame.height / 2;
    let best = null;
    let closest = event ? 5.5 ** 2 : Infinity;
    for (const organism of world.organisms.values()) {
      const distance = (x - organism.position % frame.width - .5) ** 2
        + (y - Math.floor(organism.position / frame.width) - .5) ** 2;
      if (distance < closest) { best = organism; closest = distance; }
    }
    selection = best ? {branch, id: best.id} : null;
    draw();
    if (!best) ui["inspect-hint"].textContent = "No organism is close to that point.";
  }

  const preset = loadSave();
  seed = preset.seed;
  ui.seed.value = seed;
  ui.cooling.value = Math.abs(preset.cooling);
  ui["cooling-out"].textContent = degree(preset.cooling);
  ui.play.disabled = true;
  ui.step.disabled = true;
  try {
    const source = byId("wingbeat-worker").textContent;
    const url = URL.createObjectURL(new Blob([source], {type: "text/javascript"}));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onerror = error => fail(error.message || "The browser blocked the simulation worker.");
    worker.onmessage = ({data}) => {
      if (data.error) { fail(data.error); return; }
      busy = false;
      if (data.seed !== seed) { pump(); return; }
      frame = parseFrame(data.frame, data.seed);
      render();
      if (saveAvailable && data.action === "restore") ui.status.textContent = "Progress is saved in this browser.";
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
    send({action: "clear"});
  });
  ui["seed-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (unavailable) return;
    pause();
    selection = null;
    seed = Number(ui.seed.value);
    queue.length = 0;
    send({action: "restore", seed, end: 240, view: 240, fork: null, forkEnd: 0, cooling: -Number(ui.cooling.value)});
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

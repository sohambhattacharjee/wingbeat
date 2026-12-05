(() => {
  "use strict";

  const palettes = {
    soil: ["#8b4425", "#b68049", "#e1c380", "#66b9b1", "#245d74"],
    vegetation: ["#79513c", "#ac834a", "#cfc17d", "#78ad77", "#24634e"],
    rain: ["#39393a", "#3d7784", "#60bec0", "#b4ebdf"],
    difference: ["#b76843", "#363d3c", "#9ee0d1"],
    monitor: ["#36484a", "#f3da94", "#eaba6a", "#e58e51", "#c45649", "#782f41"],
  };
  const colors = Object.fromEntries(Object.entries(palettes).map(([key, values]) => [
    key, values.map(value => [1, 3, 5].map(offset => parseInt(value.slice(offset, offset + 2), 16))),
  ]));
  const indexes = {soil: 0, vegetation: 2, rain: 4};
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  function ramp(key, ratio) {
    const stops = colors[key];
    const position = clamp(ratio, 0, 1) * (stops.length - 1);
    const base = Math.min(Math.floor(position), stops.length - 2);
    const alpha = position - base;
    const first = stops[base];
    const last = stops[base + 1];
    return first.map((value, channel) => value + (last[channel] - value) * alpha);
  }

  class DroughtMap {
    constructor(canvas, geometry, monitorGrids, reliefSource, selectionChanged) {
      this.canvas = canvas;
      this.context = canvas.getContext("2d");
      this.geometry = geometry;
      this.monitorGrids = monitorGrids;
      this.selectionChanged = selectionChanged;
      this.relief = new Image();
      this.relief.onload = () => this.draw();
      this.relief.src = "data:image/png;base64," + reliefSource;
      this.camera = {x: .5, y: .5, zoom: 1};
      this.tiles = [document.createElement("canvas"), document.createElement("canvas")];
      for (const tile of this.tiles) {
        tile.width = geometry.width;
        tile.height = geometry.height;
      }
      this.options = null;
      this.drag = null;
      this.requested = false;
      this.observe = new ResizeObserver(() => this.draw());
      this.observe.observe(canvas);
      this.installControls();
    }

    display(options) {
      this.options = options;
      this.prepareTiles();
      this.draw();
    }

    project(lon, lat) {
      const [west, south, east, north] = this.geometry.bounds;
      return {x: (lon - west) / (east - west), y: (north - lat) / (north - south)};
    }

    unproject(x, y) {
      const [west, south, east, north] = this.geometry.bounds;
      return {lon: west + x * (east - west), lat: north - y * (north - south)};
    }

    pane(index) {
      const {clientWidth: width, clientHeight: height} = this.canvas;
      const split = this.options.mode === "side";
      return {x: split ? width / 2 * index : 0, width: split ? width / 2 : width, height};
    }

    mapRect(pane) {
      const [west, south, east, north] = this.geometry.bounds;
      const midpoint = (north + south) / 2 * Math.PI / 180;
      const aspect = (east - west) * Math.cos(midpoint) / (north - south);
      const height = Math.max(1, Math.min(pane.height - 22, (pane.width - 20) / aspect)) * this.camera.zoom;
      const width = height * aspect;
      return {
        x: pane.x + pane.width / 2 - this.camera.x * width,
        y: pane.height / 2 - this.camera.y * height,
        width, height,
      };
    }

    paneFor(x) {
      return this.pane(this.options.mode === "side" && x >= this.canvas.clientWidth / 2 ? 1 : 0);
    }

    renderTile(index) {
      const {frame, layer, mode, monitorIndex} = this.options;
      const {width, height} = this.geometry;
      const tile = this.tiles[index];
      const context = tile.getContext("2d");
      const image = context.createImageData(width, height);
      for (let cell = 0; cell < width * height; cell++) {
        let color;
        if (layer === "monitor") {
          const severity = this.monitorGrids[monitorIndex * width * height + cell];
          color = monitorIndex < 0 || !frame.hasWeather(cell) ? [26, 37, 39] : colors.monitor[severity];
        } else if (!frame.hasWeather(cell)) {
          color = [23, 34, 39];
        } else {
          const offset = indexes[layer];
          const reference = frame.cellValue(cell, offset);
          const alternate = frame.cellValue(cell, offset + 1);
          if (mode === "difference") {
            const limit = layer === "rain" ? 220 : 300;
            color = ramp("difference", .5 + (alternate - reference) / (2 * limit));
          } else {
            const value = index === 0 ? reference : alternate;
            const ratio = layer === "rain" ? Math.sqrt(value / 420) : value / 1000;
            color = ramp(layer, ratio);
          }
        }
        const start = cell * 4;
        image.data[start] = color[0];
        image.data[start + 1] = color[1];
        image.data[start + 2] = color[2];
        image.data[start + 3] = 255;
      }
      context.putImageData(image, 0, 0);
    }

    prepareTiles() {
      this.renderTile(0);
      if (this.options.mode === "side" || this.options.mode === "swipe") this.renderTile(1);
    }

    draw() {
      if (this.requested || !this.options) return;
      this.requested = true;
      requestAnimationFrame(() => {
        this.requested = false;
        this.paint();
      });
    }

    paint() {
      const {clientWidth: width, clientHeight: height} = this.canvas;
      if (!width || !height) return;
      const pixelRatio = Math.min(2, window.devicePixelRatio || 1);
      if (this.canvas.width !== Math.round(width * pixelRatio)
          || this.canvas.height !== Math.round(height * pixelRatio)) {
        this.canvas.width = Math.round(width * pixelRatio);
        this.canvas.height = Math.round(height * pixelRatio);
      }
      const ctx = this.context;
      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      ctx.fillStyle = "#10191d";
      ctx.fillRect(0, 0, width, height);
      if (this.options.mode === "side") {
        this.paintPane(0, 0, width / 2);
        this.paintPane(1, width / 2, width / 2);
        ctx.fillStyle = "#dce0ca80";
        ctx.fillRect(width / 2, 0, 1, height);
      } else if (this.options.mode === "swipe") {
        const divider = width * this.options.swipe;
        this.paintPane(0, 0, divider);
        this.paintPane(1, divider, width - divider);
      } else {
        this.paintPane(0, 0, width);
      }
      const mapWidth = this.mapRect(this.pane(0)).width;
      const [west, south, east, north] = this.geometry.bounds;
      const pixelsPerKm = mapWidth / ((east - west) * 111.2 * Math.cos((south + north) / 2 * Math.PI / 180));
      const length = [1000, 500, 200, 100, 50, 20, 10, 5].find(km => km * pixelsPerKm <= 115) ?? 5;
      this.options.scale.textContent = length + " km";
      this.options.scale.style.setProperty("--scale-width", length * pixelsPerKm + "px");
    }

    paintPane(index, clipStart, clipWidth) {
      const ctx = this.context;
      const pane = this.pane(index);
      const map = this.mapRect(pane);
      ctx.save();
      ctx.beginPath();
      ctx.rect(clipStart, 0, clipWidth, pane.height);
      ctx.clip();

      ctx.imageSmoothingEnabled = this.options.layer !== "monitor" && this.camera.zoom < 2.4;
      ctx.imageSmoothingQuality = "low";
      ctx.drawImage(this.tiles[index], map.x, map.y, map.width, map.height);
      if (this.relief.complete && this.relief.naturalWidth > 0) {
        ctx.globalCompositeOperation = "multiply";
        ctx.globalAlpha = this.options.layer === "monitor" ? .19 : .36;
        ctx.drawImage(this.relief, map.x, map.y, map.width, map.height);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.strokeStyle = "#b9c7ba58";
      ctx.lineWidth = 1;
      ctx.strokeRect(map.x, map.y, map.width, map.height);
      this.drawGraticule(map);
      this.drawPaths(this.geometry.states, map, "#1a2429ad", 1.05);
      this.drawPaths(this.geometry.rivers, map, "#8dd5e28f", .8);
      this.drawTreatment(map);
      this.drawCities(map, pane);
      this.drawPin(map);
      ctx.restore();
    }

    areaPoint(domain, map) {
      return {x: map.x + domain.x * map.width, y: map.y + domain.y * map.height};
    }

    drawGraticule(map) {
      const ctx = this.context;
      const [west, south, east, north] = this.geometry.bounds;
      ctx.beginPath();
      for (let lon = Math.ceil(west / 4) * 4; lon < east; lon += 4) {
        const point = this.areaPoint(this.project(lon, north), map);
        ctx.moveTo(point.x, map.y);
        ctx.lineTo(point.x, map.y + map.height);
      }
      for (let lat = Math.ceil(south / 4) * 4; lat < north; lat += 4) {
        const point = this.areaPoint(this.project(west, lat), map);
        ctx.moveTo(map.x, point.y);
        ctx.lineTo(map.x + map.width, point.y);
      }
      ctx.strokeStyle = "#e4ece21e";
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    drawPaths(lines, map, color, weight) {
      const ctx = this.context;
      ctx.save();
      ctx.beginPath();
      ctx.rect(map.x, map.y, map.width, map.height);
      ctx.clip();
      ctx.beginPath();
      for (const line of lines) {
        for (const [index, [lon, lat]] of line.entries()) {
          const point = this.areaPoint(this.project(lon, lat), map);
          if (index === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        }
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = weight;
      ctx.stroke();
      ctx.restore();
    }

    drawTreatment(map) {
      const ctx = this.context;
      const [west, south, east, north] = this.geometry.treatment;
      const corner = this.areaPoint(this.project(west, north), map);
      const other = this.areaPoint(this.project(east, south), map);
      ctx.strokeStyle = "#f9e7a5d9";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(corner.x, corner.y, other.x - corner.x, other.y - corner.y);
      ctx.setLineDash([]);
    }

    drawCities(map, pane) {
      const ctx = this.context;
      const previous = [];
      const font = this.camera.zoom >= 1.6 ? 13 : 12;
      ctx.font = "600 " + font + "px system-ui";
      ctx.textBaseline = "middle";
      for (const [name, lon, lat, population] of this.geometry.cities) {
        if (this.camera.zoom < 1.7 && population < 110_000 && name !== "North Platte") continue;
        const point = this.areaPoint(this.project(lon, lat), map);
        if (point.x < pane.x + 7 || point.x > pane.x + pane.width - 42 || point.y < 7 || point.y > pane.height - 7) continue;
        const labelWidth = ctx.measureText(name).width + 9;
        if (previous.some(({x, y, width}) => Math.abs(point.y - y) < 15
            && point.x <= x + width && x <= point.x + labelWidth)) continue;
        previous.push({x: point.x, y: point.y, width: labelWidth});
        ctx.fillStyle = "#f3eee0";
        ctx.beginPath();
        ctx.arc(point.x, point.y, 2.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#131a1be8";
        ctx.lineWidth = 3.25;
        ctx.strokeText(name, point.x + 5, point.y);
        ctx.fillText(name, point.x + 5, point.y);
      }
    }

    drawPin(map) {
      if (!this.options.selected) return;
      const ctx = this.context;
      const point = this.areaPoint(this.options.selected, map);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 7, 0, Math.PI * 2);
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = "#0e1a1a";
      ctx.stroke();
      ctx.lineWidth = 2.1;
      ctx.strokeStyle = "#fff3c5";
      ctx.stroke();
    }

    limitCamera(pane = this.pane(0)) {
      const map = this.mapRect(pane);
      for (const [axis, dimension] of [["x", "width"], ["y", "height"]]) {
        const half = Math.min(.5, pane[dimension] / (2 * map[dimension]));
        this.camera[axis] = clamp(this.camera[axis], half, 1 - half);
      }
    }

    zoom(multiplier, point = null) {
      if (!this.options) return;
      const pane = point ? this.paneFor(point.x) : this.pane(0);
      const before = point && this.mapRect(pane);
      this.camera.zoom = clamp(this.camera.zoom * multiplier, 1, 7);
      if (point) {
        const after = this.mapRect(pane);
        this.camera.x += (point.x - before.x) / before.width - (point.x - after.x) / after.width;
        this.camera.y += (point.y - before.y) / before.height - (point.y - after.y) / after.height;
      }
      this.limitCamera(pane);
      this.draw();
    }

    reset() {
      this.camera = {x: .5, y: .5, zoom: 1};
      this.draw();
    }

    focus(domain) {
      if (!this.options) return;
      this.camera = {...domain, zoom: Math.max(2, this.camera.zoom)};
      this.limitCamera();
      this.draw();
    }

    localPoint(event) {
      const rect = this.canvas.getBoundingClientRect();
      return {x: event.clientX - rect.left, y: event.clientY - rect.top};
    }

    installControls() {
      const canvas = this.canvas;
      canvas.addEventListener("wheel", event => {
        if (!this.options) return;
        event.preventDefault();
        this.zoom(event.deltaY < 0 ? 1.18 : 1 / 1.18, this.localPoint(event));
      }, {passive: false});
      canvas.addEventListener("pointerdown", event => {
        if (!this.options || event.button !== 0 || this.drag) return;
        const point = this.localPoint(event);
        this.drag = {id: event.pointerId, start: point, latest: point, moved: false, pane: this.paneFor(point.x)};
        canvas.setPointerCapture(event.pointerId);
      });
      canvas.addEventListener("pointermove", event => {
        const drag = this.drag;
        if (!drag || drag.id !== event.pointerId) return;
        const point = this.localPoint(event);
        if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) > 4) drag.moved = true;
        if (drag.moved) {
          const map = this.mapRect(drag.pane);
          this.camera.x -= (point.x - drag.latest.x) / map.width;
          this.camera.y -= (point.y - drag.latest.y) / map.height;
          this.limitCamera(drag.pane);
          this.draw();
        }
        drag.latest = point;
      });
      canvas.addEventListener("pointerup", event => {
        const drag = this.drag;
        if (!drag || drag.id !== event.pointerId) return;
        this.drag = null;
        if (drag.moved) return;
        const point = this.localPoint(event);
        const map = this.mapRect(this.paneFor(point.x));
        const x = (point.x - map.x) / map.width;
        const y = (point.y - map.y) / map.height;
        if (x >= 0 && x < 1 && y >= 0 && y < 1) this.selectionChanged({x, y});
      });
      canvas.addEventListener("lostpointercapture", () => { this.drag = null; });
      canvas.addEventListener("keydown", event => {
        if (!this.options) return;
        if (event.key === "+" || event.key === "=") this.zoom(1.25);
        else if (event.key === "-") this.zoom(1 / 1.25);
        else if (event.key === "Home") this.reset();
        else if (event.key === "Enter") this.selectionChanged({x: this.camera.x, y: this.camera.y});
        else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
          const step = .11 / this.camera.zoom;
          this.camera.x += ({ArrowLeft: -step, ArrowRight: step})[event.key] ?? 0;
          this.camera.y += ({ArrowUp: -step, ArrowDown: step})[event.key] ?? 0;
          this.limitCamera();
          this.draw();
        } else return;
        event.preventDefault();
      });
    }
  }
  window.WingbeatDroughtMap = DroughtMap;
})();

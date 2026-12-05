const encodedWasm = "WINGBEAT_WASM_PAYLOAD";
let engine;
let seed;
let scenario;

self.onmessage = async ({data: request}) => {
  try {
    if (!engine) {
      const bytes = Uint8Array.from(atob(encodedWasm), char => char.charCodeAt(0));
      const {instance} = await WebAssembly.instantiate(bytes);
      engine = instance.exports;
    }
    if (request.action.startsWith("drought-")) {
      handleDrought(request);
      return;
    }
    let currentEarthHash;
    let datasetChanged = false;
    switch (request.action) {
      case "restore":
        seed = request.seed;
        scenario = request.scenario;
        if (scenario === "earth") {
          currentEarthHash = BigInt.asUintN(64, engine.wing_earth_hash()).toString(16);
          datasetChanged = Boolean(request.earthHash && request.earthHash !== currentEarthHash);
        }
        engine.wing_reset(request.seed, scenario === "earth" ? 1 : 0);
        if (datasetChanged) {
          engine.wing_seek(60);
          break;
        }
        engine.wing_seek(request.end);
        if (request.fork !== null) {
          engine.wing_seek(request.fork);
          engine.wing_fork(request.cooling);
          engine.wing_seek(request.forkEnd);
        }
        engine.wing_seek(request.view);
        break;
      case "seek":
        engine.wing_seek(request.tick);
        break;
      case "fork":
        engine.wing_seek(request.tick);
        engine.wing_fork(request.cooling);
        break;
      case "clear":
        engine.wing_clear_fork();
        break;
    }
    const pointer = engine.wing_frame();
    const frame = engine.memory.buffer.slice(pointer, pointer + engine.wing_frame_len());
    const result = {frame, seed, scenario, datasetChanged, action: request.action};
    const transfer = [frame];
    if (request.action === "restore" && scenario === "earth") {
      const start = engine.wing_earth_data();
      result.earth = engine.memory.buffer.slice(start, start + engine.wing_earth_len());
      result.earthHash = currentEarthHash;
      transfer.push(result.earth);
    }
    self.postMessage(result, transfer);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};

function handleDrought(request) {
  if (request.action === "drought-init") engine.wing_drought_reset();
  if (request.action === "drought-fork" || (request.action === "drought-init" && request.fork !== null)) {
    if (!engine.wing_drought_fork(request.fork, request.shift)) {
      self.postMessage({serial: request.serial, error: "Choose a date with enough days for both rainfall windows."});
      return;
    }
  }
  if (request.action === "drought-clear") engine.wing_drought_clear();
  const start = engine.wing_drought_frame(request.day);
  const frame = engine.memory.buffer.slice(start, start + engine.wing_frame_len());
  self.postMessage({frame, serial: request.serial}, [frame]);
}

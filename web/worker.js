const encodedWasm = "WINGBEAT_WASM_PAYLOAD";
let engine;
let seed;

self.onmessage = async ({data: request}) => {
  try {
    if (!engine) {
      const bytes = Uint8Array.from(atob(encodedWasm), char => char.charCodeAt(0));
      const {instance} = await WebAssembly.instantiate(bytes);
      engine = instance.exports;
    }
    switch (request.action) {
      case "restore":
        seed = request.seed;
        engine.wing_reset(request.seed);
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
    self.postMessage({frame, seed, action: request.action}, [frame]);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};

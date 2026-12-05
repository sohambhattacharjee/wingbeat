# Wingbeat

[![CI](https://github.com/sohambhattacharjee/wingbeat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sohambhattacharjee/wingbeat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**Wingbeat is a forkable evolution sandbox.** Rewind a digital ecosystem, introduce a change, and compare how two histories unfold from the same starting point. A single Rust simulation core powers the native command-line tool and the browser demo through WebAssembly.

## Try the browser demo

Download the **Wingbeat-browser** artifact from a [successful CI run](https://github.com/sohambhattacharjee/wingbeat/actions/workflows/ci.yml?query=branch%3Amain), unzip it, and open `Wingbeat.html` in a modern desktop browser. GitHub may require sign-in to download workflow artifacts. The HTML embeds the simulation and its assets. It can also be served locally for consistent browser storage behavior.

### Replay the 2012 Great Plains drought

Open **2012 Drought** to explore April–October with actual daily gridded weather and archived U.S. Drought Monitor assessments. **Run the early-rain experiment** forks on August 8 and moves the August 23–September 5 rainfall forward by two weeks. The two windows exchange dates, preserving their combined rainfall within each affected cell. At August 21, mean modeled soil storage is **14.2%** in the recorded-weather branch and **17.1%** in the early-rain branch.

- Expand the map, drag to pan, and scroll or use the zoom buttons. Cities, rivers, state boundaries, and terrain stay aligned with the weather grid. Click a spot or jump to a city to compare the two branches at the same cell.
- Switch between soil moisture, vegetation, daily rainfall, and the archived **Drought Monitor**. Compare the modeled branches side by side, with the swipe divider, or on a change map.
- Scrub the timeline or choose a custom fork date and a 7-, 14-, or 21-day rainfall shift. A fork needs enough remaining days for both rainfall windows.

The two response layers are a simple, deterministic soil-water and vegetation model. The archived assessments provide historical context. The [drought data and model notes](data/drought/README.md) document the sources, assumptions, and reproducible build steps.

### Explore a seeded ecosystem

Choose **Ecosystem Sandbox** to run the procedural or Earth cold-snap experiment.

1. Open the default world with seed **42**.
2. Rewind from tick 240 to **tick 1**, leave the cold snap at **−9 °C**, and select **Fork at tick 1**.
3. Advance **+ 20 ticks**. At tick 21, this scenario has **934 organisms in the baseline** and **630 in the cooled branch**.
4. Switch to the **Temperature** overlay or compare **Population** and **Cold tolerance** in the history chart. The chart reports the first recorded tick at which its selected metric differs.
5. Select an organism on either map to see its parent, inherited cold tolerance, energy, and age.

The baseline and alternate share the completed state at the fork tick. The cooler branch’s 160-tick intervention begins on the following tick. The timeline keeps the experiment’s recorded history available for scrubbing. The browser stores one experiment per origin and replays it on reload. **New world** starts a fresh experiment from a seed.

### Earth mode

Choose **Earth · Great Plains** to load real coastlines, seasonal air-temperature normals, estimated 2020 human population, rainfall, lakes, and sampled plant and animal observations. Select **Focus Great Plains** to zoom both maps. With seed **42**, rewind to **tick 12** in March, fork at **−9 °C**, and advance **+ 20 ticks**. At tick 32, the experiment has **23 digital organisms in the baseline** and **14 in the cooled region**. Earth mode cools the outlined region for 30 ticks. The globe remains available for inspecting the source layers. Click a grid cell to read its mapped values.

Earth’s people and biodiversity overlays represent gridded census estimates and sampled observations. The experiment’s organisms and its response to cooling use Wingbeat’s simple simulation rules. See the [Earth dataset sources, transformations, and licenses](data/README.md).

## Build and run locally

Install [Rust via rustup](https://rust-lang.org/tools/install/) and Python 3. The checked-in toolchain file selects the Rust version, components, and WebAssembly target. Node.js is needed for the native-to-WebAssembly verification.

```sh
git clone https://github.com/sohambhattacharjee/wingbeat.git
cd wingbeat
cargo build --locked --release --lib --target wasm32-unknown-unknown
python3 scripts/package.py
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open <http://127.0.0.1:4173/>. The generated `dist/index.html` can also be copied to a static web host. Local-file storage behavior varies by browser.

### Run the same simulation from the CLI

The drought CLI takes zero-based days from April 1 and an optional fork day and rainfall shift. Its columns are branch, day, state hash, soil storage in tenths of a percent, vegetation index in tenths of a point, and daily rainfall in tenths of a millimetre.

```sh
cargo run --locked --release --bin wingbeat-cli -- --drought 142 129 14
```

```sh
cargo run --locked --release --bin wingbeat-cli -- 42 21 1 -9
```

The arguments are seed, end tick, fork tick, and cooling in degrees Celsius. Provide just the seed and end tick to run a baseline. Each output line contains the branch name, tick, state hash, organism count, and sum of cold-tolerance scores.

The Earth experiment uses the same arguments with `--earth`. Its population and tolerance columns refer to the Great Plains.

```sh
cargo run --locked --release --bin wingbeat-cli -- --earth 42 32 12 -9
```

## How it works

| Component | Role |
| --- | --- |
| [`src/lib.rs`](src/lib.rs) | World generation, organism rules, checkpointing, branch replay, and history metrics |
| [`src/main.rs`](src/main.rs) | Native CLI for reproducible experiments and state hashes |
| [`src/wasm.rs`](src/wasm.rs) | Interface between the Rust engine and the browser Worker |
| [`src/earth.rs`](src/earth.rs) and [`data/`](data/) | Versioned Earth layers, seasonal lookup, and regional intervention bounds |
| [`src/drought.rs`](src/drought.rs) and [`data/drought/`](data/drought/) | Daily drought replay, rainfall timing experiments, and regional map assets |
| [`web/`](web/) | Worker, Canvas renderer, interactive timeline, charts, and browser saves |
| [`scripts/`](scripts/) | Standalone HTML packaging and native-to-WebAssembly verification |

Simulation updates use integer arithmetic, a seeded random number generator, and a stable entity order. The timeline records checkpoints every 80 ticks. Seeking restores a checkpoint and replays to the requested tick. Forking copies the selected state, including the random generator, and starts a new timeline with its own recorded climate intervention.

The browser save stores the seed, fork settings, and timeline positions for each scenario. Earth saves also record a fingerprint of the data pack. The engine runs in a Web Worker, and the browser renders its streamed frames. The simulation supports a 96 × 64 grid, up to 2,000 living organisms per branch, and up to 5,000 ticks. Results describe a simplified artificial-life model.

## Verification and contributions

GitHub Actions runs Rust formatting, tests, and Clippy. It builds the CLI and WebAssembly, then compares 96 ecosystem branch states and 20 drought branch states across the two targets. To run the same checks locally:

```sh
cargo fmt --all -- --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo clippy --locked --lib --target wasm32-unknown-unknown -- -D warnings
cargo build --locked --release --bin wingbeat-cli
cargo build --locked --release --lib --target wasm32-unknown-unknown
for script in web/*.js; do node --check "$script" || exit; done
node scripts/verify.mjs
```

Open a pull request against `main`. For a simulation change, include a seed, relevant ticks, and the expected behavior so maintainers can reproduce it. For a browser issue, include the browser version and any error text. Changes to deterministic behavior should explain their effect on replay and saves.

## Roadmap

The next Earth milestone is to add cropland and vegetation productivity to the resource model, then model separate plant and animal populations in regional experiments. Candidate resource sources include [ESA WorldCover](https://esa-worldcover.org/en/about/about) and [NASA MODIS productivity](https://ladsweb.modaps.eosdis.nasa.gov/missions-and-measurements/products/MOD17A3HGF).

## License

Wingbeat’s code and documentation are available under the [MIT License](LICENSE). Earth datasets retain the terms set by their respective providers.

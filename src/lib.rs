pub mod drought;
mod earth;

pub const WIDTH: u16 = 96;
pub const HEIGHT: u16 = 64;
pub const MAX_TICK: u16 = 5_000;
pub const COOLING_TICKS: u16 = 160;
pub const DEFAULT_SEED: u32 = 42;
const CHECKPOINT_INTERVAL: u16 = 80;
const MAX_ORGANISMS: usize = 2_000;
const SEA_LEVEL: u8 = 101;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scenario {
    Procedural,
    Earth,
}

impl Scenario {
    fn cooling_ticks(self) -> u16 {
        match self {
            Self::Procedural => COOLING_TICKS,
            Self::Earth => earth::COOLING_TICKS,
        }
    }

    fn temperature(self, cell: &Cell, position: u16, tick: u16, cooling: i8) -> i8 {
        match self {
            Self::Procedural => cell.temperature(cooling),
            Self::Earth => {
                let normal = earth::normal(position, earth::month(tick));
                if normal == i8::MIN || !earth::great_plains(position) {
                    normal
                } else {
                    normal + cooling
                }
            }
        }
    }
}

#[derive(Clone)]
struct Random(u64);

impl Random {
    fn next(&mut self, bound: u32) -> u32 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        ((mix(self.0) >> 32) as u32) % bound
    }
}

fn mix(mut value: u64) -> u64 {
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d049bb133111eb);
    value ^ (value >> 31)
}

fn noise(seed: u64, x: u16, y: u16, scale: u16) -> u16 {
    let sample =
        |sx: u16, sy: u16| (mix(seed ^ (u64::from(sx) << 32) ^ u64::from(sy)) >> 56) as u16;
    let blend = |a, b, t| (a * (scale - t) + b * t) / scale;
    let (column, row) = (x / scale, y / scale);
    let upper = blend(sample(column, row), sample(column + 1, row), x % scale);
    let lower = blend(
        sample(column, row + 1),
        sample(column + 1, row + 1),
        x % scale,
    );
    blend(upper, lower, y % scale)
}

#[derive(Clone)]
pub struct Cell {
    pub elevation: u8,
    pub resource: u8,
    pub capacity: u8,
    base_temp: i8,
}

impl Cell {
    pub fn is_land(&self) -> bool {
        self.elevation >= SEA_LEVEL
    }

    pub fn temperature(&self, cooling: i8) -> i8 {
        self.base_temp + cooling
    }
}

#[derive(Clone)]
pub struct Organism {
    pub id: u32,
    pub parent: u32,
    pub position: u16,
    pub tolerance: u8,
    pub energy: u8,
    pub age: u16,
    lifespan: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stats {
    pub population: u16,
    pub tolerance_sum: u32,
}

#[derive(Clone)]
pub struct World {
    pub tick: u16,
    pub cells: Vec<Cell>,
    pub organisms: Vec<Organism>,
    pub cooling: i8,
    scenario: Scenario,
    random: Random,
    next_id: u32,
}

impl World {
    pub fn new(seed: u32) -> Self {
        Self::with_scenario(seed, Scenario::Procedural)
    }

    fn with_scenario(seed: u32, scenario: Scenario) -> Self {
        let cells = match scenario {
            Scenario::Procedural => Self::procedural_cells(seed),
            Scenario::Earth => earth::cells(),
        };
        let habitat: Vec<u16> = cells
            .iter()
            .enumerate()
            .filter(|(_, cell)| cell.is_land())
            .map(|(position, _)| position as u16)
            .collect();
        let regional_sample: Vec<u16> = if scenario == Scenario::Earth {
            habitat
                .iter()
                .copied()
                .filter(|&position| earth::great_plains(position) && earth::sampled_fauna(position))
                .collect()
        } else {
            Vec::new()
        };
        let mut random = Random(u64::from(seed));
        let initial_count = (habitat.len() as u32).min(410);
        let organisms = (0..initial_count)
            .map(|id| {
                let candidates = if id < 42 && !regional_sample.is_empty() {
                    &regional_sample
                } else {
                    &habitat
                };
                let position = candidates[random.next(candidates.len() as u32) as usize];
                let initial_tolerance = if scenario == Scenario::Earth { 8 } else { 2 };
                Organism {
                    id: id + 1,
                    parent: 0,
                    position,
                    tolerance: initial_tolerance + random.next(11) as u8,
                    energy: (24 + random.next(27)) as u8,
                    age: random.next(28) as u16,
                    lifespan: (58 + random.next(42)) as u16,
                }
            })
            .collect();
        Self {
            tick: 0,
            cells,
            organisms,
            cooling: 0,
            scenario,
            random,
            next_id: initial_count + 1,
        }
    }

    fn procedural_cells(seed: u32) -> Vec<Cell> {
        let map_seed = u64::from(seed).wrapping_add(0xffff_ffff);
        let mut cells = Vec::with_capacity(usize::from(WIDTH * HEIGHT));
        for y in 0..HEIGHT {
            for x in 0..WIDTH {
                let inland = x.min(WIDTH - 1 - x).min(y).min(HEIGHT - 1 - y);
                let edge = 54_i16.saturating_sub((inland * 4) as i16);
                let edge = edge.max(0);
                let coarse = noise(map_seed, x, y, 20) as i16;
                let fine = noise(map_seed ^ 0x8ff1, x, y, 7) as i16;
                let elevation = (35 + (coarse * 3 + fine) / 5 - edge).clamp(0, 255) as u8;
                let capacity = if elevation >= SEA_LEVEL {
                    let moisture = noise(map_seed ^ 0xaa62, x, y, 12);
                    13 + (moisture / 5) as u8
                } else {
                    0
                };
                let base_temp = 12 + (y * 17 / HEIGHT) as i8 - (elevation / 30) as i8;
                cells.push(Cell {
                    elevation,
                    capacity,
                    resource: capacity,
                    base_temp,
                });
            }
        }
        cells
    }

    pub fn step(&mut self) {
        self.tick += 1;
        if self.scenario == Scenario::Earth {
            for cell in &mut self.cells {
                cell.resource = (cell.resource + cell.capacity / 8).min(cell.capacity);
            }
        } else if self.tick.is_multiple_of(3) {
            for cell in &mut self.cells {
                cell.resource = (cell.resource + 1).min(cell.capacity);
            }
        }
        let mut births = Vec::new();
        let temperature = |cell: &Cell, position| {
            self.scenario
                .temperature(cell, position, self.tick, self.cooling)
        };
        for organism in &mut self.organisms {
            let next = nearby(organism.position, self.random.next(9), self.scenario);
            let candidate = &self.cells[usize::from(next)];
            let current = &self.cells[usize::from(organism.position)];
            let score = |cell: &Cell, position| {
                i16::from(cell.resource.min(24))
                    - 4 * i16::from(stress(temperature(cell, position), organism.tolerance))
            };
            if candidate.is_land()
                && score(candidate, next) + 3 >= score(current, organism.position)
            {
                organism.position = next;
            }
            let patch = &mut self.cells[usize::from(organism.position)];
            let food = patch.resource.min(7);
            patch.resource -= food;
            let cost = 4
                + organism.tolerance / 6
                + stress(temperature(patch, organism.position), organism.tolerance);
            organism.energy = (organism.energy + food).saturating_sub(cost).min(75);
            organism.age += 1;

            if organism.energy >= 52
                && organism.age >= 12
                && organism.age < organism.lifespan
                && self.random.next(4) == 0
            {
                organism.energy -= 24;
                let mutation = if self.random.next(4) == 0 {
                    self.random.next(5) as i8 - 2
                } else {
                    0
                };
                births.push(Organism {
                    id: self.next_id,
                    parent: organism.id,
                    position: organism.position,
                    tolerance: (organism.tolerance as i8 + mutation).clamp(0, 18) as u8,
                    energy: 24,
                    age: 0,
                    lifespan: (58 + self.random.next(42)) as u16,
                });
                self.next_id += 1;
            }
        }
        self.organisms
            .retain(|organism| organism.energy > 0 && organism.age < organism.lifespan);
        let room = MAX_ORGANISMS - self.organisms.len();
        self.organisms.extend(births.into_iter().take(room));
    }

    pub fn stats(&self) -> Stats {
        let mut stats = Stats {
            population: 0,
            tolerance_sum: 0,
        };
        for organism in &self.organisms {
            if self.scenario == Scenario::Procedural || earth::great_plains(organism.position) {
                stats.population += 1;
                stats.tolerance_sum += u32::from(organism.tolerance);
            }
        }
        stats
    }

    pub fn state_hash(&self) -> u64 {
        let mut hash = 0xcbf29ce484222325_u64;
        let mut add = |bytes: &[u8]| {
            for byte in bytes {
                hash = (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3);
            }
        };
        add(&self.tick.to_le_bytes());
        add(&self.random.0.to_le_bytes());
        add(&self.next_id.to_le_bytes());
        add(&self.cooling.to_le_bytes());
        if self.scenario == Scenario::Earth {
            add(&earth::fingerprint().to_le_bytes());
        }
        for cell in &self.cells {
            add(&[
                cell.elevation,
                cell.resource,
                cell.capacity,
                cell.base_temp as u8,
            ]);
        }
        for o in &self.organisms {
            add(&o.id.to_le_bytes());
            add(&o.parent.to_le_bytes());
            add(&o.position.to_le_bytes());
            add(&o.age.to_le_bytes());
            add(&o.lifespan.to_le_bytes());
            add(&[o.tolerance, o.energy]);
        }
        hash
    }
}

fn nearby(position: u16, direction: u32, scenario: Scenario) -> u16 {
    let x = i32::from(position % WIDTH);
    let y = i32::from(position / WIDTH);
    let nx = x + (direction % 3) as i32 - 1;
    let nx = match scenario {
        Scenario::Procedural => nx.clamp(0, i32::from(WIDTH) - 1),
        Scenario::Earth => nx.rem_euclid(i32::from(WIDTH)),
    };
    let ny = (y + (direction / 3) as i32 - 1).clamp(0, i32::from(HEIGHT) - 1);
    ny as u16 * WIDTH + nx as u16
}

fn stress(temperature: i8, tolerance: u8) -> u8 {
    ((17 - i16::from(tolerance) - i16::from(temperature)).max(0) / 2) as u8
}

struct Timeline {
    snapshots: Vec<World>,
    head: World,
    history: Vec<Stats>,
    start: u16,
    cooling: i8,
}

impl Timeline {
    fn new(initial: World, cooling: i8) -> Self {
        Self {
            snapshots: vec![initial.clone()],
            start: initial.tick,
            history: vec![initial.stats()],
            head: initial,
            cooling,
        }
    }

    fn advance(&mut self, tick: u16) {
        while self.head.tick < tick {
            Self::step(&mut self.head, self.start, self.cooling);
            self.history.push(self.head.stats());
            if self.head.tick.is_multiple_of(CHECKPOINT_INTERVAL) {
                self.snapshots.push(self.head.clone());
            }
        }
    }

    fn step(world: &mut World, start: u16, cooling: i8) {
        world.cooling = if world.tick < start + world.scenario.cooling_ticks() {
            cooling
        } else {
            0
        };
        world.step();
    }

    fn at(&self, tick: u16) -> World {
        if tick == self.head.tick {
            return self.head.clone();
        }
        let after = self
            .snapshots
            .partition_point(|snapshot| snapshot.tick <= tick);
        let mut world = self.snapshots[after - 1].clone();
        while world.tick < tick {
            Self::step(&mut world, self.start, self.cooling);
        }
        world
    }
}

pub struct Experiment {
    reference: Timeline,
    fork: Option<Timeline>,
    view: u16,
}

impl Experiment {
    pub fn new(seed: u32) -> Self {
        Self::with_scenario(seed, Scenario::Procedural)
    }

    pub fn with_scenario(seed: u32, scenario: Scenario) -> Self {
        Self {
            reference: Timeline::new(World::with_scenario(seed, scenario), 0),
            fork: None,
            view: 0,
        }
    }

    pub fn seek(&mut self, tick: u16) {
        self.view = tick.min(MAX_TICK);
        self.reference.advance(self.view);
        if let Some(branch) = &mut self.fork {
            branch.advance(self.view);
        }
    }

    pub fn fork(&mut self, cooling: i8) {
        self.fork = Some(Timeline::new(
            self.reference.at(self.view),
            cooling.clamp(-16, 0),
        ));
    }

    pub fn clear_fork(&mut self) {
        self.fork = None;
    }

    pub fn reference(&self) -> World {
        self.reference.at(self.view)
    }

    pub fn alternate(&self) -> Option<World> {
        self.fork.as_ref().map(|fork| {
            if self.view < fork.start {
                self.reference()
            } else {
                fork.at(self.view)
            }
        })
    }

    pub fn view(&self) -> u16 {
        self.view
    }
    pub fn end(&self) -> u16 {
        self.reference.head.tick
    }
    pub fn fork_tick(&self) -> Option<u16> {
        self.fork.as_ref().map(|fork| fork.start)
    }

    fn first_difference(&self, differs: impl Fn(Stats, Stats) -> bool) -> Option<u16> {
        let fork = self.fork.as_ref()?;
        let baseline = &self.reference.history[usize::from(fork.start)..];
        fork.history
            .iter()
            .zip(baseline)
            .position(|(&alternate, &reference)| differs(alternate, reference))
            .map(|index| fork.start + index as u16)
    }

    pub fn write_frame(&self, bytes: &mut Vec<u8>) {
        bytes.clear();
        for value in [
            WIDTH,
            HEIGHT,
            self.view,
            self.end(),
            self.fork_tick().unwrap_or(u16::MAX),
            self.first_difference(|a, b| a.population != b.population)
                .unwrap_or(u16::MAX),
            self.first_difference(|a, b| {
                if a.population == 0 || b.population == 0 {
                    return a.population != b.population;
                }
                a.tolerance_sum * u32::from(b.population)
                    != b.tolerance_sum * u32::from(a.population)
            })
            .unwrap_or(u16::MAX),
        ] {
            bytes.extend(value.to_le_bytes());
        }
        bytes.extend(self.reference.head.scenario.cooling_ticks().to_le_bytes());
        bytes.push(self.fork.as_ref().map_or(0, |fork| fork.cooling) as u8);
        let reference = self.reference();
        let alternate = self.alternate();
        write_world(bytes, &reference);
        if let Some(alternate) = alternate {
            write_world(bytes, &alternate);
        }
        for timeline in std::iter::once(&self.reference).chain(self.fork.iter()) {
            bytes.extend(timeline.head.tick.to_le_bytes());
            for (index, stats) in timeline.history.iter().enumerate() {
                let tick = timeline.start + index as u16;
                if tick.is_multiple_of(5)
                    || tick == self.view
                    || tick == timeline.start
                    || tick == timeline.head.tick
                {
                    bytes.extend(tick.to_le_bytes());
                    bytes.extend(stats.population.to_le_bytes());
                    bytes.extend((stats.tolerance_sum as u16).to_le_bytes());
                }
            }
            bytes.extend(u16::MAX.to_le_bytes());
        }
    }
}

fn write_world(bytes: &mut Vec<u8>, world: &World) {
    bytes.push(world.cooling as u8);
    bytes.extend((world.organisms.len() as u16).to_le_bytes());
    let stats = world.stats();
    bytes.extend(stats.population.to_le_bytes());
    bytes.extend((stats.tolerance_sum as u16).to_le_bytes());
    for (index, cell) in world.cells.iter().enumerate() {
        bytes.extend([
            cell.elevation,
            cell.resource,
            cell.capacity,
            world
                .scenario
                .temperature(cell, index as u16, world.tick, world.cooling) as u8,
        ]);
    }
    for organism in &world.organisms {
        bytes.extend(organism.position.to_le_bytes());
        bytes.extend(organism.id.to_le_bytes());
        bytes.extend(organism.parent.to_le_bytes());
        bytes.extend([organism.tolerance, organism.energy]);
        bytes.extend(organism.age.to_le_bytes());
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_replays_to_uninterrupted_state_and_restores_rng() {
        let mut history = Experiment::new(DEFAULT_SEED);
        let mut direct = World::new(DEFAULT_SEED);
        for _ in 0..410 {
            direct.step();
        }
        history.seek(800);
        history.seek(410);
        assert_eq!(history.reference().state_hash(), direct.state_hash());
        history.fork(0);
        history.seek(799);
        assert_eq!(
            history.reference().state_hash(),
            history.alternate().unwrap().state_hash()
        );
    }

    #[test]
    fn cold_snap_changes_the_branch_and_replays_at_both_boundaries() {
        let mut experiment = Experiment::new(DEFAULT_SEED);
        let mut direct = World::new(DEFAULT_SEED);
        experiment.seek(183);
        for _ in 0..183 {
            direct.step();
        }
        experiment.fork(-10);
        assert_eq!(
            experiment.reference().state_hash(),
            experiment.alternate().unwrap().state_hash()
        );

        experiment.seek(610);
        for tick in 183..610 {
            direct.cooling = if tick < 183 + COOLING_TICKS { -10 } else { 0 };
            direct.step();
            if [184, 239, 342, 343, 344, 449, 610].contains(&(tick + 1)) {
                experiment.seek(tick + 1);
                assert_eq!(
                    experiment.alternate().unwrap().state_hash(),
                    direct.state_hash()
                );
            }
        }
        assert_ne!(experiment.reference().state_hash(), direct.state_hash());
        experiment.seek(182);
        assert_eq!(
            experiment.reference().state_hash(),
            experiment.alternate().unwrap().state_hash()
        );
    }

    #[test]
    fn demo_grows_and_cooling_changes_population() {
        let mut experiment = Experiment::new(DEFAULT_SEED);
        experiment.seek(240);
        assert!(
            experiment
                .reference()
                .organisms
                .iter()
                .any(|o| o.parent > 0)
        );
        experiment.fork(-9);
        experiment.seek(320);
        let baseline = experiment.reference().stats();
        let cooled = experiment.alternate().unwrap().stats();
        assert!(baseline.population > 100 && cooled.population > 0);
        assert_ne!(baseline, cooled);
    }

    #[test]
    fn extinct_world_remains_empty_and_serializes_for_display() {
        let mut world = World::new(DEFAULT_SEED);
        world.organisms.clear();
        let reference = Timeline::new(world, 0);
        let mut experiment = Experiment {
            reference,
            fork: None,
            view: 0,
        };
        experiment.fork(-16);
        experiment.seek(190);
        let extinct = Stats {
            population: 0,
            tolerance_sum: 0,
        };
        assert_eq!(experiment.reference().stats(), extinct);
        assert_eq!(experiment.alternate().unwrap().stats(), extinct);
        let mut frame = Vec::new();
        experiment.write_frame(&mut frame);
        assert!(!frame.is_empty());
    }

    #[test]
    fn earth_fork_runs_a_regional_thirty_day_temperature_change() {
        let mut experiment = Experiment::with_scenario(DEFAULT_SEED, Scenario::Earth);
        experiment.seek(12);
        experiment.fork(-9);
        assert_eq!(
            experiment.reference().state_hash(),
            experiment.alternate().unwrap().state_hash()
        );
        let inside = 17 * WIDTH + 21;
        let outside = 17 * WIDTH + 26;
        for tick in [13, 42, 43, 91, 13] {
            experiment.seek(tick);
            let reference = experiment.reference();
            let cooled = experiment.alternate().unwrap();
            let temperature = |world: &World, position| {
                world.scenario.temperature(
                    &world.cells[usize::from(position)],
                    position,
                    tick,
                    world.cooling,
                )
            };
            assert_eq!(
                temperature(&cooled, outside),
                temperature(&reference, outside)
            );
            let delta = if tick <= 42 { -9 } else { 0 };
            assert_eq!(
                temperature(&cooled, inside),
                temperature(&reference, inside) + delta
            );
        }
        assert_ne!(
            experiment.reference().stats(),
            experiment.alternate().unwrap().stats()
        );
    }
}

//! Daily, deterministic water and vegetation model for the historical Great Plains replay.

pub const WIDTH: usize = 80;
pub const HEIGHT: usize = 72;
pub const DAYS: usize = 214;
const CELLS: usize = WIDTH * HEIGHT;
const WEATHER_HEADER: usize = 10;
const WEATHER: &[u8; WEATHER_HEADER + DAYS * CELLS * 4] =
    include_bytes!("../data/drought/weather-v1.bin");
const CAPACITY: u16 = 1_400; // Tenths of a millimetre in the model's root-zone bucket.
const COVER_SCALE: u16 = 1_000;
pub const SHIFTS: [usize; 3] = [7, 14, 21];

#[derive(Clone, Copy)]
struct Weather {
    rain: u16,
    low: i8,
    high: i8,
}

impl Weather {
    fn at(day: usize, cell: usize) -> Self {
        let start = WEATHER_HEADER + (day * CELLS + cell) * 4;
        Self {
            rain: u16::from_le_bytes([WEATHER[start], WEATHER[start + 1]]),
            low: WEATHER[start + 2] as i8,
            high: WEATHER[start + 3] as i8,
        }
    }

    fn valid(self) -> bool {
        self.low != i8::MIN
    }
}

#[derive(Clone, Copy)]
struct Cell {
    water: u16,
    vegetation: u16,
}

impl Cell {
    fn update(self, weather: Weather) -> Self {
        if !weather.valid() {
            return Self {
                water: 0,
                vegetation: 0,
            };
        }
        let infiltration = weather.rain * 9 / 10;
        let stored = self.water.saturating_add(infiltration).min(CAPACITY);
        let drainage = stored.saturating_sub(CAPACITY * 4 / 5) / 16;
        let demand = (i16::from(weather.high) + 3).max(0) as u16 * 2 + 5;
        let evaporation = u32::from(demand) * u32::from(stored) / u32::from(CAPACITY);
        let water = stored.saturating_sub(drainage + evaporation as u16);

        let mean = (i16::from(weather.low) + i16::from(weather.high)) / 2;
        let warmth = (mean - 4).clamp(0, 20) as u16 * 50;
        let moisture = normalized(water).saturating_sub(65).min(430);
        let target = (u32::from(warmth) * u32::from(moisture) / 430) as u16;
        let response = if target > self.vegetation { 13 } else { 20 };
        let vegetation =
            (u32::from(self.vegetation) * (response - 1) + u32::from(target) + response / 2)
                / response;
        Self {
            water,
            vegetation: vegetation as u16,
        }
    }
}

fn normalized(water: u16) -> u16 {
    (u32::from(water) * u32::from(COVER_SCALE) / u32::from(CAPACITY)) as u16
}

fn in_plains(index: usize) -> bool {
    let (x, y) = (index % WIDTH, index / WIDTH);
    let lon = -111_000 + ((2 * x + 1) * 23_000 / (2 * WIDTH)) as i32;
    let lat = 49_000 - ((2 * y + 1) * 16_000 / (2 * HEIGHT)) as i32;
    (-105_000..=-93_000).contains(&lon) && (34_000..=47_000).contains(&lat)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Metrics {
    pub soil: u16,
    pub vegetation: u16,
    pub rain: u16,
}

struct DailyState {
    cells: Box<[Cell]>,
    metrics: Metrics,
}

#[derive(Clone, Copy)]
struct Intervention {
    fork: usize,
    shift: usize,
}

impl Intervention {
    fn rain_day(self, day: usize) -> usize {
        let offset = day.saturating_sub(self.fork);
        if (1..=self.shift).contains(&offset) {
            day + self.shift
        } else if (self.shift + 1..=self.shift * 2).contains(&offset) {
            day - self.shift
        } else {
            day
        }
    }
}

struct Branch {
    intervention: Intervention,
    states: Vec<DailyState>,
}

pub struct Experiment {
    reference: Vec<DailyState>,
    alternate: Option<Branch>,
    plains: Box<[bool]>,
}

impl Experiment {
    pub fn new() -> Self {
        let plains: Box<[bool]> = (0..CELLS).map(in_plains).collect();
        let initial = vec![
            Cell {
                water: 900,
                vegetation: 180
            };
            CELLS
        ];
        let mut reference = Vec::with_capacity(DAYS);
        for day in 0..DAYS {
            let previous = reference
                .last()
                .map_or(initial.as_slice(), |state: &DailyState| &state.cells);
            reference.push(Self::step(previous, day, None, &plains));
        }
        Self {
            reference,
            alternate: None,
            plains,
        }
    }

    pub fn fork(&mut self, day: usize, shift: usize) -> bool {
        if !SHIFTS.contains(&shift) || day >= DAYS - 2 * shift {
            return false;
        }
        let intervention = Intervention { fork: day, shift };
        let mut states = Vec::with_capacity(DAYS - day - 1);
        for next in day + 1..DAYS {
            let previous = states
                .last()
                .map_or(self.reference[day].cells.as_ref(), |state: &DailyState| {
                    &state.cells
                });
            states.push(Self::step(previous, next, Some(intervention), &self.plains));
        }
        self.alternate = Some(Branch {
            intervention,
            states,
        });
        true
    }

    pub fn clear(&mut self) {
        self.alternate = None;
    }

    fn step(
        previous: &[Cell],
        day: usize,
        intervention: Option<Intervention>,
        plains: &[bool],
    ) -> DailyState {
        let rain_day = intervention.map_or(day, |branch| branch.rain_day(day));
        let (mut soil, mut vegetation, mut rain, mut count) = (0u32, 0u32, 0u32, 0u32);
        let cells = previous
            .iter()
            .zip(plains)
            .enumerate()
            .map(|(index, (&cell, &inside))| {
                let mut weather = Weather::at(day, index);
                if inside && rain_day != day {
                    weather.rain = Weather::at(rain_day, index).rain;
                }
                let result = cell.update(weather);
                if inside && weather.valid() {
                    count += 1;
                    soil += u32::from(normalized(result.water));
                    vegetation += u32::from(result.vegetation);
                    rain += u32::from(weather.rain);
                }
                result
            })
            .collect();
        let metrics = Metrics {
            soil: (soil / count.max(1)) as u16,
            vegetation: (vegetation / count.max(1)) as u16,
            rain: (rain / count.max(1)) as u16,
        };
        DailyState { cells, metrics }
    }

    fn state(&self, day: usize, alternate: bool) -> &DailyState {
        if alternate
            && let Some(branch) = &self.alternate
            && day > branch.intervention.fork
        {
            return &branch.states[day - branch.intervention.fork - 1];
        }
        &self.reference[day]
    }

    pub fn metrics(&self, day: usize, alternate: bool) -> Metrics {
        self.state(day, alternate).metrics
    }

    pub fn state_hash(&self, day: usize, alternate: bool) -> u64 {
        let state = self.state(day, alternate);
        let mut hash = 0xcbf29ce484222325_u64;
        for cell in &state.cells {
            for byte in cell
                .water
                .to_le_bytes()
                .into_iter()
                .chain(cell.vegetation.to_le_bytes())
            {
                hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
            }
        }
        hash
    }

    pub fn write_frame(&self, day: usize, output: &mut Vec<u8>) {
        output.clear();
        let day = day.min(DAYS - 1);
        let fork = self
            .alternate
            .as_ref()
            .map_or(u16::MAX, |branch| branch.intervention.fork as u16);
        output.extend((day as u16).to_le_bytes());
        output.extend(fork.to_le_bytes());
        output.extend((DAYS as u16).to_le_bytes());
        let rain_day = self
            .alternate
            .as_ref()
            .map_or(day, |branch| branch.intervention.rain_day(day));
        for (index, reference) in self.reference[day].cells.iter().enumerate() {
            let alternate = &self.state(day, true).cells[index];
            let weather = Weather::at(day, index);
            let alt_rain = if self.plains[index] {
                Weather::at(rain_day, index).rain
            } else {
                weather.rain
            };
            for value in [
                normalized(reference.water),
                normalized(alternate.water),
                reference.vegetation,
                alternate.vegetation,
                weather.rain,
                alt_rain,
            ] {
                output.extend(value.to_le_bytes());
            }
            output.extend([weather.low as u8, weather.high as u8]);
        }
        for index in 0..DAYS {
            for world in [false, true] {
                let metrics = self.metrics(index, world);
                for value in [metrics.soil, metrics.vegetation, metrics.rain] {
                    output.extend(value.to_le_bytes());
                }
            }
        }
    }
}

impl Default for Experiment {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_covers_all_214_days_and_reaches_the_drought() {
        assert_eq!(&WEATHER[..4], b"WBD1");
        assert_eq!(WEATHER[4..10], [80, 0, 72, 0, 214, 0]);
        let experiment = Experiment::new();
        assert!(experiment.metrics(21, false).soil > experiment.metrics(122, false).soil);
    }

    #[test]
    fn intervention_moves_rain_earlier_and_preserves_window_total() {
        let operation = Intervention {
            fork: 129,
            shift: 14,
        };
        let cell = (0..CELLS).find(|&cell| in_plains(cell)).unwrap();
        let dates = 130..=157;
        let baseline: u32 = dates
            .clone()
            .map(|day| u32::from(Weather::at(day, cell).rain))
            .sum();
        let alternative: u32 = dates
            .map(|day| u32::from(Weather::at(operation.rain_day(day), cell).rain))
            .sum();
        assert_eq!(operation.rain_day(129), 129);
        assert_eq!(operation.rain_day(130), 144);
        assert_eq!(operation.rain_day(143), 157);
        assert_eq!(operation.rain_day(144), 130);
        assert_eq!(operation.rain_day(157), 143);
        assert_eq!(operation.rain_day(158), 158);
        assert_eq!(baseline, alternative);
    }

    #[test]
    fn fork_changes_only_its_area_and_is_repeatable() {
        let mut experiment = Experiment::new();
        let fork = 129;
        let after = 142;
        let base = experiment.state_hash(after, false);
        assert!(!experiment.fork(DAYS - 1, 14));
        assert!(!experiment.fork(fork, usize::MAX));
        assert!(experiment.fork(fork, 14));
        assert_eq!(
            experiment.state_hash(fork, true),
            experiment.state_hash(fork, false)
        );
        assert_eq!(base, experiment.state_hash(after, false));
        let alternate = experiment.state_hash(after, true);
        assert_ne!(base, alternate);
        for index in (0..CELLS).filter(|&cell| !in_plains(cell)) {
            let base_cell = experiment.state(after, false).cells[index];
            let alt_cell = experiment.state(after, true).cells[index];
            assert_eq!(base_cell.water, alt_cell.water);
            assert_eq!(base_cell.vegetation, alt_cell.vegetation);
        }
        experiment.clear();
        assert_eq!(experiment.state_hash(after, true), base);
        assert!(experiment.fork(fork, 14));
        assert_eq!(experiment.state_hash(after, true), alternate);
    }
}

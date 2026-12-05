use crate::{Cell, HEIGHT, SEA_LEVEL, WIDTH};

const RECORD_BYTES: usize = 21;
const HEADER_BYTES: usize = 8;
pub(super) const DATA: &[u8; HEADER_BYTES + WIDTH as usize * HEIGHT as usize * RECORD_BYTES] =
    include_bytes!("../data/earth-v1.bin");

pub(super) const COOLING_TICKS: u16 = 30;
const FIRST_MONTH: usize = 2;
const DAYS_PER_MONTH: u16 = 30;

fn record(position: u16) -> &'static [u8] {
    let start = HEADER_BYTES + usize::from(position) * RECORD_BYTES;
    &DATA[start..start + RECORD_BYTES]
}

pub(super) fn great_plains(position: u16) -> bool {
    // Cell centers in the box bounded by 106°W, 94°W, 32°N, and 49°N.
    (20..=22).contains(&(position % WIDTH)) && (15..=20).contains(&(position / WIDTH))
}

pub(super) fn month(tick: u16) -> usize {
    (FIRST_MONTH + usize::from(tick / DAYS_PER_MONTH)) % 12
}

pub(super) fn normal(position: u16, month: usize) -> i8 {
    record(position)[7 + month] as i8
}

pub(super) fn sampled_fauna(position: u16) -> bool {
    record(position)[20] > 0
}

pub(super) fn fingerprint() -> u64 {
    DATA.iter().fold(0xcbf29ce484222325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
    })
}

pub(super) fn cells() -> Vec<Cell> {
    (0..WIDTH * HEIGHT)
        .map(|position| {
            let sample = record(position);
            let base_temp = normal(position, FIRST_MONTH);
            let habitat = sample[0] >= 20 && base_temp != i8::MIN;
            // Precipitation and lake coverage set a simple food capacity for digital organisms.
            let capacity = if habitat {
                (22 + u16::from(sample[2]) * 2 + u16::from(sample[1])).min(64) as u8
            } else {
                0
            };
            Cell {
                elevation: if habitat { SEA_LEVEL } else { 0 },
                capacity,
                resource: capacity,
                base_temp,
            }
        })
        .collect()
}

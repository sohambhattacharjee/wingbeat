use crate::{Experiment, Scenario, drought, earth};
use std::cell::RefCell;

thread_local! {
    static ENGINE: RefCell<Option<Experiment>> = const { RefCell::new(None) };
    static FRAME: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static DROUGHT: RefCell<Option<drought::Experiment>> = const { RefCell::new(None) };
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_reset(seed: u32, scenario: u32) {
    let scenario = if scenario == 1 {
        Scenario::Earth
    } else {
        Scenario::Procedural
    };
    ENGINE.with_borrow_mut(|engine| *engine = Some(Experiment::with_scenario(seed, scenario)));
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_earth_data() -> *const u8 {
    earth::DATA.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_earth_len() -> usize {
    earth::DATA.len()
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_earth_hash() -> u64 {
    earth::fingerprint()
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_seek(tick: u32) {
    ENGINE.with_borrow_mut(|engine| {
        engine
            .as_mut()
            .unwrap()
            .seek(tick.min(u16::MAX.into()) as u16)
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_fork(cooling: i32) {
    ENGINE.with_borrow_mut(|engine| engine.as_mut().unwrap().fork(cooling.clamp(-16, 0) as i8));
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_clear_fork() {
    ENGINE.with_borrow_mut(|engine| engine.as_mut().unwrap().clear_fork());
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_hash(branch: u32) -> u64 {
    ENGINE.with_borrow(|engine| {
        let engine = engine.as_ref().unwrap();
        if branch == 0 {
            engine.reference().state_hash()
        } else {
            engine.alternate().map_or(0, |world| world.state_hash())
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_frame() -> *const u8 {
    ENGINE.with_borrow(|engine| {
        FRAME.with_borrow_mut(|bytes| {
            engine.as_ref().unwrap().write_frame(bytes);
            bytes.as_ptr()
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_frame_len() -> usize {
    FRAME.with_borrow(Vec::len)
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_drought_reset() {
    DROUGHT.with_borrow_mut(|experiment| *experiment = Some(drought::Experiment::new()));
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_drought_fork(day: usize, shift: usize) -> bool {
    DROUGHT.with_borrow_mut(|experiment| experiment.as_mut().unwrap().fork(day, shift))
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_drought_clear() {
    DROUGHT.with_borrow_mut(|experiment| experiment.as_mut().unwrap().clear());
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_drought_hash(day: usize, alternate: u32) -> u64 {
    DROUGHT.with_borrow(|experiment| {
        experiment
            .as_ref()
            .unwrap()
            .state_hash(day.min(drought::DAYS - 1), alternate != 0)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn wing_drought_frame(day: usize) -> *const u8 {
    DROUGHT.with_borrow(|experiment| {
        FRAME.with_borrow_mut(|bytes| {
            experiment.as_ref().unwrap().write_frame(day, bytes);
            bytes.as_ptr()
        })
    })
}

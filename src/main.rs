use std::process::ExitCode;
use wingbeat::{DEFAULT_SEED, Experiment, MAX_TICK, Scenario, drought};

fn run() -> Result<(), String> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "--drought") {
        return run_drought(&args[1..]);
    }
    let scenario = if args.first().is_some_and(|arg| arg == "--earth") {
        args.remove(0);
        Scenario::Earth
    } else {
        Scenario::Procedural
    };
    if args.len() > 4 || args.len() == 3 {
        return Err(
            "Usage: wingbeat-cli [--earth] [seed] [end_tick] [fork_tick cooling_degrees]".into(),
        );
    }
    let seed = args
        .first()
        .map_or(Ok(DEFAULT_SEED), |seed| seed.parse::<u32>())
        .map_err(|_| "Seed must be an unsigned 32-bit integer.")?;
    let end_tick = args
        .get(1)
        .map_or(Ok(380), |tick| tick.parse::<u16>())
        .ok()
        .filter(|&tick| tick <= MAX_TICK)
        .ok_or("End tick must be between 0 and 5000.")?;
    let mut experiment = Experiment::with_scenario(seed, scenario);
    if let Some(fork) = args.get(2) {
        let point = fork
            .parse::<u16>()
            .ok()
            .filter(|&tick| tick <= end_tick)
            .ok_or("Fork tick must be no later than the end tick.")?;
        let cooling = args[3]
            .parse::<i8>()
            .ok()
            .filter(|temp| (-16..=0).contains(temp))
            .ok_or("Cooling must be between -16 and 0 degrees.")?;
        experiment.seek(point);
        experiment.fork(cooling);
    }
    experiment.seek(end_tick);
    let report = |branch: &str, world: wingbeat::World| {
        let stats = world.stats();
        println!(
            "{branch} {} {:016x} {} {}",
            world.tick,
            world.state_hash(),
            stats.population,
            stats.tolerance_sum
        );
    };
    report("reference", experiment.reference());
    if let Some(alternate) = experiment.alternate() {
        report("alternate", alternate);
    }
    Ok(())
}

fn run_drought(args: &[String]) -> Result<(), String> {
    let parse_day = |arg: &str| {
        arg.parse::<usize>()
            .ok()
            .filter(|&day| day < drought::DAYS)
            .ok_or("Day index must be between 0 and 213 (April 1 to October 31, 2012).")
    };
    let (day, fork) = match args {
        [day] => (parse_day(day)?, None),
        [day, fork, shift] => (
            parse_day(day)?,
            Some((
                parse_day(fork)?,
                shift
                    .parse::<usize>()
                    .map_err(|_| "Shift must be 7, 14, or 21 days.")?,
            )),
        ),
        _ => return Err("Usage: wingbeat-cli --drought day_index [fork_index shift_days]".into()),
    };
    let mut experiment = drought::Experiment::new();
    if let Some((fork_day, shift)) = fork
        && !experiment.fork(fork_day, shift)
    {
        return Err(
            "Use a shift of 7, 14, or 21 days and a fork date with both windows in 2012.".into(),
        );
    }
    let report = |label: &str, alternate: bool| {
        let metrics = experiment.metrics(day, alternate);
        println!(
            "{label} {day} {:016x} {} {} {}",
            experiment.state_hash(day, alternate),
            metrics.soil,
            metrics.vegetation,
            metrics.rain
        );
    };
    report("reference", false);
    if fork.is_some() {
        report("alternate", true);
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

//! Runs one simulated world from the command line and prints its report.
//!
//! ```text
//! cargo run -p mv-sim --release -- --clients 2000 --nodes 2 --area 2000 --seconds 60 --seed 1
//! ```

use std::process::ExitCode;

use mv_sim::{Action, Churn, ClientId, ClientSpec, Movement, NodeHandle, Rng, Sim, SimConfig};

const HELP: &str = "\
mv-sim: many clients and nodes in one process on a simulated network

Usage: mv-sim [options]

World
  --clients N        clients, scattered over the area                    [100]
  --nodes M          nodes; every client connects to all of them         [1]
  --area METRES      side of the square the clients live in              [500]
  --seconds S        simulated time to run                               [60]
  --seed X           seed for everything random, keys included           [1]
  --speed MPS        walking speed; 0 makes everyone stand still         [1.5]
  --still SHARE      share of clients that stand still, 0 to 1           [0.2]
  --rest S           those who walk stand still for this long at every
                     place they reach                                    [0]
  --desktop          poses without tracked hands, as of people at desks
  --warmup S         seconds left out of the measurements at the start   [0]

Network
  --node-latency A-B one-way latency to nodes, ms, per client            [10-60]
  --peer-latency A-B one-way latency between peers, ms, per pair         [10-80]
  --jitter MS        extra delay per datagram, up to                     [10]
  --loss SHARE       share of datagrams lost, 0 to 1                     [0]
  --blocked SHARE    share of pairs that can never connect, 0 to 1       [0]

Trouble
  --churn RATE       each client leaves at this rate per second and
                     comes back 5 to 30 s later                          [0]
  --vanish SHARE     share of leavers that vanish without a word         [0.5]
  --kill-node N@S    kill node N at second S (repeatable)
  --start-node N@S   start a fresh node N at second S (repeatable)

Output
  --profile          also report where the wall-clock time went
  --no-transcript    skip hashing the transcript (a little faster)
  --help             this text
";

struct Options {
    clients: u32,
    nodes: u16,
    area: f32,
    seconds: f64,
    seed: u64,
    speed: f32,
    still: f64,
    rest: f64,
    desktop: bool,
    warmup: f64,
    churn: f64,
    vanish: f64,
    kills: Vec<(u16, f64)>,
    starts: Vec<(u16, f64)>,
    config: SimConfig,
}

fn number<T: std::str::FromStr>(flag: &str, value: Option<String>) -> Result<T, String> {
    let value = value.ok_or_else(|| format!("{flag} needs a value"))?;
    value.parse().map_err(|_| format!("{flag}: cannot read {value:?}"))
}

fn pair<A: std::str::FromStr, B: std::str::FromStr>(
    flag: &str,
    value: Option<String>,
    between: char,
) -> Result<(A, B), String> {
    let value = value.ok_or_else(|| format!("{flag} needs a value"))?;
    let bad = || format!("{flag}: cannot read {value:?}");
    let (first, second) = value.split_once(between).ok_or_else(bad)?;
    Ok((first.parse().map_err(|_| bad())?, second.parse().map_err(|_| bad())?))
}

fn parse() -> Result<Option<Options>, String> {
    let mut options = Options {
        clients: 100,
        nodes: 1,
        area: 500.0,
        seconds: 60.0,
        seed: 1,
        speed: 1.5,
        still: 0.2,
        rest: 0.0,
        desktop: false,
        warmup: 0.0,
        churn: 0.0,
        vanish: 0.5,
        kills: Vec::new(),
        starts: Vec::new(),
        config: SimConfig::default(),
    };
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let flag = flag.as_str();
        match flag {
            "--help" | "-h" => return Ok(None),
            "--clients" => options.clients = number(flag, args.next())?,
            "--nodes" => options.nodes = number(flag, args.next())?,
            "--area" => options.area = number(flag, args.next())?,
            "--seconds" => options.seconds = number(flag, args.next())?,
            "--seed" => options.seed = number(flag, args.next())?,
            "--speed" => options.speed = number(flag, args.next())?,
            "--still" => options.still = number(flag, args.next())?,
            "--rest" => options.rest = number(flag, args.next())?,
            "--desktop" => options.desktop = true,
            "--warmup" => options.warmup = number(flag, args.next())?,
            "--node-latency" => options.config.node_link.latency_ms = pair(flag, args.next(), '-')?,
            "--peer-latency" => options.config.peer_link.latency_ms = pair(flag, args.next(), '-')?,
            "--jitter" => options.config.peer_link.jitter_ms = number(flag, args.next())?,
            "--loss" => options.config.peer_link.loss = number(flag, args.next())?,
            "--blocked" => options.config.peer_link.blocked_fraction = number(flag, args.next())?,
            "--churn" => options.churn = number(flag, args.next())?,
            "--vanish" => options.vanish = number(flag, args.next())?,
            "--kill-node" => options.kills.push(pair(flag, args.next(), '@')?),
            "--start-node" => options.starts.push(pair(flag, args.next(), '@')?),
            "--profile" => options.config.profile = true,
            "--no-transcript" => options.config.transcript = false,
            other => return Err(format!("unknown option {other:?}; try --help")),
        }
    }
    if options.nodes == 0 {
        return Err("--nodes must be at least 1".into());
    }
    for (node, _) in options.kills.iter().chain(&options.starts) {
        if *node >= options.nodes {
            return Err(format!("there is no node {node}"));
        }
    }
    Ok(Some(options))
}

fn main() -> ExitCode {
    let options = match parse() {
        Ok(Some(options)) => options,
        Ok(None) => {
            print!("{HELP}");
            return ExitCode::SUCCESS;
        }
        Err(message) => {
            eprintln!("mv-sim: {message}");
            return ExitCode::FAILURE;
        }
    };

    let mut config = options.config;
    config.seed = options.seed;
    config.key_seed = options.seed;
    // A big run would only fill memory with a list nobody reads.
    config.log_events = false;
    if options.churn > 0.0 {
        config.churn = Some(Churn {
            leave_rate_per_s: options.churn,
            vanish_fraction: options.vanish,
            offline_ms: (5_000, 30_000),
        });
    }

    let mut sim = Sim::new(config);
    for _ in 0..options.nodes {
        sim.add_node();
    }
    // The scatter has its own stream, so the same seed places the same crowd whatever else is set.
    let mut scatter = Rng::new(options.seed, 77);
    let area = options.area;
    for _ in 0..options.clients {
        let position = [scatter.range_f32(0.0, area), 0.0, scatter.range_f32(0.0, area)];
        let walks = options.speed > 0.0 && !scatter.chance(options.still);
        let (min, speed) = ([0.0, 0.0], options.speed);
        let movement = match (walks, (options.rest * 1000.0) as u32) {
            (false, _) => Movement::Still,
            (true, 0) => Movement::RandomWalk { min, size: area, speed },
            (true, rest_ms) => Movement::WalkAndRest { min, size: area, speed, rest_ms },
        };
        let spec = ClientSpec::at(position).moving(movement);
        let _: ClientId = sim.add_client(if options.desktop { spec.at_a_desk() } else { spec });
    }
    for (node, at) in &options.kills {
        sim.schedule((at * 1000.0) as u64, Action::KillNode(NodeHandle(*node)));
    }
    for (node, at) in &options.starts {
        sim.schedule((at * 1000.0) as u64, Action::StartNode(NodeHandle(*node)));
    }

    let end = (options.seconds * 1000.0) as u64;
    let warmup = ((options.warmup * 1000.0) as u64).min(end);
    if warmup > 0 {
        sim.run_until(warmup);
        sim.reset_measurements();
    }
    sim.run_until(end);

    let report = sim.report();
    print!("{report}");
    if report.violations() > 0 { ExitCode::from(2) } else { ExitCode::SUCCESS }
}

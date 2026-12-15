//! The bot's command line: a swarm of headless clients walking around a square.

use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use mv_bot::{BotConfig, BotStats, HostPlan, Movement, NodeAddr, Summary, Swarm, bot_seeds};
use mv_proto::BlockBounds;

const USAGE: &str = "\
mv-bot: headless metaverse clients

USAGE:
    mv-bot validate <dir>    Build and check a block folder as a visitor would; exits with 0 if
                             every entity is ok, 1 if one is not, 2 if the folder does not load
    mv-bot validate --api    Print the contract a blueprint's module is written against
    mv-bot key --seed <n> [--index <n>]
                             Print the key file of a host that is to be the bot of that seed and
                             index, to the nodes and to every peer: two lines, and both are secrets
    mv-bot --node <id>@<url> [--node ...] [--count <n>] [--seed <n>] [--area <metres>] [--center <x,z>]
           [--speed <m/s>] [--seconds <n>] [--stats <seconds>] [--expect-joined <n>]
           [--host <n>] [--block-seconds <n>] [--max-visitors <n>] [--block-dir <path>]
           [--block-box <x,z,width,depth,height>]
           [--rtc-bind <addr:port>] [--rtc-advertise <addr>]

OPTIONS:
    --node <id>@<url>        A node to connect to: its 64 hex digit name, an @, and ws://host:port.
                             Repeat it to connect every bot to several nodes. Give every node of the
                             world: the list decides which node a bot claims its block at, and whose
                             word about a block it takes.
    --count <n>              How many bots to run [default: 1]
    --seed <n>               Decides every bot's identity and path, so a run can be repeated [default: 1]
    --area <metres>          The bots walk inside a square with sides this long [default: 50]
    --center <x,z>           The middle of the square [default: 0,0]
    --speed <m/s>            Walking speed; 0 makes the bots stand [default: 1.4]
    --seconds <n>            Leave and exit after this long; 0 runs until Ctrl-C [default: 0]
    --stats <seconds>        Print a line of counters this often; 0 turns it off [default: 5]
    --expect-joined <n>      Exit with status 1 unless every bot has at least this many peers joined at the end
    --host <n>               The first n bots each host a block: a box claimed around where the bot
                             stands [default: 0]
    --block-seconds <n>     A hosting bot packs its block up after about this long and places it again
                             where it has walked to; 0 keeps it for good [default: 0]
    --max-visitors <n>       The most visitors a hosting bot says it will serve; the node admits no
                             more to its block [default: 16]
    --block-dir <path>      The block folder every hosting bot serves in its block: a scene.json
                             and the files it names. It is read and checked again, as validate
                             checks it, whenever one of them changes, and a folder that cannot be
                             used leaves the last good one in force. Without it the blocks are empty
    --block-box <x,z,width,depth,height>
                             The box every hosting bot claims, in whole metres: the corner with the
                             lowest x and z, how far it runs along x and along z, and how high it
                             stands. It must lie inside one 64 m cell, 2 m from the cell's edges.
                             Two blocks cannot share ground, so this is for one host. Without it
                             a hosting bot claims a small box around where it stands
    --rtc-bind <addr:port>   Where each bot binds the UDP socket for its peer links; port 0 gives each
                             bot a port of its own [default: 127.0.0.1:0]
    --rtc-advertise <addr>   The address peers are told to send to, if it is not the bound one
";

#[derive(Debug)]
struct Args {
    nodes: Vec<NodeAddr>,
    count: u32,
    seed: u64,
    area: f32,
    center: [f32; 2],
    speed: f32,
    seconds: u64,
    stats: u64,
    expect_joined: Option<u64>,
    host: u32,
    block_seconds: u64,
    max_visitors: u16,
    block_dir: Option<PathBuf>,
    block_box: Option<BlockBounds>,
    rtc_bind: SocketAddr,
    rtc_advertise: Option<IpAddr>,
}

/// Reads the command line, given without the program's name. An empty error asks for the usage alone.
fn parse_args(words: impl IntoIterator<Item = String>) -> Result<Args, String> {
    let mut args = Args {
        nodes: Vec::new(),
        count: 1,
        seed: 1,
        area: 50.0,
        center: [0.0, 0.0],
        speed: 1.4,
        seconds: 0,
        stats: 5,
        expect_joined: None,
        host: 0,
        block_seconds: 0,
        max_visitors: HostPlan::default().max_visitors,
        block_dir: None,
        block_box: None,
        rtc_bind: "127.0.0.1:0".parse().unwrap(),
        rtc_advertise: None,
    };
    let mut words = words.into_iter();
    while let Some(flag) = words.next() {
        let mut value = || words.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--node" => args.nodes.push(NodeAddr::parse(&value()?).map_err(|e| format!("--node: {e}"))?),
            "--count" => args.count = value()?.parse().map_err(|e| format!("--count: {e}"))?,
            "--seed" => args.seed = value()?.parse().map_err(|e| format!("--seed: {e}"))?,
            "--area" => args.area = parse_metres(&value()?).ok_or("--area must be a number of metres, 0 or more")?,
            "--center" => args.center = parse_point(&value()?).ok_or("--center is written x,z in metres")?,
            "--speed" => args.speed = parse_metres(&value()?).ok_or("--speed must be a number, 0 or more")?,
            "--seconds" => args.seconds = value()?.parse().map_err(|e| format!("--seconds: {e}"))?,
            "--stats" => args.stats = value()?.parse().map_err(|e| format!("--stats: {e}"))?,
            "--expect-joined" => args.expect_joined = Some(value()?.parse().map_err(|e| format!("{flag}: {e}"))?),
            "--host" => args.host = value()?.parse().map_err(|e| format!("--host: {e}"))?,
            "--block-seconds" => args.block_seconds = value()?.parse().map_err(|e| format!("{flag}: {e}"))?,
            "--max-visitors" => args.max_visitors = value()?.parse().map_err(|e| format!("{flag}: {e}"))?,
            "--block-dir" => args.block_dir = Some(PathBuf::from(value()?)),
            "--block-box" => args.block_box = Some(parse_box(&value()?)?),
            "--rtc-bind" => args.rtc_bind = value()?.parse().map_err(|e| format!("--rtc-bind: {e}"))?,
            "--rtc-advertise" => args.rtc_advertise = Some(value()?.parse().map_err(|e| format!("{flag}: {e}"))?),
            "-h" | "--help" => return Err(String::new()),
            other => return Err(format!("unknown argument {other}")),
        }
    }
    if args.nodes.is_empty() {
        return Err("at least one --node is needed".into());
    }
    if args.nodes.len() > usize::from(u16::MAX) {
        return Err("too many nodes".into());
    }
    Ok(args)
}

/// A distance or speed: a number that is not negative, infinite or missing.
fn parse_metres(text: &str) -> Option<f32> {
    text.parse::<f32>().ok().filter(|value| value.is_finite() && *value >= 0.0)
}

/// A block's box, written `x,z,width,depth,height` in whole metres, if a block may have it.
fn parse_box(text: &str) -> Result<BlockBounds, String> {
    const FORM: &str = "--block-box is written x,z,width,depth,height in whole metres";
    let parts: Vec<&str> = text.split(',').map(str::trim).collect();
    let [x, z, width, depth, height] = parts[..] else { return Err(FORM.into()) };
    let bounds = BlockBounds {
        min: [x.parse().map_err(|_| FORM)?, z.parse().map_err(|_| FORM)?],
        size: [width.parse().map_err(|_| FORM)?, depth.parse().map_err(|_| FORM)?],
        height: height.parse().map_err(|_| FORM)?,
    };
    bounds.check().map_err(|error| format!("--block-box: {error}"))?;
    Ok(bounds)
}

/// What `mv-bot key` says when it is called wrongly.
const KEY_USAGE: &str = "\
USAGE:
    mv-bot key --seed <n> [--index <n>]

Prints the key file of a host that is to be bot <index> of seed <n>: the line `root <64 hex digits>`
and the line `device <64 hex digits>`, the seeds of that bot's root key and of its device key. A host
that is given the file has the bot's identity and the bot's device key. Both lines are secrets.

OPTIONS:
    --seed <n>     The seed of the run the bot is of
    --index <n>    Which bot of the seed [default: 0]
";

/// Reads the words after `mv-bot key` into a seed and an index. An empty error asks for the usage
/// alone.
fn key_args(words: &[String]) -> Result<(u64, u32), String> {
    let (mut seed, mut index) = (None, 0);
    let mut words = words.iter();
    while let Some(flag) = words.next() {
        let mut value = || words.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--seed" => seed = Some(value()?.parse().map_err(|e| format!("--seed: {e}"))?),
            "--index" => index = value()?.parse().map_err(|e| format!("--index: {e}"))?,
            "-h" | "--help" => return Err(String::new()),
            other => return Err(format!("unknown argument {other}")),
        }
    }
    Ok((seed.ok_or("--seed is needed")?, index))
}

/// The command `mv-bot key`, given the words after `key`. It writes a host's key file to `out`,
/// the line `root <64 hex digits>` and the line `device <64 hex digits>`, and never anything else:
/// whatever it has to say besides goes to `err`, so that `out` can be sent straight to the file.
/// Returns the status to exit with: 0, 1 if the file could not be written whole, 2 if the command
/// was called wrongly.
fn key_command(words: &[String], out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    match key_args(words) {
        Ok((seed, index)) => {
            let (root, device) = bot_seeds(seed, index);
            let file = format!("root {}\ndevice {}\n", hex(&root), hex(&device));
            // Half a key file must not pass for a whole one.
            match out.write_all(file.as_bytes()).and_then(|()| out.flush()) {
                Ok(()) => 0,
                Err(error) => {
                    let _ = writeln!(err, "error: the key file could not be written: {error}");
                    1
                }
            }
        }
        Err(message) => {
            if !message.is_empty() {
                let _ = writeln!(err, "error: {message}\n");
            }
            let _ = err.write_all(KEY_USAGE.as_bytes());
            if message.is_empty() { 0 } else { 2 }
        }
    }
}

/// Bytes as lowercase hex digits, two for each.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A point on the ground, written `x,z`.
fn parse_point(text: &str) -> Option<[f32; 2]> {
    let (x, z) = text.split_once(',')?;
    let point = [x.trim().parse::<f32>().ok()?, z.trim().parse::<f32>().ok()?];
    point.iter().all(|part| part.is_finite()).then_some(point)
}

fn main() {
    let words: Vec<String> = std::env::args().skip(1).collect();
    if words.first().is_some_and(|word| word == "validate") {
        let (mut out, mut err) = (std::io::stdout().lock(), std::io::stderr().lock());
        std::process::exit(mv_bot::validate::command(&words[1..], &mut out, &mut err));
    }
    if words.first().is_some_and(|word| word == "key") {
        let (mut out, mut err) = (std::io::stdout().lock(), std::io::stderr().lock());
        std::process::exit(key_command(&words[1..], &mut out, &mut err));
    }
    let args = match parse_args(words) {
        Ok(args) => args,
        Err(message) => {
            if !message.is_empty() {
                eprintln!("error: {message}\n");
            }
            eprint!("{USAGE}");
            std::process::exit(if message.is_empty() { 0 } else { 2 });
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("a tokio runtime starts");
    let status = runtime.block_on(run(args));
    // Bots that vanished or connections still closing must not hold the exit up.
    runtime.shutdown_timeout(Duration::from_secs(1));
    std::process::exit(status);
}

/// The bots the command line asks for, in the order of their indexes. The first `--host` of them host.
fn bot_configs(args: &Args) -> Vec<BotConfig> {
    let movement = Movement::RandomWalk { center: args.center, size: args.area, speed: args.speed };
    let configs = (0..args.count).map(|index| {
        let mut config = BotConfig::new(args.nodes.clone(), args.seed, index);
        config.movement = movement;
        if index < args.host {
            let keep_for = (args.block_seconds > 0).then(|| Duration::from_secs(args.block_seconds));
            config.hosting = Some(HostPlan {
                place: args.block_box,
                keep_for,
                max_visitors: args.max_visitors,
                ..HostPlan::default()
            });
            config.block_dir = args.block_dir.clone();
        }
        config.rtc_bind = args.rtc_bind;
        config.rtc_advertise = args.rtc_advertise;
        config
    });
    configs.collect()
}

async fn run(args: Args) -> i32 {
    let started = Instant::now();
    let cpu_at_start = cpu_seconds();
    let swarm = match Swarm::spawn(bot_configs(&args)).await {
        Ok(swarm) => swarm,
        Err(error) => {
            eprintln!("error: cannot start the bots: {error}");
            return 1;
        }
    };
    println!(
        "mv-bot: {} bots, seed {}, a {} m square around {},{} at {} m/s, {} node(s); started in {:.1} s",
        args.count,
        args.seed,
        args.area,
        args.center[0],
        args.center[1],
        args.speed,
        args.nodes.len(),
        started.elapsed().as_secs_f32()
    );

    let mut ticker = tokio::time::interval(Duration::from_secs(args.stats.max(1)));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    ticker.tick().await;
    let deadline = async {
        match args.seconds {
            0 => std::future::pending().await,
            seconds => tokio::time::sleep(Duration::from_secs(seconds)).await,
        }
    };
    tokio::pin!(deadline);
    let stop = stop_signal();
    tokio::pin!(stop);
    let mut last = (Instant::now(), swarm.summary().total, cpu_seconds());
    loop {
        tokio::select! {
            _ = ticker.tick(), if args.stats > 0 => {
                let (now, summary, cpu) = (Instant::now(), swarm.summary(), cpu_seconds());
                print_line(started.elapsed(), &summary, &last.1, now - last.0, args.nodes.len(), cpu.zip(last.2));
                last = (now, summary.total, cpu);
            }
            () = &mut deadline => break,
            () = &mut stop => break,
        }
    }

    // The check is made before the bots leave: afterwards nobody is joined to anybody.
    let before_leaving = swarm.stats();
    let elapsed = started.elapsed();
    let cpu = cpu_seconds().zip(cpu_at_start).map(|(end, start)| end - start);
    println!("mv-bot: leaving");
    swarm.stop().await;
    print_table(&before_leaving, elapsed, cpu);

    if let Some(expected) = args.expect_joined {
        let short: Vec<_> = before_leaving.iter().enumerate().filter(|(_, bot)| bot.joined_now < expected).collect();
        if !short.is_empty() {
            let (index, worst) = short.iter().min_by_key(|(_, bot)| bot.joined_now).expect("not empty");
            eprintln!(
                "error: {} of {} bots have fewer than {expected} peers joined (bot {index} has {})",
                short.len(),
                before_leaving.len(),
                worst.joined_now
            );
            return 1;
        }
        println!("every bot has at least {expected} peers joined");
    }
    0
}

/// One line of counters. Rates are over the time since the previous line.
fn print_line(
    elapsed: Duration,
    summary: &Summary,
    before: &BotStats,
    since: Duration,
    nodes: usize,
    cpu: Option<(f64, f64)>,
) {
    let total = &summary.total;
    let seconds = since.as_secs_f64().max(0.001);
    let rate = |now: u64, then: u64| now.saturating_sub(then) as f64 / seconds;
    let per_bot = |now: u64, then: u64| rate(now, then) / summary.bots.max(1) as f64;
    let cpu = cpu.map_or(String::new(), |(now, then)| format!(" | cpu {:.0}%", (now - then) / seconds * 100.0));
    println!(
        "{:>5.0}s | nodes ready {}/{} | introduced {} joined {} (per bot {}..{}) | poses/s out {:.0} in {:.0} | \
         B/s per bot out: node {:.0} reliable {:.0} datagram {:.0} | links opened {} failed {} | reconnects {} | \
         blocks hosted {} seen {} refused {} | visits now {} waiting {} started {} refused {} | visitors {} | \
         content: scenes sent {} serving {} B/s per bot out {:.0} in {:.0} | scenes known {} complete {} refused {}{cpu}",
        elapsed.as_secs_f64(),
        total.nodes_ready_now,
        summary.bots * nodes,
        total.introduced_now,
        total.joined_now,
        summary.min.joined_now,
        summary.max.joined_now,
        rate(total.poses_sent, before.poses_sent),
        rate(total.poses_received, before.poses_received),
        per_bot(total.node_bytes_sent, before.node_bytes_sent),
        per_bot(total.reliable_bytes_sent, before.reliable_bytes_sent),
        per_bot(total.datagram_bytes_sent, before.datagram_bytes_sent),
        total.link_opens,
        total.link_failures,
        total.node_reconnects,
        total.hosting_now,
        total.blocks_seen_now,
        total.claims_refused,
        total.visiting_now,
        total.visits_waiting_now,
        total.visits_started,
        total.visits_refused,
        total.visitors_now,
        total.scenes_sent,
        total.serving_now,
        per_bot(total.blob_bytes_sent, before.blob_bytes_sent),
        per_bot(total.blob_bytes_received, before.blob_bytes_received),
        total.scenes_known,
        total.scenes_complete,
        total.scenes_refused,
    );
}

/// The final table: every counter added up, and per bot its mean, smallest and largest.
fn print_table(stats: &[BotStats], elapsed: Duration, cpu: Option<f64>) {
    let summary = Summary::of(stats);
    let bots = summary.bots.max(1) as f64;
    let seconds = elapsed.as_secs_f64().max(0.001);
    println!();
    println!("{} bots after {:.1} s", summary.bots, seconds);
    println!("{:<26} {:>14} {:>12} {:>10} {:>10}", "", "total", "mean/bot", "min/bot", "max/bot");
    let rows = summary.total.fields().into_iter().zip(summary.min.fields()).zip(summary.max.fields());
    for (((name, total), (_, min)), (_, max)) in rows {
        println!("{name:<26} {total:>14} {:>12.1} {min:>10} {max:>10}", total as f64 / bots);
    }
    println!(
        "bytes per second per bot: sent {:.0}, received {:.0}",
        summary.total.bytes_sent() as f64 / seconds / bots,
        summary.total.bytes_received() as f64 / seconds / bots
    );
    if let Some(cpu) = cpu {
        println!(
            "processor time: {cpu:.1} s, {:.0}% of one core on average, {:.2}% per bot",
            cpu / seconds * 100.0,
            cpu / seconds * 100.0 / bots
        );
    }
}

/// Processor time this process has used, user and system, in seconds. Only known on Linux.
fn cpu_seconds() -> Option<f64> {
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    // The second field is the program's name in brackets and may hold spaces; count from its end.
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
    let user: f64 = fields.nth(11)?.parse().ok()?;
    let system: f64 = fields.next()?.parse().ok()?;
    // The kernel reports these in ticks of 1/100 s on every common platform.
    Some((user + system) / 100.0)
}

/// Resolves when the process is asked to stop: Ctrl-C, or the terminate signal a service manager
/// sends.
async fn stop_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use mv_bot::{bot_identity, parse_hex32};
    use mv_proto::mv_identity::RootKey;

    use super::*;

    /// Runs `mv-bot key` with these words after it. Returns its status and what it wrote to standard
    /// output and to standard error.
    fn key(words: &[&str]) -> (i32, String, String) {
        let words: Vec<String> = words.iter().map(|word| word.to_string()).collect();
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let status = key_command(&words, &mut out, &mut err);
        (status, String::from_utf8(out).unwrap(), String::from_utf8(err).unwrap())
    }

    #[test]
    fn the_key_command_prints_the_two_seeds_a_bot_is_made_from_and_nothing_else() {
        for (words, index) in [(&["--seed", "7004"][..], 0), (&["--index", "3", "--seed", "7004"][..], 3)] {
            let (status, out, err) = key(words);
            assert_eq!((status, err.as_str()), (0, ""));
            // Two lines, each a label, one space and 64 lowercase hex digits, and not a byte more.
            let lines: Vec<&str> = out.split('\n').collect();
            let [root, device, ""] = lines[..] else { panic!("not two lines: {} of them", lines.len() - 1) };
            let seed_of = |line: &str, label: &str| {
                let digits = line.strip_prefix(label).expect("the line has its label");
                assert!(digits.bytes().all(|digit| !digit.is_ascii_uppercase()), "the digits are lowercase");
                parse_hex32(digits).expect("64 hex digits")
            };
            let (root, device) = (seed_of(root, "root "), seed_of(device, "device "));

            // A host that makes its identity of the two, as a key file's reader does, is the bot.
            let host = RootKey::from_seed(&root).device(&device, 0);
            let bot = bot_identity(7004, index, 0);
            assert_eq!((host.key.public(), host.id()), (bot.key.public(), bot.id()));
        }
        // Another bot of the seed is another identity and another device.
        assert!(key(&["--seed", "7004"]).1 != key(&["--seed", "7004", "--index", "1"]).1);
    }

    #[test]
    fn a_key_command_called_wrongly_writes_nothing_to_standard_output() {
        for wrong in [&[][..], &["--index", "1"], &["--seed"], &["--seed", "many"], &["--seed", "1", "--count", "2"]] {
            let (status, out, err) = key(wrong);
            assert!(status == 2 && out.is_empty(), "{wrong:?} gave status {status} and {} bytes", out.len());
            assert!(err.starts_with("error: ") && err.ends_with(KEY_USAGE), "{wrong:?} gave {err:?}");
        }
        // Asked for, the usage is no error, and still nothing a key file could be taken from.
        let (status, out, err) = key(&["--help"]);
        assert!(out.is_empty(), "{} bytes", out.len());
        assert_eq!((status, err.as_str()), (0, KEY_USAGE));
    }

    /// The command line `mv-bot --node <a node> <rest>`, read.
    fn parse(rest: &[&str]) -> Result<Args, String> {
        let node = format!("{}@ws://127.0.0.1:7700", "ab".repeat(32));
        parse_args(["--node", node.as_str()].iter().chain(rest).map(|word| word.to_string()))
    }

    #[test]
    fn max_visitors_is_read_and_given_to_every_hosting_bot_and_to_no_other() {
        let args = parse(&["--count", "3", "--host", "2", "--max-visitors", "2"]).unwrap();
        assert_eq!(args.max_visitors, 2);
        let caps: Vec<Option<u16>> =
            bot_configs(&args).iter().map(|config| config.hosting.map(|plan| plan.max_visitors)).collect();
        assert_eq!(caps, [Some(2), Some(2), None]);

        // Nothing and the most the protocol can say are both caps a host may give.
        assert_eq!(parse(&["--max-visitors", "0"]).unwrap().max_visitors, 0);
        assert_eq!(parse(&["--max-visitors", "65535"]).unwrap().max_visitors, u16::MAX);
    }

    #[test]
    fn a_block_box_is_read_and_given_to_the_hosting_bot_and_a_box_no_block_may_have_is_refused() {
        let args = parse(&["--host", "1", "--block-box", "2,-58, 40,56,48"]).unwrap();
        let place = BlockBounds { min: [2, -58], size: [40, 56], height: 48 };
        assert_eq!(bot_configs(&args)[0].hosting.and_then(|plan| plan.place), Some(place));
        assert_eq!(bot_configs(&parse(&["--host", "1"]).unwrap())[0].hosting.and_then(|plan| plan.place), None);

        // Over the edge of a cell, no size, too few numbers, and a number that is not whole.
        for refused in ["-10,2,40,40,10", "2,2,0,10,10", "2,2,10,10", "2.5,2,10,10,10"] {
            assert!(parse(&["--block-box", refused]).is_err(), "{refused} was taken");
        }
    }

    #[test]
    fn without_max_visitors_a_hosting_bot_serves_the_sixteen_the_usage_promises() {
        let args = parse(&["--host", "1"]).unwrap();
        assert_eq!(args.max_visitors, 16);
        assert_eq!(bot_configs(&args)[0].hosting.map(|plan| plan.max_visitors), Some(16));
        assert!(USAGE.contains("more to its block [default: 16]"), "the usage states another default");
    }

    #[test]
    fn a_max_visitors_that_is_not_a_count_a_host_can_claim_is_refused_by_name() {
        for bad in ["many", "-1", "2.5", "65536", ""] {
            let error = parse(&["--max-visitors", bad]).expect_err(bad);
            assert!(error.starts_with("--max-visitors: "), "{bad:?} gave {error:?}");
        }
        assert_eq!(parse(&["--max-visitors"]).unwrap_err(), "--max-visitors needs a value");
    }

    #[test]
    fn the_block_folder_is_given_to_every_hosting_bot_and_to_no_other() {
        let args = parse(&["--count", "3", "--host", "2", "--block-dir", "dev/blocks/sample"]).unwrap();
        let folders: Vec<Option<PathBuf>> = bot_configs(&args).into_iter().map(|config| config.block_dir).collect();
        let sample = Some(PathBuf::from("dev/blocks/sample"));
        assert_eq!(folders, [sample.clone(), sample, None]);

        // Without it nobody serves a folder, and a folder with nobody to host it is served by nobody.
        assert!(bot_configs(&parse(&["--host", "2"]).unwrap()).iter().all(|config| config.block_dir.is_none()));
        assert!(bot_configs(&parse(&["--block-dir", "x"]).unwrap()).iter().all(|config| config.block_dir.is_none()));
        assert_eq!(parse(&["--block-dir"]).unwrap_err(), "--block-dir needs a value");
    }

    #[test]
    fn a_command_line_without_a_node_or_with_an_unknown_word_is_refused() {
        assert_eq!(parse_args(Vec::new()).unwrap_err(), "at least one --node is needed");
        assert_eq!(parse(&["--max-visitor", "2"]).unwrap_err(), "unknown argument --max-visitor");
    }
}

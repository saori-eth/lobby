//! The time a bot gives its state machine.

use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// Unix milliseconds that never go backwards: the wall clock at start plus time elapsed since.
///
/// The wall clock may be set back while a bot runs; a state machine that saw time go backwards
/// would stall its timers until the clock caught up.
pub(crate) struct Clock {
    start_unix_ms: u64,
    start: Instant,
}

impl Clock {
    pub(crate) fn new() -> Self {
        let start_unix_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        Self { start_unix_ms, start: Instant::now() }
    }

    pub(crate) fn now_ms(&self) -> u64 {
        self.start_unix_ms + self.start.elapsed().as_millis() as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_clock_gives_unix_milliseconds_and_does_not_go_backwards() {
        let clock = Clock::new();
        let first = clock.now_ms();
        let second = clock.now_ms();
        // Later than 2020, which rules out a clock counting from the start of the process.
        assert!(first > 1_577_836_800_000);
        assert!(second >= first);
    }
}

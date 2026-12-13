//! Small helpers for summarising measurements.

use std::collections::BTreeMap;

/// The spread of one measurement: across clients, or across samples.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Summary {
    /// How many values there were.
    pub count: u64,
    /// The smallest.
    pub min: f64,
    /// The middle one.
    pub median: f64,
    /// The one 95% of the way up.
    pub p95: f64,
    /// The largest.
    pub max: f64,
    /// The average.
    pub mean: f64,
}

impl Summary {
    /// Summarises `values`. An empty list gives all zeros.
    pub fn of(mut values: Vec<f64>) -> Self {
        if values.is_empty() {
            return Self::default();
        }
        values.sort_unstable_by(f64::total_cmp);
        let at = |share: f64| values[((values.len() - 1) as f64 * share).round() as usize];
        Self {
            count: values.len() as u64,
            min: values[0],
            median: at(0.5),
            p95: at(0.95),
            max: values[values.len() - 1],
            mean: values.iter().sum::<f64>() / values.len() as f64,
        }
    }
}

/// Counts of whole-number values, such as ages in milliseconds. It keeps every distinct value, so
/// its percentiles are exact and it costs little however many samples go in.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Histogram {
    counts: BTreeMap<u64, u64>,
    total: u64,
}

impl Histogram {
    /// Counts one value.
    pub fn add(&mut self, value: u64) {
        *self.counts.entry(value).or_default() += 1;
        self.total += 1;
    }

    /// How many values were counted.
    pub fn len(&self) -> u64 {
        self.total
    }

    /// Whether nothing was counted.
    pub fn is_empty(&self) -> bool {
        self.total == 0
    }

    /// The value `share` of the way up, 0 to 1. Zero if nothing was counted.
    pub fn quantile(&self, share: f64) -> u64 {
        if self.total == 0 {
            return 0;
        }
        let rank = ((self.total - 1) as f64 * share).round() as u64;
        let mut seen = 0;
        for (value, count) in &self.counts {
            seen += count;
            if seen > rank {
                return *value;
            }
        }
        self.counts.last_key_value().map(|(value, _)| *value).unwrap_or(0)
    }

    /// The spread of what was counted.
    pub fn summary(&self) -> Summary {
        if self.total == 0 {
            return Summary::default();
        }
        let sum: f64 = self.counts.iter().map(|(value, count)| *value as f64 * *count as f64).sum();
        Summary {
            count: self.total,
            min: self.quantile(0.0) as f64,
            median: self.quantile(0.5) as f64,
            p95: self.quantile(0.95) as f64,
            max: self.quantile(1.0) as f64,
            mean: sum / self.total as f64,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_summary_names_the_smallest_middle_and_largest() {
        let summary = Summary::of((1..=101).map(f64::from).collect());
        assert_eq!((summary.min, summary.median, summary.p95, summary.max), (1.0, 51.0, 96.0, 101.0));
        assert_eq!(summary.mean, 51.0);
        assert_eq!(Summary::of(vec![]), Summary::default());
    }

    #[test]
    fn a_histogram_agrees_with_a_summary_of_the_same_values() {
        let values: Vec<u64> = (0..1000).map(|n| (n * 7919) % 613).collect();
        let mut histogram = Histogram::default();
        values.iter().for_each(|value| histogram.add(*value));
        let summary = Summary::of(values.iter().map(|value| *value as f64).collect());
        let mine = histogram.summary();
        assert_eq!(
            (mine.count, mine.min, mine.median, mine.p95, mine.max),
            (summary.count, summary.min, summary.median, summary.p95, summary.max)
        );
        assert!((mine.mean - summary.mean).abs() < 1e-9);
        assert_eq!(histogram.len(), 1000);
    }
}

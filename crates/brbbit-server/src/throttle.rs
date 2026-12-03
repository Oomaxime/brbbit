//! How much one address may ask of the server.
//!
//! The server's address is public and whoever runs it pays for what it does,
//! so each source of requests is given an allowance that refills at a steady
//! rate. A client that plays stays far under it; one that floods is told to
//! slow down, at the cost of a lookup.
//!
//! Addresses are kept in memory only for as long as their allowance is not
//! full, which is a few seconds after their last request. They are never
//! written anywhere.

use std::collections::HashMap;
use std::net::IpAddr;

/// How much a source may ask, counted in requests.
#[derive(Debug, Clone, Copy)]
pub struct Allowance {
    /// What a source that has been quiet may ask at once.
    pub burst: u32,
    /// What it earns back each second.
    pub per_second: u32,
    /// How many sources are followed at once. Past it, a source not yet
    /// known is refused: a flood from many addresses must not grow the table
    /// without end.
    pub sources: usize,
}

impl Default for Allowance {
    fn default() -> Self {
        // Each player asks about once a second. Forty at once and four a
        // second leaves room for a few players behind one address.
        Allowance {
            burst: 40,
            per_second: 4,
            sources: 100_000,
        }
    }
}

/// Who a request is counted against: an IPv4 address, or the first half of
/// an IPv6 one. A single subscriber is often handed the whole second half to
/// draw addresses from, and would otherwise be as many sources as it likes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Source(u128);

impl From<IpAddr> for Source {
    fn from(address: IpAddr) -> Self {
        match address.to_canonical() {
            IpAddr::V4(v4) => Source(u128::from(u32::from(v4))),
            IpAddr::V6(v6) => Source(u128::from(v6) >> 64 << 64),
        }
    }
}

struct Bucket {
    /// What is left, in thousandths of a request.
    left: u64,
    /// When it was last counted, in the server's milliseconds.
    at: u64,
}

pub struct Throttle {
    buckets: HashMap<Source, Bucket>,
    allowance: Allowance,
}

impl Default for Throttle {
    fn default() -> Self {
        Throttle::new(Allowance::default())
    }
}

impl Throttle {
    pub fn new(allowance: Allowance) -> Throttle {
        Throttle {
            buckets: HashMap::new(),
            allowance,
        }
    }

    pub fn count(&self) -> usize {
        self.buckets.len()
    }

    fn full(&self) -> u64 {
        u64::from(self.allowance.burst) * 1000
    }

    /// What a bucket holds at `now`, with what it earned since it was counted.
    fn left_at(&self, bucket: &Bucket, now: u64) -> u64 {
        let earned = now
            .saturating_sub(bucket.at)
            .saturating_mul(u64::from(self.allowance.per_second));
        bucket.left.saturating_add(earned).min(self.full())
    }

    /// Whether `source` may make a request that costs `cost`, which is then
    /// taken from its allowance.
    pub fn allow(&mut self, source: Source, cost: u32, now: u64) -> bool {
        let cost = u64::from(cost) * 1000;
        let left = match self.buckets.get(&source) {
            Some(bucket) => self.left_at(bucket, now),
            None if self.buckets.len() >= self.allowance.sources => return false,
            None => self.full(),
        };
        if left < cost {
            return false;
        }
        self.buckets.insert(
            source,
            Bucket {
                left: left - cost,
                at: now,
            },
        );

        true
    }

    /// Forgets the sources whose allowance is full again: they have asked
    /// nothing for a while, and are told apart from no one.
    pub fn sweep(&mut self, now: u64) {
        let full = self.full();
        let per_second = u64::from(self.allowance.per_second);
        self.buckets.retain(|_, bucket| {
            let earned = now.saturating_sub(bucket.at).saturating_mul(per_second);
            bucket.left.saturating_add(earned) < full
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(address: &str) -> Source {
        Source::from(address.parse::<IpAddr>().unwrap())
    }

    fn small() -> Throttle {
        Throttle::new(Allowance {
            burst: 3,
            per_second: 2,
            sources: 2,
        })
    }

    #[test]
    fn a_source_spends_its_allowance_and_earns_it_back() {
        let mut throttle = small();
        let one = source("203.0.113.7");

        assert!(throttle.allow(one, 1, 0));
        assert!(throttle.allow(one, 2, 0));
        assert!(!throttle.allow(one, 1, 0));
        // Half a second earns one request back, and no more than that.
        assert!(throttle.allow(one, 1, 500));
        assert!(!throttle.allow(one, 1, 500));
        // However long it waits, it never holds more than the burst.
        assert!(!throttle.allow(one, 4, 3_600_000));
        assert!(throttle.allow(one, 3, 3_600_000));
    }

    #[test]
    fn what_one_source_spends_is_not_taken_from_another() {
        let mut throttle = small();
        let one = source("203.0.113.7");
        let other = source("203.0.113.8");

        assert!(throttle.allow(one, 3, 0));
        assert!(!throttle.allow(one, 1, 0));
        assert!(throttle.allow(other, 3, 0));
    }

    #[test]
    fn one_subscriber_is_one_source_whatever_address_it_draws() {
        // The same first half: one subscriber's network.
        assert_eq!(
            source("2001:db8:1:2:aaaa::1"),
            source("2001:db8:1:2:bbbb::2")
        );
        assert_ne!(source("2001:db8:1:2::1"), source("2001:db8:1:3::1"));
        // An IPv4 address written the IPv6 way is the same address.
        assert_eq!(source("::ffff:203.0.113.7"), source("203.0.113.7"));
        assert_ne!(source("203.0.113.7"), source("203.0.113.8"));
    }

    #[test]
    fn the_table_does_not_grow_past_its_limit_and_forgets_the_quiet() {
        let mut throttle = small();

        assert!(throttle.allow(source("203.0.113.1"), 1, 0));
        assert!(throttle.allow(source("203.0.113.2"), 1, 0));
        // A third source is refused while two are followed.
        assert!(!throttle.allow(source("203.0.113.3"), 1, 0));
        assert_eq!(throttle.count(), 2);
        // A known one is still served.
        assert!(throttle.allow(source("203.0.113.1"), 1, 0));

        // Once the quiet ones have their allowance back they are forgotten,
        // and there is room for the third.
        throttle.sweep(10_000);
        assert_eq!(throttle.count(), 0);
        assert!(throttle.allow(source("203.0.113.3"), 1, 10_000));
    }
}

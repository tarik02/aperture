use std::time::{Duration, Instant};

use anyhow::{Context, ensure};
use serde_json::json;

use super::qmp::Monitor;

const STEP: u32 = 512;

pub(super) struct Memory {
    pub target: u32,
    pub available: u32,
    pub some: u64,
    pub full: u64,
    base: u32,
    max: u32,
    quiet: u8,
    sample: Option<Instant>,
    changed: Instant,
    pending: Option<u32>,
    automatic: bool,
    pressure: u8,
}

impl Memory {
    pub fn new(max: u32, count: usize) -> anyhow::Result<Self> {
        // Hot-plugged memory is movable. Three 4K contexts can pin more pages
        // than the initial 1 GiB DMA32 zone can supply, even with ample free RAM.
        let base = match (cfg!(windows), count) {
            (true, 3) => 1536,
            (true, _) => 1024,
            _ => 1536,
        };
        let minimum = base + STEP * (count - 1) as u32;
        ensure!(
            max >= minimum && max <= 8192 && max.is_multiple_of(STEP),
            "pool maximum must be a multiple of 512 MiB between {} and 8192",
            minimum.next_multiple_of(STEP)
        );
        Ok(Self {
            target: if cfg!(windows) { base } else { max },
            base,
            max,
            available: 0,
            some: 0,
            full: 0,
            quiet: 0,
            sample: None,
            changed: Instant::now(),
            pending: None,
            automatic: cfg!(windows),
            pressure: 0,
        })
    }

    fn floor(&self, count: usize) -> u32 {
        self.base + STEP * count.saturating_sub(1) as u32
    }

    pub fn layout(&self) -> String {
        if cfg!(windows) && self.max > self.base {
            format!(
                "{}M,slots={},maxmem={}M",
                self.base,
                (self.max - self.base) / STEP,
                self.max
            )
        } else {
            format!("{}M", self.max)
        }
    }

    pub fn can_admit(&self, count: usize) -> bool {
        if !self.automatic && self.target < self.floor(count) {
            return false;
        }
        self.sample.is_none() || self.available >= 320 || (self.automatic && self.target < self.max)
    }

    pub async fn admit(&mut self, monitor: &mut Monitor, count: usize) -> anyhow::Result<()> {
        self.quiet = 0;
        self.pressure = 0;
        if self.automatic
            && (self.target < self.floor(count) || (self.sample.is_some() && self.available < 320))
        {
            self.resize(monitor, true, "admission").await?;
        }
        Ok(())
    }

    pub async fn observe(
        &mut self,
        monitor: &mut Monitor,
        count: usize,
        fields: &[&str],
    ) -> anyhow::Result<()> {
        let [total, available, some, full] = fields else {
            anyhow::bail!("invalid memory telemetry")
        };
        let total = total.parse::<u32>()? / 1024;
        self.available = available.parse::<u32>()? / 1024;
        let previous = self.sample.replace(Instant::now());
        let some = std::mem::replace(&mut self.some, some.parse()?);
        let full = std::mem::replace(&mut self.full, full.parse()?);
        if !self.automatic {
            return Ok(());
        }
        if let Some(minimum) = self.pending {
            if total < minimum {
                if self.changed.elapsed() >= Duration::from_secs(12) {
                    self.disable("guest did not online RAM")?;
                }
                return Ok(());
            }
            self.pending = None;
        }
        let Some(last) = previous else { return Ok(()) };
        let us = last.elapsed().as_micros().max(500_000) as u64;
        let stalled =
            self.some.saturating_sub(some) > us / 10 || self.full.saturating_sub(full) > us / 40;
        let elapsed = self.changed.elapsed().as_secs();
        if stalled && self.available < 512 {
            self.pressure = self.pressure.saturating_add(1);
        } else {
            self.pressure = 0;
        }
        if count > 0 && (self.available < 192 || self.pressure >= 2) {
            self.quiet = 0;
            if elapsed >= 2 {
                self.resize(monitor, true, "pressure").await?;
            }
        } else if !stalled
            && self.available >= STEP + 320
            && self.target >= self.floor(count) + STEP
        {
            self.quiet = self.quiet.saturating_add(1);
            if self.quiet >= 8 && elapsed >= 12 {
                self.resize(monitor, false, "idle").await?;
            }
        } else {
            self.quiet = 0;
        }
        Ok(())
    }

    fn disable(&mut self, reason: &str) -> std::io::Result<()> {
        tracing::warn!("disabling automatic memory changes: {reason}");
        self.automatic = false;
        super::emit(json!({"event":"memory", "memory":self.target, "reason":"disabled"}))
    }

    async fn resize(
        &mut self,
        monitor: &mut Monitor,
        grow: bool,
        reason: &str,
    ) -> anyhow::Result<()> {
        if !self.automatic || (grow && self.target == self.max) {
            return Ok(());
        }
        let next = if grow {
            self.target + STEP
        } else {
            self.target - STEP
        };
        if grow {
            monitor
                .add((next - self.base) / STEP)
                .await
                .context("add RAM")?;
            self.pending = Some(next - 192);
        } else if !matches!(
            monitor.remove((self.target - self.base) / STEP).await,
            Ok(true)
        ) {
            self.disable("unconfirmed guest eject; leaving the backing object in place")?;
            return Ok(());
        }
        self.pressure = 0;
        self.target = next;
        self.changed = Instant::now();
        self.quiet = 0;
        super::emit(json!({"event":"memory", "memory":next, "reason":reason}))?;
        Ok(())
    }
}

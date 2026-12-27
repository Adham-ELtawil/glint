//! Drag preview frames: many small JPEGs across the whole file, so a
//! playhead drag can show the nearest picture at once instead of waiting
//! for the real video to seek. The original file is never modified.

use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde::Serialize;

/// About two frames per second is enough for a drag preview.
pub const MIN_PREVIEW_INTERVAL: f64 = 0.5;
/// Never prepare more than this many frames for one file.
pub const MAX_PREVIEW_FRAMES: usize = 1200;
/// A preview pass that takes longer than this is abandoned (ffmpeg killed).
pub const PREVIEW_TIMEOUT: Duration = Duration::from_secs(120);
/// How many preview sets stay in memory at once, newest kept.
pub const MAX_CACHED_PREVIEW_SETS: usize = 2;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFrames {
    pub frames: Vec<String>,
    pub interval: f64,
}

/// Seconds between preview frames: about 2 fps, capped at 1200 frames.
pub fn preview_interval(duration: f64) -> f64 {
    if !duration.is_finite() || duration <= 0.0 {
        return MIN_PREVIEW_INTERVAL;
    }
    (duration / MAX_PREVIEW_FRAMES as f64).max(MIN_PREVIEW_INTERVAL)
}

/// About how many frames `fps=1/interval` produces over `duration`.
pub fn preview_count(duration: f64, interval: f64) -> usize {
    if !duration.is_finite() || duration <= 0.0 {
        // No trustworthy duration: still cap the set, never explode it.
        return MAX_PREVIEW_FRAMES;
    }
    let interval = if interval.is_finite() && interval > 0.0 {
        interval
    } else {
        preview_interval(duration)
    };
    ((duration / interval).ceil() as usize).clamp(1, MAX_PREVIEW_FRAMES)
}

/// One key-frame-only ffmpeg pass over the whole file at preview size.
pub fn preview_args(path: &Path, duration: f64) -> Vec<String> {
    let interval = preview_interval(duration);
    let mut args: Vec<String> = [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-skip_frame",
        "nokey",
        "-i",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    args.push(path.to_string_lossy().into_owned());
    args.extend(["-map", "0:v:0", "-an", "-sn", "-dn"].map(String::from));
    args.push("-vf".into());
    args.push(format!("fps=1/{interval:.6},scale=320:-2"));
    args.extend(["-q:v", "6", "-f", "image2pipe", "pipe:1"].map(String::from));
    args
}

/// Cache key: the file's identity, like the filmstrip's version check.
pub fn preview_cache_key(path: &Path, size: u64, modified_ms: u64) -> String {
    format!("preview|{}|{size}|{modified_ms}", path.to_string_lossy())
}

/// One in-flight generation, shared by everyone waiting for the same file.
#[derive(Debug)]
pub struct PreviewSlot {
    result: Mutex<Option<Result<PreviewFrames, String>>>,
    ready: Condvar,
}

impl PreviewSlot {
    fn new() -> Self {
        Self {
            result: Mutex::new(None),
            ready: Condvar::new(),
        }
    }

    fn complete(&self, result: Result<PreviewFrames, String>) {
        *self.result.lock().expect("preview slot") = Some(result);
        self.ready.notify_all();
    }

    /// Blocks until the leader finishes this generation.
    pub fn wait(&self) -> Result<PreviewFrames, String> {
        let mut result = self.result.lock().expect("preview slot");
        while result.is_none() {
            result = self.ready.wait(result).expect("preview slot");
        }
        result.clone().expect("preview slot completed")
    }
}

/// What a caller becomes for a cache key: cache hit, leader or follower.
#[derive(Debug)]
pub enum PreviewAcquire {
    Cached(PreviewFrames),
    Leader(Arc<PreviewSlot>),
    Follower(Arc<PreviewSlot>),
}

#[derive(Debug, Default)]
struct PreviewCacheInner {
    entries: HashMap<String, PreviewFrames>,
    order: VecDeque<String>,
    inflight: HashMap<String, Arc<PreviewSlot>>,
}

/// Bounded preview cache plus in-flight sharing, per file version.
#[derive(Debug, Default)]
pub struct PreviewCache {
    inner: Mutex<PreviewCacheInner>,
}

impl PreviewCache {
    pub fn get(&self, key: &str) -> Option<PreviewFrames> {
        let mut inner = self.inner.lock().expect("preview cache");
        let frames = inner.entries.get(key).cloned()?;
        touch(&mut inner.order, key);
        Some(frames)
    }

    /// Registers a generation for `key`, or joins the one already running.
    pub fn begin(&self, key: &str) -> PreviewAcquire {
        let mut inner = self.inner.lock().expect("preview cache");
        if let Some(frames) = inner.entries.get(key).cloned() {
            touch(&mut inner.order, key);
            return PreviewAcquire::Cached(frames);
        }
        if let Some(slot) = inner.inflight.get(key) {
            return PreviewAcquire::Follower(slot.clone());
        }
        let slot = Arc::new(PreviewSlot::new());
        inner.inflight.insert(key.to_string(), slot.clone());
        PreviewAcquire::Leader(slot)
    }

    /// The leader publishes its result: cached on success, then followers wake.
    pub fn finish(
        &self,
        key: &str,
        slot: &Arc<PreviewSlot>,
        result: Result<PreviewFrames, String>,
    ) {
        {
            let mut inner = self.inner.lock().expect("preview cache");
            if let Ok(frames) = &result {
                inner.entries.insert(key.to_string(), frames.clone());
                touch(&mut inner.order, key);
                while inner.entries.len() > MAX_CACHED_PREVIEW_SETS {
                    let Some(oldest) = inner.order.pop_front() else {
                        break;
                    };
                    if oldest != key {
                        inner.entries.remove(&oldest);
                    }
                }
            }
            if inner
                .inflight
                .get(key)
                .is_some_and(|running| Arc::ptr_eq(running, slot))
            {
                inner.inflight.remove(key);
            }
        }
        slot.complete(result);
    }
}

fn touch(order: &mut VecDeque<String>, key: &str) {
    if let Some(at) = order.iter().position(|item| item == key) {
        order.remove(at);
    }
    order.push_back(key.to_string());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interval_is_half_a_second_for_short_videos() {
        assert_eq!(preview_interval(60.0), 0.5);
        assert_eq!(preview_interval(600.0), 0.5);
        assert_eq!(preview_count(60.0, preview_interval(60.0)), 120);
    }

    #[test]
    fn interval_caps_long_videos_at_1200_frames() {
        assert_eq!(preview_interval(3600.0), 3.0);
        assert_eq!(preview_count(3600.0, preview_interval(3600.0)), 1200);
        assert_eq!(preview_interval(7200.0), 6.0);
        assert!(preview_count(7200.0, preview_interval(7200.0)) <= MAX_PREVIEW_FRAMES);
    }

    #[test]
    fn bad_durations_fall_back_to_the_minimum_interval() {
        assert_eq!(preview_interval(0.0), MIN_PREVIEW_INTERVAL);
        assert_eq!(preview_interval(f64::NAN), MIN_PREVIEW_INTERVAL);
        assert_eq!(preview_count(0.0, 0.0), MAX_PREVIEW_FRAMES);
    }

    #[test]
    fn preview_args_use_one_keyframe_only_pass_at_320_wide() {
        let args = preview_args(Path::new("/v/a.mp4"), 60.0);
        let line = args.join(" ");
        assert!(line.contains("-skip_frame nokey -i /v/a.mp4"));
        assert!(line.contains("-map 0:v:0 -an -sn -dn"));
        assert!(line.contains("fps=1/0.500000,scale=320:-2"));
        assert!(line.ends_with("-q:v 6 -f image2pipe pipe:1"));
        assert!(!line.contains("-ss"));
        let long = preview_args(Path::new("/v/a.mp4"), 3600.0).join(" ");
        assert!(long.contains("fps=1/3.000000,scale=320:-2"));
    }

    #[test]
    fn cache_key_tracks_the_file_version() {
        let base = preview_cache_key(Path::new("/v/a.mp4"), 10, 5);
        assert_eq!(base, preview_cache_key(Path::new("/v/a.mp4"), 10, 5));
        assert_ne!(base, preview_cache_key(Path::new("/v/a.mp4"), 11, 5));
        assert_ne!(base, preview_cache_key(Path::new("/v/a.mp4"), 10, 6));
        assert_ne!(base, preview_cache_key(Path::new("/v/b.mp4"), 10, 5));
    }

    #[test]
    fn cache_keeps_at_most_two_sets() {
        let cache = PreviewCache::default();
        for (key, marker) in [("a", "a"), ("b", "b"), ("c", "c")] {
            let slot = match cache.begin(key) {
                PreviewAcquire::Leader(slot) => slot,
                other => panic!("expected leader, got {other:?}"),
            };
            cache.finish(
                key,
                &slot,
                Ok(PreviewFrames {
                    frames: vec![marker.to_string()],
                    interval: 0.5,
                }),
            );
        }
        assert!(cache.get("a").is_none());
        assert_eq!(cache.get("b").unwrap().frames, vec!["b"]);
        assert_eq!(cache.get("c").unwrap().frames, vec!["c"]);
    }

    #[test]
    fn a_second_caller_follows_the_running_generation() {
        let cache = PreviewCache::default();
        let leader = match cache.begin("a") {
            PreviewAcquire::Leader(slot) => slot,
            other => panic!("expected leader, got {other:?}"),
        };
        let follower = match cache.begin("a") {
            PreviewAcquire::Follower(slot) => slot,
            other => panic!("expected follower, got {other:?}"),
        };
        assert!(Arc::ptr_eq(&leader, &follower));
        let frames = PreviewFrames {
            frames: vec!["x".to_string()],
            interval: 0.5,
        };
        cache.finish("a", &leader, Ok(frames.clone()));
        assert_eq!(follower.wait(), Ok(frames.clone()));
        assert_eq!(cache.get("a"), Some(frames));
        // A later caller is a plain cache hit, not a new generation.
        assert!(matches!(cache.begin("a"), PreviewAcquire::Cached(_)));
    }
}

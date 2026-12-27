//! Joins per-segment fragmented MP4 files without ffmpeg's concat tools.
//!
//! Each segment is written by ffmpeg with
//! `-movflags frag_keyframe+empty_moov+default_base_moof`, so every file is
//! an init segment (`ftyp` + `moov`) followed by `moof` + `mdat` fragments.
//! The join keeps the first file's init, appends every fragment in order,
//! rewrites each `tfdt` (baseMediaDecodeTime) so timestamps continue where
//! the previous segment ended (per track), and renumbers `mfhd` sequences.
//! Composition offsets that leave a frozen gap at a cut are pulled earlier
//! so presentation stays continuous; decode order and media bytes are never
//! touched, so the result always decodes cleanly.

use std::collections::HashMap;

#[derive(Debug, Clone, Copy)]
struct Span {
    kind: [u8; 4],
    start: usize,
    end: usize,
    payload: usize,
}

fn u32be(data: &[u8], at: usize) -> Option<u32> {
    data.get(at..at + 4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

fn u64be(data: &[u8], at: usize) -> Option<u64> {
    data.get(at..at + 8)
        .map(|b| u64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
}

fn read_boxes(data: &[u8], start: usize, end: usize) -> Result<Vec<Span>, String> {
    let mut out = Vec::new();
    let mut at = start;
    while at < end {
        let size32 = u32be(data, at).ok_or_else(|| "That clip is not valid MP4.".to_string())?;
        let kind: [u8; 4] = data
            .get(at + 4..at + 8)
            .ok_or_else(|| "That clip is not valid MP4.".to_string())?
            .try_into()
            .map_err(|_| "That clip is not valid MP4.".to_string())?;
        let (box_end, payload) = if size32 == 1 {
            let large =
                u64be(data, at + 8).ok_or_else(|| "That clip is not valid MP4.".to_string())?;
            let large =
                usize::try_from(large).map_err(|_| "That clip is not valid MP4.".to_string())?;
            if large < 16 {
                return Err("That clip is not valid MP4.".into());
            }
            (
                at.checked_add(large)
                    .ok_or_else(|| "That clip is not valid MP4.".to_string())?,
                at + 16,
            )
        } else if size32 == 0 {
            (end, at + 8)
        } else {
            if size32 < 8 {
                return Err("That clip is not valid MP4.".into());
            }
            (
                at.checked_add(size32 as usize)
                    .ok_or_else(|| "That clip is not valid MP4.".to_string())?,
                at + 8,
            )
        };
        if box_end > end || box_end <= at {
            return Err("That clip is not valid MP4.".into());
        }
        let payload = if &kind == b"uuid" {
            payload + 16
        } else {
            payload
        };
        out.push(Span {
            kind,
            start: at,
            end: box_end,
            payload,
        });
        at = box_end;
    }
    Ok(out)
}

fn children(data: &[u8], parent: &Span) -> Result<Vec<Span>, String> {
    read_boxes(data, parent.payload, parent.end)
}

fn full_version(data: &[u8], payload: usize) -> Option<u8> {
    data.get(payload).copied()
}

fn tkhd_id(data: &[u8], payload: usize, end: usize) -> Option<u32> {
    let version = full_version(data, payload)?;
    let at = if version == 1 {
        payload + 20
    } else {
        payload + 12
    };
    if at + 4 > end {
        return None;
    }
    u32be(data, at)
}

fn mdhd_timescale(data: &[u8], payload: usize, end: usize) -> Option<u32> {
    let version = full_version(data, payload)?;
    let at = if version == 1 {
        payload + 20
    } else {
        payload + 12
    };
    if at + 4 > end {
        return None;
    }
    u32be(data, at)
}

fn track_timescales(init: &[u8]) -> Result<HashMap<u32, u64>, String> {
    let mut scales = HashMap::new();
    let tops = read_boxes(init, 0, init.len())?;
    let moov = tops
        .iter()
        .find(|b| &b.kind == b"moov")
        .ok_or_else(|| "That clip is not valid MP4.".to_string())?;
    for trak in children(init, moov)?.iter().filter(|b| &b.kind == b"trak") {
        let mut id: Option<u32> = None;
        let mut scale: Option<u32> = None;
        for child in children(init, trak)? {
            if &child.kind == b"tkhd" {
                id = tkhd_id(init, child.payload, child.end);
            } else if &child.kind == b"mdia" {
                for mdia_child in children(init, &child)? {
                    if &mdia_child.kind == b"mdhd" {
                        scale = mdhd_timescale(init, mdia_child.payload, mdia_child.end);
                    }
                }
            }
        }
        if let (Some(id), Some(scale)) = (id, scale) {
            scales.insert(id, u64::from(scale.max(1)));
        }
    }
    if scales.is_empty() {
        return Err("That clip has no playable tracks.".into());
    }
    Ok(scales)
}

fn trex_defaults(init: &[u8]) -> HashMap<u32, (u64, u64)> {
    let mut out = HashMap::new();
    let Ok(tops) = read_boxes(init, 0, init.len()) else {
        return out;
    };
    let Some(moov) = tops.iter().find(|b| &b.kind == b"moov") else {
        return out;
    };
    let Ok(kids) = children(init, moov) else {
        return out;
    };
    for mvex in kids.iter().filter(|b| &b.kind == b"mvex") {
        let Ok(trexs) = children(init, mvex) else {
            continue;
        };
        for trex in trexs.iter().filter(|b| &b.kind == b"trex") {
            let payload = trex.payload;
            let id = u32be(init, payload + 4).unwrap_or(0);
            let duration = u32be(init, payload + 12).unwrap_or(0);
            let size = u32be(init, payload + 16).unwrap_or(0);
            if id != 0 && (duration != 0 || size != 0) {
                out.insert(id, (u64::from(duration), u64::from(size)));
            }
        }
    }
    out
}

/// One sample in decode order.
#[derive(Clone, Copy)]
struct Sample {
    decode_abs: u64,
    duration: u64,
    cts: i64,
    has_cts: bool,
}

/// Entry size and CTS word offset for one `trun` sample entry.
/// Order inside an entry is duration, size, flags, CTS.
fn trun_layout(flags: u32) -> (usize, Option<usize>) {
    let mut entry = 0usize;
    if flags & 0x0000_0100 != 0 {
        entry += 4;
    }
    if flags & 0x0000_0200 != 0 {
        entry += 4;
    }
    if flags & 0x0000_0400 != 0 {
        entry += 4;
    }
    let cts = if flags & 0x0000_0800 != 0 {
        let off = entry;
        entry += 4;
        Some(off)
    } else {
        None
    };
    (entry, cts)
}

fn collect_samples(
    data: &[u8],
    trex: &HashMap<u32, (u64, u64)>,
) -> Result<HashMap<u32, Vec<Sample>>, String> {
    let mut out: HashMap<u32, Vec<Sample>> = HashMap::new();
    let tops = read_boxes(data, 0, data.len())?;
    for top in tops.iter().filter(|b| &b.kind == b"moof") {
        for traf in children(data, top)?
            .into_iter()
            .filter(|b| &b.kind == b"traf")
        {
            let kids = children(data, &traf)?;
            let mut track_id: Option<u32> = None;
            let mut tfhd_default: Option<u64> = None;
            let mut tfdt_base: u64 = 0;
            let mut tfdt_found = false;
            for k in &kids {
                match &k.kind {
                    b"tfhd" => {
                        let payload = k.payload;
                        let flags = u32be(data, payload).unwrap_or(0) & 0x00ff_ffff;
                        track_id = u32be(data, payload + 4);
                        let mut at = payload + 8;
                        if flags & 0x0000_0001 != 0 {
                            at += 8;
                        }
                        if flags & 0x0000_0002 != 0 {
                            at += 4;
                        }
                        if flags & 0x0000_0008 != 0 {
                            tfhd_default = u32be(data, at).map(u64::from);
                        }
                    }
                    b"tfdt" => {
                        let version = full_version(data, k.payload).unwrap_or(0);
                        tfdt_base = if version == 1 {
                            u64be(data, k.payload + 4)
                                .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                        } else {
                            u64::from(
                                u32be(data, k.payload + 4)
                                    .ok_or_else(|| "That clip is not valid MP4.".to_string())?,
                            )
                        };
                        tfdt_found = true;
                    }
                    _ => {}
                }
            }
            let track_id = track_id.ok_or_else(|| "That clip is not valid MP4.".to_string())?;
            if !tfdt_found {
                continue;
            }
            let trex_def = trex.get(&track_id).copied().unwrap_or((0, 0));
            let default_duration = tfhd_default.or(Some(trex_def.0)).unwrap_or(0);
            let mut cursor = tfdt_base;
            let slot = out.entry(track_id).or_default();
            for trun in kids.iter().filter(|b| &b.kind == b"trun") {
                let payload = trun.payload;
                let flags = u32be(data, payload)
                    .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                    & 0x00ff_ffff;
                let count = u32be(data, payload + 4)
                    .ok_or_else(|| "That clip is not valid MP4.".to_string())?;
                let mut at = payload + 8;
                if flags & 0x0000_0001 != 0 {
                    at += 4;
                }
                if flags & 0x0000_0004 != 0 {
                    at += 4;
                }
                let has_dur = flags & 0x0000_0100 != 0;
                let (entry, cts_off) = trun_layout(flags);
                for i in 0..count {
                    let s_at = at + (i as usize) * entry;
                    if s_at + entry > trun.end {
                        return Err("That clip is not valid MP4.".into());
                    }
                    let dur = if has_dur {
                        u64::from(
                            u32be(data, s_at)
                                .ok_or_else(|| "That clip is not valid MP4.".to_string())?,
                        )
                    } else {
                        default_duration
                    };
                    let (cts, has_cts) = match cts_off {
                        Some(o) => (
                            u32be(data, s_at + o)
                                .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                                as i32 as i64,
                            true,
                        ),
                        None => (0, false),
                    };
                    slot.push(Sample {
                        decode_abs: cursor,
                        duration: dur,
                        cts,
                        has_cts,
                    });
                    cursor = cursor.saturating_add(dur);
                }
            }
        }
    }
    Ok(out)
}

/// Pulls the presentation suffix after every gap wider than `limit` earlier
/// so the gap closes to one frame duration. Stream-copy cuts land mid-GOP,
/// which can leave a frozen tail gap at the end of a piece; pulling the few
/// dangling tail samples earlier hides the cut without touching decode order.
/// The final gap stays when `close_last_gap` is false (the harmless tail at
/// the end of the playback). Returns `None` when a pulled sample has no CTS
/// word to edit.
fn retime_track(samples: &[Sample], limit: i64, close_last_gap: bool) -> Option<Vec<i64>> {
    let mut order: Vec<usize> = (0..samples.len()).collect();
    order.sort_by_key(|&i| (samples[i].decode_abs as i64).saturating_add(samples[i].cts));
    let mut pull_of = vec![0i64; samples.len()];
    let mut acc = 0i64;
    for (k, window) in order.windows(2).enumerate() {
        pull_of[window[0]] = acc;
        let prev = &samples[window[0]];
        let next = &samples[window[1]];
        let gap = (next.decode_abs as i64)
            .saturating_add(next.cts)
            .saturating_sub((prev.decode_abs as i64).saturating_add(prev.cts));
        if gap > limit && (close_last_gap || k + 1 < order.len() - 1) {
            let shift = gap.saturating_sub(prev.duration as i64).max(0);
            acc = acc.saturating_add(shift);
        }
    }
    if let Some(last) = order.last() {
        pull_of[*last] = acc;
    }
    let mut out = Vec::with_capacity(samples.len());
    for (sample, pull) in samples.iter().zip(pull_of.iter()) {
        if *pull != 0 && !sample.has_cts {
            return None;
        }
        out.push(sample.cts.saturating_sub(*pull));
    }
    Some(out)
}

struct TrackInfo {
    first_base: u64,
    total: u64,
    earliest: i64,
    latest: i64,
}

#[allow(clippy::type_complexity)]
fn summarize(
    data: &[u8],
    trex: &HashMap<u32, (u64, u64)>,
    scales: &HashMap<u32, u64>,
    close_tail: bool,
) -> Result<
    (
        HashMap<u32, TrackInfo>,
        HashMap<u32, Vec<i64>>,
        HashMap<u32, usize>,
    ),
    String,
> {
    let samples = collect_samples(data, trex)?;
    // Reference picture length for trimming padding: the longest decode
    // run of a track with composition offsets (video), in seconds.
    let mut ref_sec = 0.0f64;
    for (track, list) in &samples {
        if !list.iter().any(|s| s.has_cts) {
            continue;
        }
        let ts = scales.get(track).copied().unwrap_or(0) as f64;
        if ts <= 0.0 || list.is_empty() {
            continue;
        }
        let first = list.first().map(|s| s.decode_abs).unwrap_or(0);
        let end = list
            .iter()
            .map(|s| s.decode_abs.saturating_add(s.duration))
            .max()
            .unwrap_or(first);
        let secs = (end.saturating_sub(first) as f64) / ts;
        if secs > ref_sec {
            ref_sec = secs;
        }
    }
    let mut infos = HashMap::new();
    let mut timing: HashMap<u32, Vec<i64>> = HashMap::new();
    let mut kept: HashMap<u32, usize> = HashMap::new();
    for (track, list) in &samples {
        let fd = list.iter().map(|s| s.duration).min().unwrap_or(0);
        let original: Vec<i64> = list.iter().map(|s| s.cts).collect();
        let mut new_cts = if list.len() < 2 || fd == 0 {
            original.clone()
        } else {
            let eps = scales
                .get(track)
                .map(|ts| (ts.saturating_mul(5) / 1000).max(1) as i64)
                .unwrap_or((fd / 8).max(1) as i64);
            let limit = (fd as i64).saturating_mul(5) / 2 + eps;
            retime_track(list, limit, close_tail).unwrap_or(original.clone())
        };
        // Encoder padding past the picture end (tracks without composition
        // offsets, i.e. audio) accumulates at every join; drop the trailing
        // samples past the picture length on every piece but the last. Media
        // bytes stay in place, only the trailing `trun` entries go away, so
        // kept samples and their offsets never move.
        let mut keep_n = list.len();
        if close_tail && ref_sec > 0.0 && !list.iter().any(|s| s.has_cts) {
            let ts = scales.get(track).copied().unwrap_or(0) as f64;
            if ts > 0.0 {
                let first = list.first().map(|s| s.decode_abs).unwrap_or(0);
                let mut n = 0usize;
                for sample in list.iter() {
                    let start = (sample.decode_abs.saturating_sub(first) as f64) / ts;
                    if start < ref_sec {
                        n += 1;
                    } else {
                        break;
                    }
                }
                // Samples are in decode order; only a trailing run can fall
                // past the picture end, so the leading run is the kept set.
                if n < keep_n {
                    keep_n = n.max(1);
                }
            }
        }
        new_cts.truncate(keep_n);
        kept.insert(*track, keep_n);
        let first = list.first().map(|s| s.decode_abs).unwrap_or(0);
        let mut end = first;
        let mut earliest = i64::MAX;
        let mut latest = i64::MIN;
        for (s, cts) in list.iter().zip(new_cts.iter()) {
            let de = s.decode_abs.saturating_add(s.duration);
            if de > end {
                end = de;
            }
            let start = (s.decode_abs as i64).saturating_add(*cts);
            if start < earliest {
                earliest = start;
            }
            let finish = start.saturating_add(s.duration as i64);
            if finish > latest {
                latest = finish;
            }
        }
        if earliest == i64::MAX {
            earliest = first as i64;
        }
        if latest == i64::MIN {
            latest = first as i64;
        }
        infos.insert(
            *track,
            TrackInfo {
                first_base: first,
                total: end.saturating_sub(first),
                earliest: earliest.saturating_sub(first as i64),
                latest: latest.saturating_sub(first as i64),
            },
        );
        timing.insert(*track, new_cts);
    }
    // Infos cover the kept samples only; dropped padding never advances the
    // joined-timeline clocks.
    // (recomputed below from truncated lists)
    Ok((infos, timing, kept))
}

/// Joins fragmented MP4 segments (same track layout) into one fragmented MP4.
pub fn join_fragmented(segments: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    if segments.is_empty() {
        return Err("Nothing to join.".into());
    }
    if segments.len() == 1 {
        return Ok(segments[0].clone());
    }
    let first = &segments[0];
    let tops = read_boxes(first, 0, first.len())?;
    let mut out: Vec<u8> = Vec::new();
    let mut has_moov = false;
    for b in &tops {
        if &b.kind == b"ftyp" || &b.kind == b"moov" {
            out.extend_from_slice(&first[b.start..b.end]);
            if &b.kind == b"moov" {
                has_moov = true;
            }
        }
        if &b.kind == b"moof" || &b.kind == b"mdat" {
            break;
        }
    }
    if !has_moov {
        return Err("That clip is not valid MP4.".into());
    }
    let trex = trex_defaults(first);
    let scales = track_timescales(first)?;
    let mut sequence: u32 = 1;
    let mut decode_next: HashMap<u32, u64> = HashMap::new();
    let mut pres_next: HashMap<u32, i64> = HashMap::new();
    let last = segments.len() - 1;
    for (seg_idx, segment) in segments.iter().enumerate() {
        let (infos, timing, kept) = summarize(segment, &trex, &scales, seg_idx != last)?;
        let mut shifts: HashMap<u32, i64> = HashMap::new();
        for (track, info) in &infos {
            let dc = decode_next.get(track).copied().unwrap_or(0) as i64;
            let mut required = dc;
            if let Some(pc) = pres_next.get(track).copied() {
                required = required.max(pc.saturating_sub(info.earliest));
            }
            required = required.max(0);
            shifts.insert(*track, required.saturating_sub(info.first_base as i64));
        }
        let tops = read_boxes(segment, 0, segment.len())?;
        let mut cursors: HashMap<u32, usize> = HashMap::new();
        let mut remaining: HashMap<u32, usize> = kept.clone();
        for top in &tops {
            if &top.kind == b"mdat" {
                out.extend_from_slice(&segment[top.start..top.end]);
                continue;
            }
            if &top.kind != b"moof" {
                continue;
            }
            // First pass: how many samples of each `trun` survive, and by how
            // much this `moof` shrinks when trailing padding entries go away.
            // Only trailing samples are ever dropped, so kept media bytes and
            // their offsets never move; every `data_offset` in the shrunken
            // `moof` simply decreases by the shrink.
            let mut peek: HashMap<u32, usize> = remaining.clone();
            let mut shrink: i64 = 0;
            for child in children(segment, top)? {
                if &child.kind != b"traf" {
                    continue;
                }
                for trun in children(segment, &child)?
                    .iter()
                    .filter(|b| &b.kind == b"trun")
                {
                    let payload = trun.payload;
                    let flags = u32be(segment, payload)
                        .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                        & 0x00ff_ffff;
                    let count = u32be(segment, payload + 4)
                        .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                        as usize;
                    let (entry, _) = trun_layout(flags);
                    let tid = children(segment, &child)?
                        .iter()
                        .find(|b| &b.kind == b"tfhd")
                        .and_then(|tfhd| u32be(segment, tfhd.payload + 4))
                        .ok_or_else(|| "That clip is not valid MP4.".to_string())?;
                    let left = peek.get(&tid).copied().unwrap_or(count);
                    let write_n = count.min(left);
                    peek.insert(tid, left.saturating_sub(write_n));
                    shrink += ((count - write_n) * entry) as i64;
                }
            }
            // Second pass: rebuild the `moof` with patched sequence numbers,
            // shifted decode bases, retimed composition offsets and truncated
            // padding tails.
            let mut moof_kids: Vec<u8> = Vec::new();
            for child in children(segment, top)? {
                match &child.kind {
                    b"mfhd" => {
                        let mut payload = segment[child.payload..child.end].to_vec();
                        if payload.len() >= 8 {
                            payload[4..8].copy_from_slice(&sequence.to_be_bytes());
                        }
                        moof_kids.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
                        moof_kids.extend_from_slice(b"mfhd");
                        moof_kids.extend_from_slice(&payload);
                    }
                    b"traf" => {
                        let kids = children(segment, &child)?;
                        let tid = kids
                            .iter()
                            .find(|b| &b.kind == b"tfhd")
                            .and_then(|tfhd| u32be(segment, tfhd.payload + 4))
                            .ok_or_else(|| "That clip is not valid MP4.".to_string())?;
                        let shift = shifts.get(&tid).copied().unwrap_or(0);
                        let mut traf_kids: Vec<u8> = Vec::new();
                        for k in &kids {
                            match &k.kind {
                                b"tfhd" => {
                                    traf_kids.extend_from_slice(&segment[k.start..k.end]);
                                }
                                b"tfdt" => {
                                    let ver = full_version(segment, k.payload).unwrap_or(0);
                                    let base = if ver == 1 {
                                        u64be(segment, k.payload + 4).unwrap_or(0)
                                    } else {
                                        u64::from(u32be(segment, k.payload + 4).unwrap_or(0))
                                    };
                                    let nv = (base as i64).saturating_add(shift).max(0) as u64;
                                    let mut payload = segment[k.payload..k.end].to_vec();
                                    if ver == 1 {
                                        if payload.len() >= 12 {
                                            payload[4..12].copy_from_slice(&nv.to_be_bytes());
                                        }
                                    } else if payload.len() >= 8 {
                                        payload[4..8].copy_from_slice(
                                            &u32::try_from(nv).unwrap_or(u32::MAX).to_be_bytes(),
                                        );
                                    }
                                    traf_kids.extend_from_slice(
                                        &((8 + payload.len()) as u32).to_be_bytes(),
                                    );
                                    traf_kids.extend_from_slice(b"tfdt");
                                    traf_kids.extend_from_slice(&payload);
                                }
                                b"trun" => {
                                    let payload = k.payload;
                                    let version = full_version(segment, payload)
                                        .ok_or_else(|| "That clip is not valid MP4.".to_string())?;
                                    let flags = u32be(segment, payload)
                                        .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                                        & 0x00ff_ffff;
                                    let count = u32be(segment, payload + 4)
                                        .ok_or_else(|| "That clip is not valid MP4.".to_string())?
                                        as usize;
                                    let mut at = payload + 8;
                                    let has_data_offset = flags & 0x0000_0001 != 0;
                                    let old_offset = if has_data_offset {
                                        let v = u32be(segment, at).ok_or_else(|| {
                                            "That clip is not valid MP4.".to_string()
                                        })? as i32;
                                        at += 4;
                                        v
                                    } else {
                                        0
                                    };
                                    let first_flags = if flags & 0x0000_0004 != 0 {
                                        let bytes = segment[at..at + 4].to_vec();
                                        at += 4;
                                        Some(bytes)
                                    } else {
                                        None
                                    };
                                    let (entry, cts_off) = trun_layout(flags);
                                    let left = remaining.get(&tid).copied().unwrap_or(count);
                                    let write_n = count.min(left);
                                    remaining.insert(tid, left.saturating_sub(write_n));
                                    let cursor = cursors.entry(tid).or_insert(0);
                                    let list = timing.get(&tid).cloned().unwrap_or_default();
                                    let mut entries: Vec<u8> = Vec::new();
                                    let mut bump = version == 0;
                                    for i in 0..write_n {
                                        let s_at = at + i * entry;
                                        let mut bytes = segment[s_at..s_at + entry].to_vec();
                                        if let Some(off) = cts_off {
                                            let new_cts =
                                                list.get(*cursor + i).copied().unwrap_or(0);
                                            let old =
                                                u32be(segment, s_at + off).ok_or_else(|| {
                                                    "That clip is not valid MP4.".to_string()
                                                })?
                                                    as i32
                                                    as i64;
                                            if new_cts != old {
                                                if new_cts < 0 {
                                                    bump = true;
                                                }
                                                let bits = i32::try_from(new_cts)
                                                    .map(|v| v as u32)
                                                    .map_err(|_| {
                                                        "That clip is not valid MP4.".to_string()
                                                    })?;
                                                bytes[off..off + 4]
                                                    .copy_from_slice(&bits.to_be_bytes());
                                            }
                                        }
                                        entries.extend_from_slice(&bytes);
                                    }
                                    // Dropped entries are always trailing, so
                                    // the cursor only advances past kept ones.
                                    // Unkept tail samples of this `trun` stay
                                    // unreferenced in `mdat`.
                                    *cursor += write_n;
                                    // Skip the dropped tail entries.
                                    let _ = (count, at);
                                    let mut new_version = version;
                                    if bump {
                                        let any_neg = (0..write_n).any(|i| {
                                            cts_off.is_some()
                                                && list
                                                    .get(*cursor - write_n + i)
                                                    .copied()
                                                    .unwrap_or(0)
                                                    < 0
                                        });
                                        if version == 0 && any_neg {
                                            new_version = 1;
                                        }
                                    }
                                    let mut trun_payload: Vec<u8> = vec![
                                        new_version,
                                        ((flags >> 16) & 0xff) as u8,
                                        ((flags >> 8) & 0xff) as u8,
                                        (flags & 0xff) as u8,
                                    ];
                                    trun_payload.extend_from_slice(&(write_n as u32).to_be_bytes());
                                    if has_data_offset {
                                        let nv = (old_offset as i64).saturating_sub(shrink) as i32;
                                        trun_payload.extend_from_slice(&(nv as u32).to_be_bytes());
                                    }
                                    if let Some(ff) = first_flags {
                                        trun_payload.extend_from_slice(&ff);
                                    }
                                    trun_payload.extend_from_slice(&entries);
                                    traf_kids.extend_from_slice(
                                        &((8 + trun_payload.len()) as u32).to_be_bytes(),
                                    );
                                    traf_kids.extend_from_slice(b"trun");
                                    traf_kids.extend_from_slice(&trun_payload);
                                }
                                _ => {
                                    traf_kids.extend_from_slice(&segment[k.start..k.end]);
                                }
                            }
                        }
                        moof_kids.extend_from_slice(&((8 + traf_kids.len()) as u32).to_be_bytes());
                        moof_kids.extend_from_slice(b"traf");
                        moof_kids.extend_from_slice(&traf_kids);
                    }
                    _ => {
                        moof_kids.extend_from_slice(&segment[child.start..child.end]);
                    }
                }
            }
            let mut moof_bytes: Vec<u8> = Vec::new();
            moof_bytes.extend_from_slice(&((8 + moof_kids.len()) as u32).to_be_bytes());
            moof_bytes.extend_from_slice(b"moof");
            moof_bytes.extend_from_slice(&moof_kids);
            sequence = sequence.wrapping_add(1).max(1);
            out.extend_from_slice(&moof_bytes);
        }
        for (track, info) in &infos {
            let shift = shifts.get(track).copied().unwrap_or(0);
            let placed = (info.first_base as i64).saturating_add(shift).max(0) as u64;
            let dend = placed.saturating_add(info.total);
            let pend = (placed as i64).saturating_add(info.latest);
            decode_next
                .entry(*track)
                .and_modify(|e| *e = (*e).max(dend))
                .or_insert(dend);
            pres_next
                .entry(*track)
                .and_modify(|e| *e = (*e).max(pend))
                .or_insert(pend);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (8 + payload.len()) as u32;
        let mut out = Vec::new();
        out.extend_from_slice(&size.to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    fn full_box(kind: &[u8; 4], version: u8, body: &[u8]) -> Vec<u8> {
        let mut payload = vec![version, 0, 0, 0];
        payload.extend_from_slice(body);
        tag(kind, &payload)
    }

    fn init_segment() -> Vec<u8> {
        let ftyp = tag(b"ftyp", b"isom\0\0\0\0isom");
        let tkhd = full_box(b"tkhd", 0, &[0; 12]);
        let mut tkhd = tkhd;
        tkhd[8 + 12..8 + 16].copy_from_slice(&1u32.to_be_bytes());
        let mdhd_body = [0u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 232, 0, 0, 0, 0];
        let mdhd = full_box(b"mdhd", 0, &mdhd_body);
        let mdia = {
            let mut inner = Vec::new();
            inner.extend_from_slice(&mdhd);
            tag(b"mdia", &inner)
        };
        let trak = {
            let mut inner = Vec::new();
            inner.extend_from_slice(&tkhd);
            inner.extend_from_slice(&mdia);
            tag(b"trak", &inner)
        };
        let trex_body = [1u8, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let trex = full_box(b"trex", 0, &trex_body);
        let mvex = {
            let mut inner = Vec::new();
            inner.extend_from_slice(&trex);
            tag(b"mvex", &inner)
        };
        let moov = {
            let mut inner = Vec::new();
            inner.extend_from_slice(&trak);
            inner.extend_from_slice(&mvex);
            tag(b"moov", &inner)
        };
        [ftyp, moov].concat()
    }

    fn fragment(seq: u32, base_time: u64, durations: &[u32]) -> Vec<u8> {
        let mfhd = tag(
            b"mfhd",
            &[
                0,
                0,
                0,
                0,
                (seq >> 24) as u8,
                (seq >> 16) as u8,
                (seq >> 8) as u8,
                seq as u8,
            ],
        );
        let tfhd = full_box(b"tfhd", 0, &[0, 0, 0, 1, 0, 0, 4, 0]);
        let tfdt = full_box(b"tfdt", 0, &(base_time as u32).to_be_bytes());
        let mut trun_payload = vec![0, 0, 1, 0];
        trun_payload.extend_from_slice(&(durations.len() as u32).to_be_bytes());
        for d in durations {
            trun_payload.extend_from_slice(&d.to_be_bytes());
        }
        let trun = tag(b"trun", &trun_payload);
        let traf = {
            let mut inner = Vec::new();
            inner.extend_from_slice(&tfhd);
            inner.extend_from_slice(&tfdt);
            inner.extend_from_slice(&trun);
            tag(b"traf", &inner)
        };
        let moof = {
            let mut inner = Vec::new();
            inner.extend_from_slice(&mfhd);
            inner.extend_from_slice(&traf);
            tag(b"moof", &inner)
        };
        let mdat = tag(b"mdat", b"media-bytes");
        [moof, mdat].concat()
    }

    #[test]
    fn timestamps_continue_and_sequences_renumber() {
        let seg1 = [init_segment(), fragment(7, 0, &[1000, 1000])].concat();
        let seg2 = [init_segment(), fragment(3, 0, &[1000])].concat();
        let joined = join_fragmented(&[seg1, seg2]).unwrap();
        let tops = read_boxes(&joined, 0, joined.len()).unwrap();
        let moofs: Vec<_> = tops.iter().filter(|b| &b.kind == b"moof").collect();
        assert_eq!(moofs.len(), 2);
        let seq = |moof: &Span| -> u32 {
            let kids = children(&joined, moof).unwrap();
            let mfhd = kids.iter().find(|b| &b.kind == b"mfhd").unwrap();
            u32be(&joined, mfhd.payload + 4).unwrap()
        };
        assert_eq!(seq(moofs[0]), 1);
        assert_eq!(seq(moofs[1]), 2);
        let t = |moof: &Span| -> u32 {
            let kids = children(&joined, moof).unwrap();
            let traf = kids.iter().find(|b| &b.kind == b"traf").unwrap();
            let tkids = children(&joined, traf).unwrap();
            let tfdt = tkids.iter().find(|b| &b.kind == b"tfdt").unwrap();
            u32be(&joined, tfdt.payload + 4).unwrap()
        };
        assert_eq!(t(moofs[0]), 0);
        assert_eq!(t(moofs[1]), 2000);
    }

    #[test]
    fn garbage_is_rejected() {
        assert!(join_fragmented(&[]).is_err());
        assert!(join_fragmented(&[b"nope".to_vec(), b"nope".to_vec()]).is_err());
    }
}

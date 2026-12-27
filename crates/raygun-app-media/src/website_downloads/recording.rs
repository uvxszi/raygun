//! Finalize Chromium MediaRecorder MP4s while they are still in Raygun's scratch
//! folder. Only rewrite known, fixed-size metadata. Media bytes, offsets and
//! fragment lengths stay intact, even for recordings much larger than RAM.

use std::fs::OpenOptions;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

pub(super) fn finish(path: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let len = file.metadata()?.len();
    let mut pos = 0;
    let mut body = Vec::new();
    while len - pos >= 8 {
        file.seek(SeekFrom::Start(pos))?;
        let mut head = [0; 8];
        file.read_exact(&mut head)?;
        let size = u64::from(word(&head));
        let kind = &head[4..];
        // The recorder uses ordinary 32-bit boxes. Leave other layouts alone.
        if (pos == 0 && kind != b"ftyp") || size < 8 || size > len - pos {
            break;
        }
        if matches!(kind, b"moov" | b"moof") && size <= 2 * 1024 * 1024 {
            body.resize(size as usize - 8, 0);
            file.read_exact(&mut body)?;
            let changed = if kind == b"moov" {
                aac_config(&mut body)
            } else {
                children(&mut body, b"traf", |track| {
                    children(track, b"trun", durations)
                })
            };
            if changed {
                file.seek(SeekFrom::Start(pos + 8))?;
                file.write_all(&body)?;
            }
        }
        pos += size;
    }
    Ok(())
}

// Chromium's AAC esds box with a padded size for the two-byte AudioSpecificConfig.
// Match the whole header so other encoders and already complete descriptors pass through.
const AAC: &[u8] = &[
    0x00, 0x00, 0x00, 0x2d, 0x65, 0x73, 0x64, 0x73, 0x00, 0x00, 0x00, 0x00, 0x03, 0x80, 0x80, 0x80,
    0x1c, 0x00, 0x00, 0x00, 0x04, 0x80, 0x80, 0x80, 0x14, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x80, 0x80, 0x80, 0x02,
];

fn aac_config(movie: &mut [u8]) -> bool {
    let Some(at) = movie.windows(AAC.len()).position(|s| s == AAC) else {
        return false;
    };
    let Some(esds) = movie.get_mut(at..at + 45) else {
        return false;
    };
    // Use the short form of the config size, giving us three bytes for the
    // missing SLConfigDescriptor (predefined 2) required by MP4 readers.
    esds[24] -= 3;
    esds.copy_within(42..45, 39);
    esds[42..45].copy_from_slice(&[6, 1, 2]);
    true
}

fn word(bytes: &[u8]) -> u32 {
    u32::from_be_bytes(bytes[..4].try_into().unwrap())
}

fn children(mut data: &mut [u8], kind: &[u8; 4], fix: fn(&mut [u8]) -> bool) -> bool {
    let mut changed = false;
    while data.len() >= 8 {
        let size = word(data) as usize;
        if size < 8 || size > data.len() {
            break;
        }
        let (child, rest) = data.split_at_mut(size);
        if &child[4..8] == kind {
            changed |= fix(&mut child[8..]);
        }
        data = rest;
    }
    changed
}

// A busy player can emit several samples at the same timestamp. Share the
// interval to the next timestamp between them. Don't shift subsequent samples.
fn durations(run: &mut [u8]) -> bool {
    if run.len() < 12 {
        return false;
    }
    let offset = match word(run) {
        0x0100_0301 => 12, // data offset, then (duration, size) pairs
        0x0100_0305 => 16, // plus first-sample flags
        _ => return false,
    };
    let count = word(&run[4..]) as usize;
    let Some(rows) = run.get_mut(offset..) else {
        return false;
    };
    if !rows.len().is_multiple_of(8) || rows.len() / 8 != count {
        return false;
    }
    let mut start = 0;
    let mut changed = false;
    for end in 1..=count {
        let ticks = word(&rows[(end - 1) * 8..]);
        if ticks == 0 {
            continue;
        }
        let samples = (end - start) as u32;
        if samples > 1 && ticks >= samples {
            let group = &mut rows[start * 8..end * 8];
            for (i, row) in group.chunks_exact_mut(8).enumerate() {
                let span = ticks / samples + u32::from((i as u32) < ticks % samples);
                row[..4].copy_from_slice(&span.to_be_bytes());
            }
            changed = true;
        }
        start = end;
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        [&((body.len() + 8) as u32).to_be_bytes()[..], kind, body].concat()
    }

    fn fragment(flags: u32, samples: &[u32]) -> Vec<u8> {
        let mut run = [flags, samples.len() as u32, 800].to_vec();
        if flags & 4 != 0 {
            run.push(0x0200_0000);
        }
        for (i, &duration) in samples.iter().enumerate() {
            run.extend([duration, i as u32 + 300]);
        }
        let bytes = run
            .into_iter()
            .flat_map(u32::to_be_bytes)
            .collect::<Vec<_>>();
        atom(b"moof", &atom(b"traf", &atom(b"trun", &bytes)))
    }

    #[test]
    fn repairs_recorder_headers_once_without_moving_or_changing_media() {
        let config = [AAC, &[0x11, 0x90]].concat();
        let mut fixed = AAC[..39].to_vec();
        fixed[24] = 17;
        fixed.extend([2, 0x11, 0x90, 6, 1, 2]);
        let recording = |audio: &[u8], a: &[u32], v: &[u32]| {
            [
                atom(b"ftyp", b"isom"),
                atom(b"moov", audio),
                fragment(0x0100_0301, a),
                fragment(0x0100_0305, v),
                atom(b"mdat", &config),
                atom(b"free", &config),
            ]
            .concat()
        };
        let source = recording(&config, &[8, 0, 0, 11, 3], &[0, 7, 8]);
        let expected = recording(&fixed, &[8, 4, 4, 3, 3], &[4, 3, 8]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.mp4");
        std::fs::write(&path, source).unwrap();
        for _ in 0..2 {
            finish(&path).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), expected);
        }
    }

    #[test]
    fn leaves_short_or_unknown_runs_alone() {
        for mut data in [
            fragment(0x0100_0301, &[0, 0, 1, 5, 0]),
            fragment(0x0100_0305, &[0, 4])[..42].to_vec(),
            fragment(0x0100_0701, &[0, 4]),
        ] {
            let before = data.clone();
            assert!(!durations(&mut data[24..]));
            assert_eq!(data, before);
        }
        assert!(!aac_config(&mut AAC.to_vec()));
    }
}

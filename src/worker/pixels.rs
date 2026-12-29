//! A picture's width and height, read from the first bytes of its file.

/// `None` when the file is another format, is cut short before the size, or makes no sense.
pub fn size(file: &[u8]) -> Option<(u32, u32)> {
    let (w, h) = if file.starts_with(b"\x89PNG\r\n\x1a\n") {
        png(file)?
    } else if file.starts_with(&[0xff, 0xd8]) {
        jpeg(file)?
    } else {
        return None;
    };
    (w > 0 && h > 0).then_some((w, h))
}

/// The header chunk always comes first
fn png(file: &[u8]) -> Option<(u32, u32)> {
    let number = |at: usize| Some(u32::from_be_bytes(file.get(at..at + 4)?.try_into().ok()?));
    if file.get(12..16)? != b"IHDR" {
        return None;
    }
    Some((number(16)?, number(20)?))
}

/// Steps over the segments (colour profile, camera details…) to the frame header
fn jpeg(file: &[u8]) -> Option<(u32, u32)> {
    let number = |at: usize| Some(u16::from_be_bytes(file.get(at..at + 2)?.try_into().ok()?));
    let mut at = 2;
    loop {
        if *file.get(at)? != 0xff {
            return None;
        }
        match *file.get(at + 1)? {
            0xff => at += 1, // padding
            // Every kind of frame header; the three left out are tables
            0xc0..=0xcf if !matches!(file[at + 1], 0xc4 | 0xc8 | 0xcc) => {
                return Some((number(at + 7)?.into(), number(at + 5)?.into()));
            }
            0xd8..=0xda => return None, // the picture itself, with no size before it
            _ => at += 2 + usize::from(number(at + 2)?.max(2)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::size;

    fn jpeg(frame: u8, w: u16, h: u16) -> Vec<u8> {
        let mut file = vec![0xff, 0xd8, 0xff, 0xe0, 0, 6, 1, 2, 3, 4]; // a segment before the size
        file.extend([0xff, 0xff, 0xc4, 0, 3, 9, 0xff, frame, 0, 17, 8]);
        file.extend(h.to_be_bytes());
        file.extend(w.to_be_bytes());
        file
    }

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut file = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        file.extend(w.to_be_bytes());
        file.extend(h.to_be_bytes());
        file
    }

    #[test]
    fn jpeg_and_png_sizes_are_read() {
        assert_eq!(size(&jpeg(0xc0, 1280, 925)), Some((1280, 925)));
        assert_eq!(size(&jpeg(0xc2, 5300, 4000)), Some((5300, 4000)), "progressive");
        assert_eq!(size(&png(2610, 1737)), Some((2610, 1737)));
    }

    #[test]
    fn anything_else_has_no_size() {
        for whole in [jpeg(0xc0, 1280, 925), png(2610, 1737)] {
            for end in 0..whole.len() {
                assert_eq!(size(&whole[..end]), None, "cut at {end}");
            }
        }
        assert_eq!(size(&jpeg(0xc0, 0, 925)), None);
        assert_eq!(size(&png(2610, 0)), None);
        assert_eq!(size(&jpeg(0xda, 1280, 925)), None, "picture data before any size");
        assert_eq!(
            size(&[0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0]),
            None,
            "a segment of no length"
        );
        assert_eq!(size(b"GIF89a\x01\0\x01\0"), None);
        assert_eq!(size(b"<!doctype html>"), None);
    }
}

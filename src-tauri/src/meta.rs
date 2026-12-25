//! Small, bounded TIFF reader. Rebuild only selected EXIF fields so a cropped
//! JPEG never contains the original camera thumbnail or a stale orientation.
use chrono::{DateTime, Local, NaiveDateTime, TimeZone, Utc};
use image::metadata::Orientation;

pub fn jpeg_exif(mut bytes: &[u8]) -> Option<&[u8]> {
    bytes = bytes.strip_prefix(&[255, 216])?;
    while bytes.first() == Some(&255) {
        bytes = &bytes[1..];
        if bytes.first() == Some(&255) {
            continue;
        }
        let kind = *bytes.first()?;
        if kind == 0xda || kind == 0xd9 {
            break;
        }
        bytes = &bytes[1..];
        let size = u16::from_be_bytes(bytes.get(..2)?.try_into().ok()?) as usize;
        let seg = bytes.get(2..size)?;
        if kind == 0xe1 && seg.starts_with(b"Exif\0\0") {
            return Some(&seg[6..]);
        }
        bytes = &bytes[size..];
    }
    None
}

#[derive(Clone, Debug)]
struct Field {
    tag: u16,
    kind: u16,
    count: u32,
    raw: Vec<u8>,
}
impl Field {
    fn number(tag: u16, n: u32) -> Self {
        Self {
            tag,
            kind: 4,
            count: 1,
            raw: n.to_le_bytes().to_vec(),
        }
    }
    fn value(&self) -> Option<usize> {
        Some(u32::from_le_bytes(self.raw.get(..4)?.try_into().ok()?) as usize)
    }
}

fn fields(b: &[u8], start: usize, keep: &[u16]) -> Option<Vec<Field>> {
    let be = b.starts_with(b"MM\0*");
    let get16 = |pos: usize| -> Option<u16> {
        let v = b.get(pos..pos + 2)?.try_into().ok()?;
        Some(if be {
            u16::from_be_bytes(v)
        } else {
            u16::from_le_bytes(v)
        })
    };
    let get32 = |pos: usize| -> Option<u32> {
        let v = b.get(pos..pos + 4)?.try_into().ok()?;
        Some(if be {
            u32::from_be_bytes(v)
        } else {
            u32::from_le_bytes(v)
        })
    };
    let mut list = vec![];
    let offset = if start == 0 {
        get32(4)? as usize
    } else {
        start
    };
    for i in 0..(get16(offset)? as usize).min(512) {
        let pos = offset + 2 + i * 12;
        let tag = get16(pos)?;
        if !keep.contains(&tag) {
            continue;
        }
        let kind = get16(pos + 2)?;
        let unit = match kind {
            2 => 1,
            3 => 2,
            4 => 4,
            5 | 10 => 8,
            _ => continue,
        };
        let count = get32(pos + 4)?;
        if count == 0 || count > 512 || kind != 2 && count != 1 {
            continue;
        }
        let size = count as usize * unit;
        let off = if size <= 4 {
            pos + 8
        } else {
            get32(pos + 8)? as usize
        };
        let Some(data) = b.get(off..off + size) else {
            continue;
        };
        let mut raw = data.to_vec();
        if be && unit > 1 {
            for v in raw.chunks_mut(unit.min(4)) {
                v.reverse()
            }
        }
        list.push(Field {
            tag,
            kind,
            count,
            raw,
        });
    }
    Some(list)
}

#[derive(Default)]
pub struct Meta {
    main: Vec<Field>,
    sub: Vec<Field>,
}
impl Meta {
    pub fn parse(b: &[u8]) -> Self {
        if !b.starts_with(b"MM\0*") && !b.starts_with(b"II*\0") {
            return Self::default();
        }
        let mut main = fields(b, 0, &[0x10f, 0x110, 0x132, 0x8298, 0x8769]).unwrap_or_default();
        let sub = main
            .iter()
            .find(|f| f.tag == 0x8769)
            .and_then(Field::value)
            .and_then(|off| {
                fields(
                    b,
                    off,
                    &[
                        0x829a, 0x829d, 0x8822, 0x8827, 0x9003, 0x9004, 0x9010, 0x9011, 0x9012,
                        0x9204, 0x9207, 0x9209, 0x920a, 0x9291, 0xa001, 0xa405, 0xa434,
                    ],
                )
            })
            .unwrap_or_default();
        main.retain(|f| f.tag != 0x8769);
        Self { main, sub }
    }
    pub fn text(&self, tag: u16) -> String {
        self.main
            .iter()
            .chain(&self.sub)
            .find(|f| f.tag == tag && f.kind == 2)
            .map(|f| {
                String::from_utf8_lossy(&f.raw)
                    .trim_matches('\0')
                    .trim()
                    .to_string()
            })
            .unwrap_or_default()
    }
    pub fn taken(&self) -> Option<DateTime<Utc>> {
        let d = [0x9003, 0x9004, 0x132]
            .into_iter()
            .map(|t| self.text(t))
            .find(|x| !x.is_empty())?;
        let fmt = "%Y:%m:%d %H:%M:%S";
        if let Ok(date) =
            DateTime::parse_from_str(&(d.clone() + &self.text(0x9011)), "%Y:%m:%d %H:%M:%S%:z")
        {
            return Some(date.to_utc());
        }
        Local
            .from_local_datetime(&NaiveDateTime::parse_from_str(&d, fmt).ok()?)
            .earliest()
            .map(|d| d.to_utc())
    }
    pub fn encode(mut self, w: u32, h: u32) -> Vec<u8> {
        let next = 8 + 2 + 12 * (self.main.len() + 1) + 4;
        self.main.push(Field::number(0x8769, next as u32));
        self.sub
            .extend([Field::number(0xa002, w), Field::number(0xa003, h)]);
        let mut data = b"II*\0\x08\0\0\0".to_vec();
        data.resize(next + 2 + 12 * self.sub.len() + 4, 0);
        for (off, mut list) in [(8, self.main), (next, self.sub)] {
            list.sort_by_key(|f| f.tag);
            data[off..off + 2].copy_from_slice(&(list.len() as u16).to_le_bytes());
            for (i, f) in list.iter().enumerate() {
                let at = off + 2 + 12 * i;
                data[at..at + 2].copy_from_slice(&f.tag.to_le_bytes());
                data[at + 2..at + 4].copy_from_slice(&f.kind.to_le_bytes());
                data[at + 4..at + 8].copy_from_slice(&f.count.to_le_bytes());
                if f.raw.len() <= 4 {
                    data[at + 8..at + 8 + f.raw.len()].copy_from_slice(&f.raw)
                } else {
                    let addr = data.len() as u32;
                    data[at + 8..at + 12].copy_from_slice(&addr.to_le_bytes());
                    data.extend(&f.raw);
                    if data.len() % 2 > 0 {
                        data.push(0)
                    }
                }
            }
        }
        data
    }
}
pub fn swapped(bytes: &[u8]) -> bool {
    Orientation::from_exif_chunk(bytes).is_some_and(|o| o.to_exif() >= 5)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_size_camera_export() {
        let camera = Meta {
            main: vec![
                Field {
                    tag: 0x110,
                    kind: 2,
                    count: 5,
                    raw: b"X-M5\0".to_vec(),
                },
                Field {
                    tag: 0x112,
                    kind: 3,
                    count: 1,
                    raw: 6u16.to_le_bytes().to_vec(),
                },
            ],
            sub: vec![Field {
                tag: 0x9003,
                kind: 2,
                count: 20,
                raw: b"2026:03:07 09:11:12\0".to_vec(),
            }],
        };
        let photo = image::RgbImage::from_pixel(6240, 4160, image::Rgb([156, 73, 102]));
        let encoded = crate::photo::jpeg(&photo, 94, camera.encode(6240, 4160), vec![]).unwrap();
        drop(photo);
        assert!(swapped(jpeg_exif(&encoded).unwrap()));
        let edit: crate::photo::Edit =
            serde_json::from_str(r#"{"ratio":2,"look":3,"grain":21}"#).unwrap();
        let rendered = crate::photo::render(encoded, &edit, None).unwrap();
        let exif = jpeg_exif(&rendered).unwrap();
        assert!(!swapped(exif));
        assert_eq!(Meta::parse(exif).text(0x110), "X-M5");
        assert_eq!(Meta::parse(exif).text(0x9003), "2026:03:07 09:11:12");
        let image = crate::photo::decode(&rendered).unwrap().0;
        assert_eq!((image.width(), image.height()), (4160, 5200));
    }
    #[test]
    fn dates_and_camera() {
        let ascii = |tag, s: &str| Field {
            tag,
            kind: 2,
            count: s.len() as u32,
            raw: s.as_bytes().to_vec(),
        };
        let meta = Meta {
            main: vec![ascii(0x110, "X-M5\0")],
            sub: vec![
                ascii(0x9003, "2026:03:07 09:11:12\0"),
                ascii(0x9011, "+01:00\0"),
            ],
        };
        let data = meta.encode(300, 200);
        let read = Meta::parse(&data);
        assert_eq!(read.text(0x110), "X-M5");
        assert_eq!(
            read.taken().unwrap().to_rfc3339(),
            "2026-03-07T08:11:12+00:00"
        );
        for end in 0..data.len() {
            Meta::parse(&data[..end]);
        }
    }
}

//! Small, bounded TIFF reader. Rebuild only selected EXIF fields so a cropped
//! JPEG never contains the original camera thumbnail or a stale orientation.
use chrono::{DateTime, Local, NaiveDateTime, TimeZone, Utc};
use image::metadata::Orientation;

fn jpeg_segment<'a>(mut bytes: &'a [u8], prefix: &[u8], partial: bool) -> Option<&'a [u8]> {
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
        let end = if partial { size.min(bytes.len()) } else { size };
        let seg = bytes.get(2..end)?;
        if kind == 0xe1 && seg.starts_with(prefix) {
            return Some(&seg[prefix.len()..]);
        }
        bytes = bytes.get(size..)?;
    }
    None
}
pub fn jpeg_exif(bytes: &[u8]) -> Option<&[u8]> {
    jpeg_segment(bytes, b"Exif\0\0", false)
}

// For card scans only. A complete DateTimeOriginal can precede a large embedded thumbnail.
pub fn jpeg_original_time(header: &[u8]) -> Option<NaiveDateTime> {
    let meta = Meta::parse(jpeg_segment(header, b"Exif\0\0", true)?);
    NaiveDateTime::parse_from_str(&meta.text(0x9003), "%Y:%m:%d %H:%M:%S").ok()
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
        let coordinate = matches!(tag, 2 | 4) && kind == 5 && count == 3;
        if count == 0 || count > 512 || kind != 2 && count != 1 && !coordinate {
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

#[derive(Clone, Default)]
pub struct Meta {
    main: Vec<Field>,
    sub: Vec<Field>,
}
impl Meta {
    pub fn from_raw(md: &rawler::decoders::RawMetadata) -> Self {
        let exif = &md.exif;
        let mut result = Self::default();
        let ascii = |tag, value: &str| {
            let mut raw = value
                .trim_matches('\0')
                .as_bytes()
                .iter()
                .take(510)
                .copied()
                .collect::<Vec<_>>();
            raw.push(0);
            Field {
                tag,
                kind: 2,
                count: raw.len() as u32,
                raw,
            }
        };
        result.main.push(ascii(0x10f, &md.make));
        result.main.push(ascii(0x110, &md.model));
        if let Some(date) = exif
            .date_time_original
            .as_deref()
            .or(exif.create_date.as_deref())
        {
            result.sub.push(ascii(0x9003, date));
        }
        if let Some(lens) = &exif.lens_model {
            result.sub.push(ascii(0xa434, lens));
        }
        if let Some(iso) = exif
            .iso_speed_ratings
            .or_else(|| exif.iso_speed.and_then(|n| u16::try_from(n).ok()))
        {
            result.sub.push(Field {
                tag: 0x8827,
                kind: 3,
                count: 1,
                raw: iso.to_le_bytes().to_vec(),
            });
        }
        for (tag, value) in [
            (0x829a, exif.exposure_time),
            (0x829d, exif.fnumber),
            (0x920a, exif.focal_length),
        ] {
            if let Some(v) = value.filter(|v| v.d != 0) {
                result.sub.push(Field {
                    tag,
                    kind: 5,
                    count: 1,
                    raw: [v.n.to_le_bytes(), v.d.to_le_bytes()].concat(),
                });
            }
        }
        result
    }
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

// Location is read only for the current view. Never add GPS tags to Meta::encode.
fn rational(raw: &[u8]) -> Option<f64> {
    let a = u32::from_le_bytes(raw.get(..4)?.try_into().ok()?);
    let b = u32::from_le_bytes(raw.get(4..8)?.try_into().ok()?);
    (b != 0).then(|| a as f64 / b as f64)
}
fn coordinates(b: &[u8]) -> Option<[f64; 2]> {
    if !b.starts_with(b"MM\0*") && !b.starts_with(b"II*\0") {
        return None;
    }
    let offset = fields(b, 0, &[0x8825])?.first()?.value()?;
    let gps = fields(b, offset, &[1, 2, 3, 4])?;
    let axis = |tag: u16, positive: u8, negative: u8, max: f64| -> Option<f64> {
        let reference = gps
            .iter()
            .find(|f| f.tag == tag - 1 && f.kind == 2)?
            .raw
            .first()?;
        let raw = &gps
            .iter()
            .find(|f| f.tag == tag && f.kind == 5 && f.count == 3)?
            .raw;
        let (deg, min, sec) = (rational(raw)?, rational(&raw[8..])?, rational(&raw[16..])?);
        let value = deg + min / 60. + sec / 3600.;
        if min >= 60. || sec >= 60. || value > max {
            return None;
        }
        if *reference == positive {
            Some(value)
        } else if *reference == negative {
            Some(-value)
        } else {
            None
        }
    };
    Some([axis(2, b'N', b'S', 90.)?, axis(4, b'E', b'W', 180.)?])
}
fn city(bytes: &[u8]) -> Option<String> {
    use quick_xml::{events::Event, Reader};
    let data = jpeg_segment(bytes, b"http://ns.adobe.com/xap/1.0/\0", false)?;
    let mut xml = Reader::from_reader(data);
    let mut in_city = false;
    loop {
        match xml.read_event().ok()? {
            Event::Start(ref el) | Event::Empty(ref el) => {
                in_city = el.local_name().as_ref() == "City";
                for attr in el.attributes().flatten() {
                    if attr.key.local_name().as_ref() == "City" {
                        let s = attr
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .ok()?;
                        return Some(s.trim().chars().take(100).collect());
                    }
                }
            }
            Event::Text(text) if in_city => {
                return Some(text.xml10_content().trim().chars().take(100).collect())
            }
            Event::End(_) => in_city = false,
            Event::Eof => return None,
            _ => {}
        }
    }
}
pub fn shot(bytes: &[u8]) -> serde_json::Value {
    let b = jpeg_exif(bytes).unwrap_or_default();
    let info = Meta::parse(b);
    shot_fields(&info, b, city(bytes))
}
pub fn shot_fields(info: &Meta, b: &[u8], city: Option<String>) -> serde_json::Value {
    let value = |tag| {
        info.sub
            .iter()
            .find(|f| f.tag == tag && f.kind == 5)
            .and_then(|f| rational(&f.raw))
            .filter(|n| *n > 0.)
    };
    let iso = info
        .sub
        .iter()
        .find(|f| f.tag == 0x8827 && f.kind == 3)
        .and_then(|f| Some(u16::from_le_bytes(f.raw.as_slice().try_into().ok()?)))
        .filter(|n| *n > 0);
    serde_json::json!({"gps":coordinates(b),"city":city,"iso":iso,
        "exposure":value(0x829a),"aperture":value(0x829d),"focal":value(0x920a),
        "lens":info.text(0xa434),"taken":info.taken().is_some()})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn location_is_preview_only() {
        let mut b = b"II*\0\x08\0\0\0".to_vec();
        b.extend([1, 0, 0x25, 0x88, 4, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0]);
        b.extend([
            4, 0, 1, 0, 2, 0, 2, 0, 0, 0, b'S', 0, 0, 0, 2, 0, 5, 0, 3, 0, 0, 0, 80, 0, 0, 0,
        ]);
        b.extend([
            3, 0, 2, 0, 2, 0, 0, 0, b'E', 0, 0, 0, 4, 0, 5, 0, 3, 0, 0, 0, 104, 0, 0, 0, 0, 0, 0, 0,
        ]);
        for value in [33u32, 30, 0, 151, 15, 0] {
            b.extend(value.to_le_bytes());
            b.extend(1u32.to_le_bytes());
        }
        assert_eq!(coordinates(&b), Some([-33.5, 151.25]));
        assert!(coordinates(&Meta::parse(&b).encode(20, 10)).is_none());
        for i in 0..b.len() {
            assert!(coordinates(&b[..i]).is_none());
        }
        b[84] = 0;
        assert!(coordinates(&b).is_none());
        let xmp = b"http://ns.adobe.com/xap/1.0/\0<rdf:Description photoshop:City='Berlin'/>";
        let mut jpeg = vec![255, 216, 255, 225, 0, (xmp.len() + 2) as u8];
        jpeg.extend(xmp);
        assert_eq!(shot(&jpeg)["city"], "Berlin");
    }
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
        let mut metadata = camera.encode(6240, 4160);
        metadata.resize(16384, 0);
        let encoded = crate::photo::jpeg(&photo, 94, metadata, vec![]).unwrap();
        drop(photo);
        assert!(swapped(jpeg_exif(&encoded).unwrap()));
        // A card scan may stop immediately after DateTimeOriginal. Export still needs the entire segment.
        let start = encoded
            .windows(20)
            .position(|w| w == b"2026:03:07 09:11:12\0")
            .unwrap();
        let prefix = &encoded[..start + 20];
        assert!(jpeg_original_time(&encoded[..start]).is_none());
        assert_eq!(
            jpeg_original_time(prefix).unwrap().to_string(),
            "2026-03-07 09:11:12"
        );
        assert!(jpeg_exif(prefix).is_none());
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

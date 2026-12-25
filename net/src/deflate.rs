//! Compression as gzip and zip files use it (RFC 1951 and 1952).

/// The shortest length each code stands for, and how many extra bits follow it.
#[rustfmt::skip]
const LENGTHS: [(usize, u32); 29] = [
    (3, 0), (4, 0), (5, 0), (6, 0), (7, 0), (8, 0), (9, 0), (10, 0), (11, 1), (13, 1), (15, 1), (17, 1), (19, 2),
    (23, 2), (27, 2), (31, 2), (35, 3), (43, 3), (51, 3), (59, 3), (67, 4), (83, 4), (99, 4), (115, 4), (131, 5),
    (163, 5), (195, 5), (227, 5), (258, 0),
];
#[rustfmt::skip]
const DISTANCES: [(usize, u32); 30] = [
    (1, 0), (2, 0), (3, 0), (4, 0), (5, 1), (7, 1), (9, 2), (13, 2), (17, 3), (25, 3), (33, 4), (49, 4), (65, 5),
    (97, 5), (129, 6), (193, 6), (257, 7), (385, 7), (513, 8), (769, 8), (1025, 9), (1537, 9), (2049, 10),
    (3073, 10), (4097, 11), (6145, 11), (8193, 12), (12289, 12), (16385, 13), (24577, 13),
];
const CODE_ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
    held: u32,
    count: u32,
}

impl Bits<'_> {
    fn take(&mut self, n: u32) -> Option<u32> {
        while self.count < n {
            self.held |= u32::from(*self.data.get(self.at)?) << self.count;
            self.at += 1;
            self.count += 8;
        }
        let v = self.held & ((1 << n) - 1);
        self.held >>= n;
        self.count -= n;
        Some(v)
    }
}

/// How many codes there are of each length, and what they stand for in order.
struct Codes {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl Codes {
    fn new(lengths: &[u8]) -> Codes {
        let mut counts = [0; 16];
        lengths.iter().filter(|l| **l > 0).for_each(|l| counts[usize::from(*l)] += 1);
        let mut symbols: Vec<u16> = (0..lengths.len() as u16).filter(|s| lengths[usize::from(*s)] > 0).collect();
        symbols.sort_by_key(|s| lengths[usize::from(*s)]);
        Codes { counts, symbols }
    }

    fn read(&self, bits: &mut Bits) -> Option<usize> {
        let (mut code, mut first, mut index) = (0_i32, 0_i32, 0_i32);
        for count in &self.counts[1..] {
            code |= bits.take(1)? as i32;
            let count = i32::from(*count);
            if code - count < first {
                return self.symbols.get((index + code - first) as usize).map(|s| usize::from(*s));
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        None
    }
}

fn fixed_lengths() -> Vec<u8> {
    let length = |s: usize| match s {
        144..=255 => 9,
        256..=279 => 7,
        _ => 8,
    };
    (0..288).map(length).collect()
}

fn dynamic(bits: &mut Bits) -> Option<(Codes, Codes)> {
    let literals = bits.take(5)? as usize + 257;
    let distances = bits.take(5)? as usize + 1;
    let given = bits.take(4)? as usize + 4;
    let mut lengths = [0; 19];
    for place in &CODE_ORDER[..given] {
        lengths[*place] = bits.take(3)? as u8;
    }
    let codes = Codes::new(&lengths);
    let mut all: Vec<u8> = Vec::with_capacity(literals + distances);
    while all.len() < literals + distances {
        let (value, times) = match codes.read(bits)? {
            16 => (*all.last()?, 3 + bits.take(2)?),
            17 => (0, 3 + bits.take(3)?),
            18 => (0, 11 + bits.take(7)?),
            length => (length as u8, 1),
        };
        all.extend(std::iter::repeat_n(value, times as usize));
    }
    (all.len() == literals + distances).then(|| (Codes::new(&all[..literals]), Codes::new(&all[literals..])))
}

/// Unpacks up to `most` bytes. None when the data is broken or gives more.
pub fn inflate(data: &[u8], most: usize) -> Option<Vec<u8>> {
    let mut bits = Bits { data, at: 0, held: 0, count: 0 };
    let mut out: Vec<u8> = Vec::new();
    loop {
        let last = bits.take(1)? == 1;
        match bits.take(2)? {
            0 => stored(&mut bits, &mut out)?,
            1 => packed(&mut bits, &mut out, &Codes::new(&fixed_lengths()), &Codes::new(&[5; 30]), most)?,
            2 => {
                let (literals, distances) = dynamic(&mut bits)?;
                packed(&mut bits, &mut out, &literals, &distances, most)?;
            }
            _ => return None,
        }
        if out.len() > most {
            return None;
        }
        if last {
            return Some(out);
        }
    }
}

fn stored(bits: &mut Bits, out: &mut Vec<u8>) -> Option<()> {
    (bits.held, bits.count) = (0, 0);
    let size = usize::from(u16::from_le_bytes([*bits.data.get(bits.at)?, *bits.data.get(bits.at + 1)?]));
    bits.at += 4;
    out.extend_from_slice(bits.data.get(bits.at..bits.at + size)?);
    bits.at += size;
    Some(())
}

fn packed(bits: &mut Bits, out: &mut Vec<u8>, literals: &Codes, distances: &Codes, most: usize) -> Option<()> {
    while out.len() <= most {
        match literals.read(bits)? {
            byte @ 0..=255 => out.push(byte as u8),
            256 => return Some(()),
            code => {
                let (length, extra) = *LENGTHS.get(code - 257)?;
                let length = length + bits.take(extra)? as usize;
                let (distance, extra) = *DISTANCES.get(distances.read(bits)?)?;
                let from = out.len().checked_sub(distance + bits.take(extra)? as usize)?;
                for k in from..from + length {
                    out.push(out[k]);
                }
            }
        }
    }
    None
}

struct Writer {
    out: Vec<u8>,
    held: u64,
    count: u32,
}

/// Codes go in from their highest bit, unlike everything else, so they are turned around beforehand: each with its length.
const SYMBOLS: [(u16, u8); 288] = {
    let mut symbols = [(0, 0); 288];
    let mut s = 0;
    while s < 288 {
        let (code, n) = match s {
            0..144 => (0x30 + s, 8),
            144..256 => (0x190 + s - 144, 9),
            256..280 => (s - 256, 7),
            _ => (0xC0 + s - 280, 8),
        };
        symbols[s] = ((code as u16).reverse_bits() >> (16 - n), n);
        s += 1;
    }
    symbols
};

impl Writer {
    /// Up to 32 bits at a time.
    fn put(&mut self, value: u32, n: u32) {
        self.held |= u64::from(value) << self.count;
        self.count += n;
        if self.count >= 32 {
            self.out.extend_from_slice(&(self.held as u32).to_le_bytes());
            self.held >>= 32;
            self.count -= 32;
        }
    }

    fn symbol(&mut self, s: usize) {
        let (code, n) = SYMBOLS[s];
        self.put(u32::from(code), u32::from(n));
    }

    fn finish(mut self) -> Vec<u8> {
        self.out.extend_from_slice(&self.held.to_le_bytes()[..self.count.div_ceil(8) as usize]);
        self.out
    }
}

/// How many bytes two places have in common, up to the end of the later one.
fn shared(a: &[u8], b: &[u8]) -> usize {
    let (a_eights, b_eights) = (a.as_chunks::<8>().0, b.as_chunks::<8>().0);
    for (k, (x, y)) in a_eights.iter().zip(b_eights).enumerate() {
        let differs = u64::from_le_bytes(*x) ^ u64::from_le_bytes(*y);
        if differs != 0 {
            return 8 * k + (differs.trailing_zeros() / 8) as usize;
        }
    }
    let whole = 8 * a_eights.len().min(b_eights.len());
    whole + a[whole..].iter().zip(&b[whole..]).take_while(|(x, y)| x == y).count()
}

const WINDOW: usize = 32_768;
const LONGEST: usize = 258;

/// Packs quickly rather than tightly: a repeat is looked for in one place only.
pub fn deflate(data: &[u8]) -> Vec<u8> {
    let mut w = Writer { out: Vec::with_capacity(data.len() / 2), held: 0, count: 0 };
    w.put(0b011, 3);
    let mut seen = vec![0_u32; 1 << 15];
    let mut i = 0;
    while i < data.len() {
        let (mut length, mut distance) = (0, 0);
        if i + 4 <= data.len() {
            let four = u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
            let place = (four.wrapping_mul(0x9E37_79B1) >> 17) as usize;
            // Counted from one, as nothing was seen where it says zero.
            let before = std::mem::replace(&mut seen[place], i as u32 + 1) as usize;
            if before > 0 && i + 1 - before <= WINDOW {
                let before = before - 1;
                let most = LONGEST.min(data.len() - i);
                length = shared(&data[before..before + most], &data[i..i + most]);
                distance = i - before;
            }
        }
        if length < 4 {
            w.symbol(usize::from(data[i]));
            i += 1;
            continue;
        }
        let k = LENGTHS.partition_point(|(base, _)| *base <= length) - 1;
        w.symbol(257 + k);
        w.put((length - LENGTHS[k].0) as u32, LENGTHS[k].1);
        let k = DISTANCES.partition_point(|(base, _)| *base <= distance) - 1;
        w.put((k as u32).reverse_bits() >> 27, 5);
        w.put((distance - DISTANCES[k].0) as u32, DISTANCES[k].1);
        i += length;
    }
    w.symbol(256);
    w.finish()
}

/// What each byte does to the sum, on its own and with up to seven zeros after it, so that eight go in at once.
const CRC: [[u32; 256]; 8] = {
    let mut tables = [[0; 256]; 8];
    let mut n = 0;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 == 1 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        tables[0][n] = c;
        n += 1;
    }
    let mut k = 1;
    while k < 8 {
        n = 0;
        while n < 256 {
            let c = tables[k - 1][n];
            tables[k][n] = tables[0][(c & 0xff) as usize] ^ (c >> 8);
            n += 1;
        }
        k += 1;
    }
    tables
};

pub fn crc32(data: &[u8]) -> u32 {
    let mut c = u32::MAX;
    let (eights, rest) = data.as_chunks::<8>();
    for eight in eights {
        let v = u64::from_le_bytes(*eight) ^ u64::from(c);
        c = (0..8).fold(0, |c, k| c ^ CRC[7 - k][(v >> (8 * k) & 0xff) as usize]);
    }
    !rest.iter().fold(c, |c, b| CRC[0][((c ^ u32::from(*b)) & 0xff) as usize] ^ (c >> 8))
}

pub fn gzip(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255];
    out.extend(deflate(data));
    out.extend(crc32(data).to_le_bytes());
    out.extend((data.len() as u32).to_le_bytes());
    out
}

pub fn gunzip(data: &[u8], most: usize) -> Option<Vec<u8>> {
    let flags = *data.get(3).filter(|_| data.starts_with(&[0x1f, 0x8b, 8]))?;
    let mut at = 10;
    if flags & 4 != 0 {
        at += 2 + usize::from(u16::from_le_bytes([*data.get(at)?, *data.get(at + 1)?]));
    }
    for flag in [8, 16] {
        if flags & flag != 0 {
            at += data.get(at..)?.iter().position(|b| *b == 0)? + 1;
        }
    }
    if flags & 2 != 0 {
        at += 2;
    }
    let out = inflate(data.get(at..)?, most)?;
    let check = data.get(data.len().checked_sub(8)?..data.len() - 4)?;
    (crc32(&out).to_le_bytes() == *check).then_some(out)
}

/// The files in a zip archive, by name. None when it is broken, or one unpacks to more than `most` bytes.
pub fn unzip(data: &[u8], most: usize) -> Option<Vec<(String, Vec<u8>)>> {
    let two = |at: usize| Some(usize::from(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?)));
    let four = |at: usize| Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?) as usize);
    let end = data.windows(4).rposition(|w| w == b"PK\x05\x06")?;
    let (count, mut at) = (two(end + 10)?, four(end + 16)?);
    let mut out = Vec::new();
    for _ in 0..count {
        if data.get(at..at + 4)? != b"PK\x01\x02" {
            return None;
        }
        let (method, size, name) = (two(at + 10)?, four(at + 20)?, two(at + 28)?);
        let start = four(at + 42)?;
        let text = String::from_utf8_lossy(data.get(at + 46..at + 46 + name)?).into_owned();
        let body = start + 30 + two(start + 26)? + two(start + 28)?;
        let body = data.get(body..body + size)?;
        out.push((text, if method == 0 { body.to_vec() } else { inflate(body, most)? }));
        at += 46 + name + two(at + 30)? + two(at + 32)?;
    }
    Some(out)
}

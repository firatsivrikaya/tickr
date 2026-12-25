use aws_lc_rs::digest;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};

const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_with(data: &[u8], url: bool) -> String {
    let letter = |bits: u32| match LETTERS[(bits & 63) as usize] {
        b'+' if url => '-',
        b'/' if url => '_',
        b => char::from(b),
    };
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let bits = chunk.iter().fold(0, |bits, b| bits << 8 | u32::from(*b)) << (8 * (3 - chunk.len()));
        for k in 0..4 {
            if k <= chunk.len() {
                out.push(letter(bits >> (18 - 6 * k)));
            } else if !url {
                out.push('=');
            }
        }
    }
    out
}

pub fn base64(data: &[u8]) -> String {
    base64_with(data, false)
}

/// Without padding, for addresses and tokens.
pub fn base64_url(data: &[u8]) -> String {
    base64_with(data, true)
}

/// Reads either alphabet, with or without padding.
pub fn from_base64(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    let (mut out, mut bits, mut held) = (Vec::with_capacity(text.len() * 3 / 4), 0_u32, 0);
    for b in text.bytes() {
        let value = match b {
            b'-' => 62,
            b'_' => 63,
            b => LETTERS.iter().position(|l| *l == b)?,
        };
        bits = bits << 6 | value as u32;
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push((bits >> held) as u8);
        }
    }
    Some(out)
}

pub fn sha1(data: &[u8]) -> Vec<u8> {
    digest::digest(&digest::SHA1_FOR_LEGACY_USE_ONLY, data).as_ref().to_vec()
}

/// Bytes nobody can guess.
pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0; N];
    // Fails only where the system has no source of randomness, and then nothing here could be kept secret.
    SystemRandom::new().fill(&mut out).expect("the system gives no random numbers");
    out
}

/// A random id in the usual form.
pub fn uuid() -> String {
    let mut b = random_bytes::<16>();
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let hex: String = b.iter().map(|b| format!("{b:02x}")).collect();
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}

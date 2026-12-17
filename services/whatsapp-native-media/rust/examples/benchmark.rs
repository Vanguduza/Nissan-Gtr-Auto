use base64::{engine::general_purpose::STANDARD, Engine};
use gtr_native_media_candidate::{encode_pdf, MAX_DOCUMENT_BYTES};
use sha2::{Digest, Sha256};
use std::{hint::black_box, io::Read, time::Instant};

fn buffered(input: &[u8], digest: [u8; 32]) -> Vec<u8> {
    let mut raw = Vec::new();
    let mut reader = input.take((MAX_DOCUMENT_BYTES + 1) as u64);
    reader.read_to_end(&mut raw).expect("fixture read");
    assert_eq!(raw.len(), MAX_DOCUMENT_BYTES);
    assert!(raw.starts_with(b"%PDF-"));
    let actual: [u8; 32] = Sha256::digest(&raw).into();
    assert_eq!(actual, digest);
    STANDARD.encode(&raw).into_bytes()
}

fn main() {
    let mut input = vec![0u8; MAX_DOCUMENT_BYTES];
    input[..5].copy_from_slice(b"%PDF-");
    for (i, byte) in input.iter_mut().enumerate().skip(5) {
        *byte = (i % 251) as u8;
    }
    let digest: [u8; 32] = Sha256::digest(&input).into();
    let expected = buffered(&input, digest);
    assert_eq!(encode_pdf(input.as_slice(), input.len(), digest).unwrap(), expected);
    const RUNS: u32 = 100;
    for _ in 0..3 {
        let start = Instant::now();
        for _ in 0..RUNS {
            black_box(encode_pdf(black_box(input.as_slice()), input.len(), digest).unwrap());
        }
        println!("streaming synthetic 2 MiB: {:.3} ms/op", start.elapsed().as_secs_f64() * 1000.0 / f64::from(RUNS));
        let start = Instant::now();
        for _ in 0..RUNS {
            black_box(buffered(black_box(input.as_slice()), digest));
        }
        println!("buffered synthetic 2 MiB: {:.3} ms/op", start.elapsed().as_secs_f64() * 1000.0 / f64::from(RUNS));
    }
}

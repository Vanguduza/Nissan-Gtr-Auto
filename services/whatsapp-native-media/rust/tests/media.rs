use base64::{engine::general_purpose::STANDARD, Engine};
use gtr_native_media_candidate::{encode_pdf, MediaError, MAX_DOCUMENT_BYTES};
use sha2::{Digest, Sha256};
use std::io::{self, Read};

fn fixture(size: usize) -> Vec<u8> {
    let mut bytes = vec![0; size];
    bytes[..5].copy_from_slice(b"%PDF-");
    for (i, byte) in bytes.iter_mut().enumerate().skip(5) {
        *byte = (i % 251) as u8;
    }
    bytes
}

struct ChunkReader<'a> {
    bytes: &'a [u8],
    chunk: usize,
}
impl Read for ChunkReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let limit = buf.len().min(self.chunk);
        self.bytes.read(&mut buf[..limit])
    }
}

#[test]
fn streaming_parity() {
    for n in [5, 6, 7, 8191, 8192, 8193, 32767, 32768, 32769, MAX_DOCUMENT_BYTES] {
        let bytes = fixture(n);
        let expected = STANDARD.encode(&bytes);
        let digest: [u8; 32] = Sha256::digest(&bytes).into();
        for chunk in [3, 4096, 32768] {
            let input = ChunkReader { bytes: &bytes, chunk };
            let encoded = encode_pdf(input, n, digest).expect("valid synthetic document");
            assert_eq!(encoded, expected.as_bytes());
        }
    }
}

#[test]
fn rejects_invalid_size_magic_and_digest() {
    let bytes = fixture(64);
    let digest: [u8; 32] = Sha256::digest(&bytes).into();
    let mut wrong_hash = digest;
    wrong_hash[0] ^= 1;
    let mut wrong_header = bytes.clone();
    wrong_header[0] = b'!';
    for (data, size, hash) in [
        (&bytes[..63], 64, digest),
        (&bytes[..], 63, digest),
        (&wrong_header[..], 64, Sha256::digest(&wrong_header).into()),
        (&bytes[..], 64, wrong_hash),
        (&bytes[..], 4, digest),
        (&bytes[..], MAX_DOCUMENT_BYTES + 1, digest),
    ] {
        assert_eq!(encode_pdf(data, size, hash), Err(MediaError::InvalidDocument));
    }
}

struct ErrorReader;
impl Read for ErrorReader {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::Error::from(io::ErrorKind::BrokenPipe))
    }
}

#[test]
fn read_failure_is_sanitized() {
    assert_eq!(encode_pdf(ErrorReader, 5, [0; 32]), Err(MediaError::ReadFailure));
}

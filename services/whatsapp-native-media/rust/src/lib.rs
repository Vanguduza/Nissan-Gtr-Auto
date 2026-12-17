//! Network-free experimental native media preparation.
//! This checks receipt byte identity, not full PDF syntax or safety.
#![forbid(unsafe_code)]

use base64::{engine::general_purpose::STANDARD, write::EncoderWriter};
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};

pub const MAX_DOCUMENT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum MediaError {
    InvalidDocument,
    ReadFailure,
}

fn read_exact_checked(reader: &mut impl Read, bytes: &mut [u8]) -> Result<(), MediaError> {
    reader.read_exact(bytes).map_err(|error| match error.kind() {
        io::ErrorKind::UnexpectedEof => MediaError::InvalidDocument,
        _ => MediaError::ReadFailure,
    })
}

/// Prepare base64 output from a bounded reader. No encoded bytes are returned
/// until the declared size and SHA-256 match. The caller owns the read deadline.
pub fn encode_pdf(
    mut reader: impl Read,
    size: usize,
    expected_sha256: [u8; 32],
) -> Result<Vec<u8>, MediaError> {
    if !(5..=MAX_DOCUMENT_BYTES).contains(&size) {
        return Err(MediaError::InvalidDocument);
    }
    let mut magic = [0u8; 5];
    read_exact_checked(&mut reader, &mut magic)?;
    if &magic != b"%PDF-" {
        return Err(MediaError::InvalidDocument);
    }
    let output = Vec::with_capacity(size.div_ceil(3) * 4);
    let mut encoder = EncoderWriter::new(output, &STANDARD);
    let mut hash = Sha256::new();
    hash.update(magic);
    encoder.write_all(&magic).map_err(|_| MediaError::ReadFailure)?;
    let mut remaining = size - magic.len();
    let mut scratch = [0u8; 32 * 1024];
    while remaining > 0 {
        let count = remaining.min(scratch.len());
        let chunk = &mut scratch[..count];
        read_exact_checked(&mut reader, chunk)?;
        hash.update(&*chunk);
        encoder.write_all(chunk).map_err(|_| MediaError::ReadFailure)?;
        remaining -= count;
    }
    let mut extra = [0u8; 1];
    loop {
        match reader.read(&mut extra) {
            Ok(0) => break,
            Ok(_) => return Err(MediaError::InvalidDocument),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(MediaError::ReadFailure),
        }
    }
    let actual: [u8; 32] = hash.finalize().into();
    if actual != expected_sha256 {
        return Err(MediaError::InvalidDocument);
    }
    encoder.finish().map_err(|_| MediaError::ReadFailure)
}

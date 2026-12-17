// Package media is a network-free candidate for bounded document preparation.
// It does not parse PDF structure or provide any transport functionality.
package media

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
)

const MaxDocumentBytes = 2 * 1024 * 1024

var ErrDocument = errors.New("document integrity or size check failed")
var ErrRead = errors.New("document read failed")

// EncodePDF verifies the declared size, PDF magic and SHA-256 before returning
// encoded bytes. The reader must be subject to a caller-owned time limit.
func EncodePDF(r io.Reader, size int64, digest [32]byte) ([]byte, error) {
	if r == nil || size < 5 || size > MaxDocumentBytes {
		return nil, ErrDocument
	}
	var magic [5]byte
	if _, err := io.ReadFull(r, magic[:]); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, ErrDocument
		}
		return nil, ErrRead
	}
	if string(magic[:]) != "%PDF-" {
		return nil, ErrDocument
	}
	var output bytes.Buffer
	output.Grow(base64.StdEncoding.EncodedLen(int(size)))
	encoder := base64.NewEncoder(base64.StdEncoding, &output)
	hash := sha256.New()
	writer := io.MultiWriter(hash, encoder)
	if _, err := writer.Write(magic[:]); err != nil {
		return nil, ErrRead
	}
	// LimitReader prevents the declared size from being exceeded, even by a
	// malformed source. The one extra byte is checked separately, never encoded.
	limit := &io.LimitedReader{R: r, N: size - int64(len(magic))}
	var scratch [32 * 1024]byte
	if _, err := io.CopyBuffer(writer, limit, scratch[:]); err != nil {
		return nil, ErrRead
	}
	if limit.N != 0 {
		return nil, ErrDocument
	}
	var extra [1]byte
	if n, err := io.ReadFull(r, extra[:]); n != 0 || !errors.Is(err, io.EOF) {
		if n != 0 {
			return nil, ErrDocument
		}
		return nil, ErrRead
	}
	if !bytes.Equal(hash.Sum(nil), digest[:]) {
		return nil, ErrDocument
	}
	if err := encoder.Close(); err != nil {
		return nil, ErrRead
	}
	return output.Bytes(), nil
}

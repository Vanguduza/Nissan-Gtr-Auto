package media

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"testing"
)

type chunkReader struct {
	reader *bytes.Reader
	chunk  int
}

func (r chunkReader) Read(p []byte) (int, error) {
	if len(p) > r.chunk {
		p = p[:r.chunk]
	}
	return r.reader.Read(p)
}
func fixture(n int) []byte {
	p := make([]byte, n)
	copy(p, "%PDF-")
	for i := 5; i < n; i++ {
		p[i] = byte(i % 251)
	}
	return p
}
func TestParity(t *testing.T) {
	for _, n := range []int{5, 6, 7, 8191, 8192, 8193, 32767, 32768, 32769, MaxDocumentBytes} {
		p := fixture(n)
		want := base64.StdEncoding.EncodeToString(p)
		sum := sha256.Sum256(p)
		for _, chunk := range []int{3, 4096, 32768} {
			got, err := EncodePDF(chunkReader{bytes.NewReader(p), chunk}, int64(n), sum)
			if err != nil || string(got) != want {
				t.Fatalf("size %d chunk %d: %v", n, chunk, err)
			}
		}
	}
}
func TestReject(t *testing.T) {
	p := fixture(64)
	sum := sha256.Sum256(p)
	badHash := sum
	badHash[0] ^= 1
	badHeader := append([]byte(nil), p...)
	badHeader[0] = '!'
	for _, tt := range []struct {
		name   string
		data   []byte
		size   int64
		digest [32]byte
	}{
		{"short", p[:63], 64, sum}, {"extra", p, 63, sum}, {"bad header", badHeader, 64, sha256.Sum256(badHeader)},
		{"bad hash", p, 64, badHash}, {"tiny", p, 4, sum}, {"oversize", p, MaxDocumentBytes + 1, sum},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := EncodePDF(bytes.NewReader(tt.data), tt.size, tt.digest)
			if got != nil || !errors.Is(err, ErrDocument) {
				t.Fatalf("unexpected result: len=%d err=%v", len(got), err)
			}
		})
	}
}

type errorReader struct{}

func (errorReader) Read([]byte) (int, error) { return 0, io.ErrClosedPipe }
func TestReadFailure(t *testing.T) {
	got, err := EncodePDF(errorReader{}, 5, [32]byte{})
	if got != nil || !errors.Is(err, ErrRead) {
		t.Fatal("expected sanitized read failure")
	}
}
func BenchmarkEncodePDF2MiB(b *testing.B) {
	p := fixture(MaxDocumentBytes)
	sum := sha256.Sum256(p)
	b.SetBytes(int64(len(p)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		got, err := EncodePDF(bytes.NewReader(p), int64(len(p)), sum)
		if err != nil || len(got) != base64.StdEncoding.EncodedLen(len(p)) {
			b.Fatal("bad result")
		}
	}
}

// Same size, header and digest checks, but retains an entire raw input buffer.
// This is a synthetic comparison baseline, not upstream GOWS code.
func BenchmarkBufferAll2MiB(b *testing.B) {
	p := fixture(MaxDocumentBytes)
	sum := sha256.Sum256(p)
	b.SetBytes(int64(len(p)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		raw, err := io.ReadAll(io.LimitReader(bytes.NewReader(p), int64(len(p))+1))
		if err != nil || len(raw) != len(p) || !bytes.HasPrefix(raw, []byte("%PDF-")) || sha256.Sum256(raw) != sum {
			b.Fatal("bad input")
		}
		out := make([]byte, base64.StdEncoding.EncodedLen(len(raw)))
		base64.StdEncoding.Encode(out, raw)
		if len(out) != base64.StdEncoding.EncodedLen(len(p)) {
			b.Fatal("bad output")
		}
	}
}

# Native media candidates (not a transport service)

These isolated Go and Rust libraries investigate bounded document preparation for the hybrid WAHA/GOWS architecture. They contain no protocol implementation, network listener, credentials, session state or outbound messaging. WAHA remains the integration framework; neither candidate is connected to production. A PDF magic check is not a full PDF parser or malware scanner.

## Contract

Input is a caller-owned, deadline-bounded reader, verified declared size (5 bytes to 2 MiB), and authoritative expected SHA-256 digest. Both implementations stream through a 32 KiB scratch buffer into a pre-sized base64 output, reject short/extra input and bad magic/digest, and return encoded bytes only after integrity verification. No unverified output or input-derived error text is returned. A caller must still enforce read deadlines and a bounded concurrency budget.

## Evidence

Go 1.23.2, linux/amd64, AMD EPYC 9V74, synthetic 2 MiB input, three 500 ms benchmark runs. Median streaming 3.161795 ms/op, 2,835,940 allocated bytes/op, 12 allocs/op. Median synthetic bounded read-all baseline 9.254497 ms/op, 13,392,258 allocated bytes/op, 33 allocs/op. Streaming is about 2.93x faster and allocates 78.8% fewer bytes per operation for this workload. Allocated bytes are not peak RSS. The baseline is not upstream GOWS. The earlier Deno ARM64 benchmark measured encoding alone, so it cannot be directly ranked against these results.

Go parity, six rejection subcases, read failure and race-instrumented tests passed locally; file hashes match the worktree. Rust source has equivalent tests and a synthetic benchmark, but was not compiled on the development hosts. The direct dependencies are exact-version candidates, not a qualified dependency inventory; retain a reviewed Cargo.lock and assess transitive dependencies before admission. No unsafe Rust is permitted in the local crate. CI is restricted to native candidate tests and synthetic benchmarks on hosted x64 and ARM64 runners with read-only repository permissions.

## Reproduce

Go: from go/, use `GOTOOLCHAIN=local GOPROXY=off go test -race ./...` and `go test -run '^$' -bench=. -benchmem -benchtime=500ms -count=3`.

Rust: from rust/, resolve and review the dependency lock, then use `cargo test --locked --release` and `cargo run --locked --release --example benchmark`. Compare on the same hardware before deciding whether a native component is justified.

Do not promote either candidate solely from these measurements. Integration would require a bounded, authenticated application-owned boundary, end-to-end output parity, failure and memory tests, supply-chain review, and improvement over the current Deno native fast path under identical representative workloads. No independent session, provider switching or additional WhatsApp protocol ownership is proposed.

## Hosted qualification results

GitHub Actions run 48645878352, source fa817b618a1882c79008e3a8fda04fa786854445: both native-candidates jobs completed successfully (AMD64 job 149507732010; ARM64 job 149507732699). Both Go unit suites and both Rust suites passed; each Rust suite ran three tests with zero failures. Go and Rust benchmark output also passed byte-parity checks. Median synthetic 2 MiB size/hash/base64 results:

| Runner | Go streaming | Go read-all | Rust streaming | Rust read-all |
|---|---:|---:|---:|---:|
| AMD64 | 2.858 ms | 3.105 ms | 2.184 ms | 2.247 ms |
| ARM64 | 2.905 ms | 3.156 ms | 5.997 ms | 6.071 ms |

Hosted Go allocation medians are about 2.836 MB/op streaming versus 7.504 MB/op read-all (62.2% fewer allocated bytes); 12 versus 29 allocs/op. The larger local 1.23.2 improvement was environment-specific. Rust is not uniformly faster: on the ARM64 runner it took about 2.06x as long as Go streaming. Keep Go as the candidate for this workload on the target ARM64 platform; do not force Rust into the delivery path. These are component benchmarks, not GOWS/WAHA throughput or end-to-end measurements.

Both uploaded Cargo.lock artifacts have the same archive SHA-256 f7d4d49f278eca002e36049f88510b4cae23e92962c6007c6dae7cf8b999f46f. The ARM64 artifact was downloaded from the successful run and retained; future CI uses the lock rather than regenerating it. Dependency provenance and security review before release remain outstanding.

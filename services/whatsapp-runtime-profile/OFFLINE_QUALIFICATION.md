# WAHA ARM64 offline qualification

Use this profile to rehearse installing a candidate image before introducing an account, ingress rules or credentials. The runner builds from the recorded WAHA commit, checks the embedded GOWS binary, and tests the authenticated session API before and after a restart. The two results are attached to the workflow run.

1. Compare the candidate archive with the SHA-256 published by the originating workflow. Compare its image ID and platform with the recorded metadata after loading.
2. Set `GTR_WAHA_LOCAL_IMAGE` to the exact locally verified ARM64 image and `GTR_WAHA_OFFLINE_API_KEY` to a disposable key.
3. Start it with `docker compose -f services/whatsapp-runtime-profile/compose.offline.yml up -d`. The profile allocates its own sessions volume and disables network access, automatic session start, logs containing pairing QR codes, and media downloads.
4. Run the smoke check with `docker compose -f services/whatsapp-runtime-profile/compose.offline.yml exec -T waha node < services/whatsapp-runtime-profile/verify_waha_unlinked.cjs`. Restart the service and repeat the same check.
5. Remove the disposable profile with `docker compose -f services/whatsapp-runtime-profile/compose.offline.yml down --volumes` after confirming its project and volume names.

This rehearsal uses a fresh disposable volume. A controlled linked-account test requires its own encrypted session storage and provider-accessible network. The application worker must reach WAHA through an authenticated private HTTPS origin before it can qualify a linked session. Keep the public webhook route and the private management API on their respective access paths.

[WAHA storage reference](https://waha.devlike.pro/docs/how-to/storages/) · [WAHA configuration reference](https://waha.devlike.pro/docs/how-to/config/)

## Private outbound proxy

The transport worker uses a private HTTPS origin to reach the loopback WAHA listener. Render the candidate with `scripts/render_waha_private_proxy.py`. Give it the exact private listener address, source address of the authorised Edge caller, certificate hostname and file locations, WAHA loopback port, and WAHA session name. Validate the candidate against an isolated Nginx before adding it to the service configuration.

The proxy accepts the three exact session health reads and the text/PDF submission routes. The worker must validate the certificate for the configured hostname, and WAHA validates its API key. Session administration, pairing and public webhooks use separate routes. The proxy never retries an upstream submission. Give a dedicated WAHA instance ownership of its single linked session.

Run `bash services/whatsapp-runtime-profile/test_waha_private_proxy.sh` on isolated ARM64 infrastructure with the existing `nginx:1.28-alpine` image. The test uses a disposable certificate, network namespace and simulated WAHA backend. The host installs no system package and the fixture sends no WhatsApp traffic.

[NGINX address allow and deny reference](https://nginx.org/en/docs/http/ngx_http_access_module.html)

## Linked staging and session recovery

The separate `compose.linked-staging.yml` profile publishes the private management interface only on loopback. Supply the verified image, a SHA-512 WAHA API key hash, and an existing dedicated session directory on encrypted storage. Owner and permissions must match the runtime user. Use `scripts/verify_waha_linked_staging.py --expected-image-id <verified-id>` to compare the locally loaded image to its independent import receipt and check the directory permissions. Deploy the private HTTPS proxy only on an approved caller network. Reserve the authorised Edge caller address so a container recreation preserves the allow rule. Pair only the designated staging account and verify its actual identity before enabling the database binding.

Take a backup only after the corresponding engine stops. Import the recovery public key into the backup identity's keyring and verify the complete fingerprint through the recovery process. Keep the recovery private key on the authorised recovery system. Protect the storage that holds the encrypted archive and retain its SHA-256 in the recovery record.

```sh
python3 scripts/waha_session_archive.py backup <stopped-session-directory> <new-archive.gpg> --recipient <recovery-key-fingerprint>
sha256sum <new-archive.gpg>
python3 scripts/waha_session_archive.py restore <new-archive.gpg> <new-private-restore-root> --sha256 <recorded-hash>
```

The restore places the checked session data under the new root's `sessions` directory. Perform the restore on encrypted storage. Keep the original instance stopped while qualifying a recovered session to preserve exclusive ownership. The fixture uses synthetic bytes and a temporary recovery key. Restoration of actual linked credentials still needs a controlled staging exercise.

## Experimental ARM64 dependency comparison

Run 48956263794 built and booted both implementations on the same ARM64 runner. Both used the same digest-verified GOWS v1.0.50 binary and passed the authenticated WAHA API smoke without linked sessions.

| Measure | Reference | Lean experiment |
|---|---:|---:|
| Docker image size | 2,153,240,470 bytes | 1,825,576,607 bytes |
| Installed Node name/version entries | 1,402 | 1,002 |
| Single idle container memory sample | 302.2 MiB | 300.4 MiB |

The measured size decreased 15.2%. Inventory comparison found 400 removals and zero introduced name/version entries. Linked-session, media and workload testing remain required before selecting the lean image. [Comparison receipt](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/48956263794)

### Legacy Node license metadata

The seven lean inventory entries with no simple `license` field were checked against their exact npm distribution archives. Registry integrity metadata matched all seven archives. The packaged license text gives the following results. `pause` carries the MIT text in its packaged README.

| Package | Packaged license | Tarball SHA-256 |
|---|---|---|
| async 0.2.10 | MIT | `46869f9efcfc4045217c7730f65a81f85b518a0765d14f931ddb70581afb644c` |
| busboy 1.6.0 | MIT | `819382c071f2c537cc46c805e3cbb4d335aee8c430f81723a76f128cc8560828` |
| passport-strategy 1.0.0 | MIT | `f915fe20ada19b9abc95a0e5f113d666964d922c8ec97f283ae00ece4df3c920` |
| pause 0.0.1 | MIT | `d37b84046db0c28c9768be649e8f02bd991ede34b276b5dba7bade23b523235e` |
| qrcode-terminal 0.12.0 | Apache-2.0 | `3a6260c4e0d80bd527a3f930e90ea2348c03646621f25aa0bd960ee205a0a706` |
| querystring 0.2.0 | MIT | `79485dacb8b7be756ad05a9e3fc8ec61c2c3701827d2d294c5be0f995797f06b` |
| streamsearch 1.1.0 | MIT | `d914d0a943464622a932ee9602bf523bd4fe649dd443689057c0ade0be4aa9a8` |

Evidence receipts are `a5488e270d7d01b8422ea3ec` for inventory comparison, `056a769fa8554a2a220033d1` for npm integrity and license texts, and `05e3ddf1a2d086366e125ee1` for the packaged README. Source records are available from the [npm registry](https://registry.npmjs.org/).

### Experimental ARM64 archive and exact npm advisory scan

- Actions run [48956970408](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/48956970408) independently imported the experimental WAHA 2026.11.1 / GOWS image, rejected anonymous session access, and reported zero configured and zero linked sessions. Import receipt artifact 16609451826 recorded image ID `sha256:9b6de4019aa4e5d25b4b714b6cb3107d9e532141a1b9e0b4422c11a09e234910` and image size 1,825,576,607 bytes.
- Archive artifact 16608684977 is 694,203,657 bytes. GitHub reported outer archive digest `sha256:c3b8a964c7a35c2a1cf33755b47dbe43c49d2a6e74d1270115759fdf6a845295` and expiration 19 December 2026 at 11:23:32 Africa/Harare. Independent import verified the manifest and running image, as recorded by TetherBound job `djob_c83ad8d8e87a37bf26ab5ad3`.
- The exact lean npm inventory had SHA-256 `20903c6a14cc5bc352ae7ec37c2e0575b5351379902be9531184595629ae311b` in both runs (jobs `djob_7b84e45f95aac29d6216fc29` and `djob_b97f6961430d99d483935d5a`). Run `python3 services/whatsapp-runtime-profile/check_package_advisories.py lean-node.json --enrich` against that inventory to reproduce the query against contemporary OSV metadata.
- OSV associated 242 distinct advisory IDs with 58 of the 1,002 installed name/version pairs. Enrichment on 12 December 2026 reported 6 Critical, 103 High, 112 Moderate, 21 Low and zero withdrawn IDs. The final exact-archive scan and count reconciliation succeeded (job `djob_6a0dbf659dab5ae11fd83c19`). Critical matches spanned `cross-spawn`, `fast-xml-parser`, `mongodb`, `protobufjs`, `proxy-addr`, and `tar` (independent job `djob_7b84e45f95aac29d6216fc29`). Findings are exact-version inventory matches. Advisory imports and runtime reachability still require review. The scan covers npm only. Go modules, runtime, OS packages, possible aliases, and affected paths still require separate qualification before any promotion.

The separate npm-remediation comparison applies a Yarn 4.17.1 lockfile patch to the pinned WAHA source. It upgrades six installed name/version pairs within their major versions. The patch keeps the original reference and lean archive recipes available for comparison. The generated lock SHA-256 is `772e57242c070212713c9fd99e6dd6f08760b3e1693426c6817ce1e8355f0c08` and the patch reproduced that lock in an independent application check (TetherBound receipt `a00718ac00bd248ab5bbe8fd`). The workflow checks installed replacements, authenticates the isolated API and rescans the exact installed inventory. MongoDB 6.9.0 and tar 6.2.1 remain on their existing major versions in this experiment. Their fixed artifacts require a separate compatibility review. No linked provider session participates in this comparison.

The GOWS profiling job additionally retains Go build metadata from the checksum-verified executable for each architecture. The inventory records the exact standard-library release, effective module versions after replacement, and any unversioned modules. The Go OSV request path was verified with a two-package public fixture (TetherBound receipt `70128641338c13b0c46b4e92`). The WAHA image comparison exports the distribution and installed binary and source package versions from the actual image. The resulting inventories cover the Node package tree, Go binary, and Debian package surface for follow-up SBOM and advisory review.

Hosted ARM64 runs 48959044656 and 48959598350 passed authenticated offline startup and confirmed all six input-version replacements. The updated image inventory had 1,000 npm entries, 56 matching entries and 238 distinct advisory IDs. Severity was 2 Critical, 105 High, 111 Moderate and 20 Low. The remaining Critical entries were `mongodb@6.9.0` and `tar@6.2.1`. The first remediation image measured 1,835,793,775 bytes. The second run exported 354 installed Debian 12 package rows. The experiment has no linked provider and its High matches still require detailed comparison and review. Receipts `853be102e78187266676f1cf` and `2e86a347f1d9a870b872bc7c`.

GOWS run 48959598258 verified both released executables and produced matching Go 1.26.10 inventories. Each contained 45 versioned entries including the standard library, three matched entries, eight distinct OSV IDs without a database severity field, and one unversioned main module. Median idle RSS was 54,636 KiB on ARM64 and 60,036 KiB on AMD64, over 21 samples per architecture. Receipt `4a38c11ea6e5fc2345615e43`. The OSV results are inventory matches. Further module and linked-session qualification remains open.

The exact Debian 12 remediation image inventory maps 354 installed binaries to 255 source name/version pairs. The OSV query returned 953 distinct advisory IDs associated with 99 source pairs on 12 December 2026. The exact-source intake and sparse pagination tests passed (six Python tests including profiler regression). The scanner follows per-query OSV pagination and retains exact source versions including Debian epochs. Reproduce it with `python3 check_package_advisories.py npm-remediation-dpkg.tsv --ecosystem Debian:12 --dpkg-tsv`. Receipts `e6d2ebfa4fd0d6d260fd24bb` and `a55496ab27543625d6ae7c99`. This count includes advisory metadata matches, with vulnerability alias reconciliation, affected paths and fixed OS base review still open.

### Remaining npm major-version experiment

A separate experiment locks MongoDB 7.8.0 and consolidates the two tar major lines on tar 7.5.19. Yarn 4.17.1 resolved the exact upstream-derived lock with lifecycle scripts disabled (receipt `4e30f1953baa532598d88227`). Applying the patch to the prior same-major resolution files independently reproduced lock SHA-256 `4903cb62fcb58f6eed730829fdf61be3865cfaa9af1bf023f8236bed2ad38398` (receipt `1a80c1989b308e59680549cf`). The standalone ARM64 workflow checks compilation, offline WAHA startup, the unchanged GOWS binary, MongoDB BSON conversion, archive round trip, and the installed inventory. MongoDB server operations and linked WhatsApp qualification are separate tests. Hosted ARM64 run 49041174644 passed all stages. Image `sha256:1b1f19c719abc7b6e0c37d03c9d984a3167984c4bf597b0881c32c597d974b3a` measured 1,832,541,341 bytes. The authenticated offline API confirmed zero linked sessions and rejected anonymous session access. The installed inventory contained 998 entries. OSV returned 226 IDs across 55 entries, with zero Critical, 98 High, 108 Moderate and 20 Low matches. Local package smoke receipt `649a6da2dcff5a3f76307dc2` and hosted receipt `51a3be9d4d4c4c322704f27b`.

The follow-up workflow generates an SPDX JSON SBOM using pinned Syft 1.57.2 and verifies that it records the matched npm versions plus Go and Debian packages. It exports the exact experiment image with a SHA-256 manifest and checks the archive, image identity, and authenticated unlinked startup on a separate ARM64 runner. The archive retains the experimental label while advisory and linked-session review remains open.

The next experiment targets eight installed npm versions with higher advisory counts while preserving their major versions. The candidate scan checked exact public registry versions and received no OSV matches for the eight chosen replacements. A newer tar v7 still returned High matches, and the proposed MCP update introduced a major Hono dependency, so those changes remain outside this trial. The regenerated lock matches SHA-256 `25b4e26329b60258a9598b1ac549b56e2e9bfc4534d763511de63c67e41a9cc6`. Candidate scan receipt `65cff88ea7e1daa4a41bed5a`, resolution receipt `e8b2dff7c85b1575bdc5ff8b`, independent lock check `95b395eedd182766f8c89b04`. The final installed-image scan and compatibility tests are required to measure the net change.

The follow-up ARM64 build 49042488592 produced image ID `sha256:b0df2c609fac81e44fff854a509170cc6f4e78d9e2ad3989954186d52fa4462e` at the same measured size as the first trial. Its SPDX 2.3 inventory contains 1,684 package records and was retained with SHA-256 `3567e58e1f09e2544b86f6457a221abc326ed3d3b473e2802d6731c3d7a9612c` (receipt `1d5d6f15f7c07fe7b096ce82`). The differing image IDs establish that independent rebuilds are not yet byte-identical. The next build pins both Linux ARM64 base-image manifests after independently checking their public registry index digests (receipt `fd63b7f697b6e66c3cd48abd`). Debian package inputs still come from the upstream Dockerfile's configured repositories.

Independent import in run 49042488592 matched the exact image ID and authenticated offline startup. Artifact 16645319927 contains the 696,678,197-byte archive ZIP and expires on 20 December 2026 at 01:56:27 Africa/Harare. GitHub reported ZIP digest `sha256:6afced58889d72e0fd8b11958a04cea4149adc746e45afb26cfdb61b10224f05`. The inner compressed image hash is `ea17da3941b09cf9d7cd0101aa01ae62c801b276cc174d3708a874e4fd27a5c9` (independent import receipt `79e621bcf23dd5ba0650428d`).

Pinned-base ARM64 run 49043371737 passed the eight additional dependency replacements, SPDX generation and independent image import. OSV returned 147 distinct npm IDs across 47 of 993 installed package versions: zero Critical, 56 High, 79 Moderate and 12 Low. The independently imported image was `sha256:335ffa92a78c0d777253def0bda18bae013a2bd54b8959c3ddbf9be08a356d3a`. Archive artifact 16646650074 is 696,792,485 bytes and expires 20 December 2026 at 02:06:45 Africa/Harare. Its compressed image SHA-256 is `9b9a9065b3a54c86a74c980f3bb9ac9f4882dc307d940b13985a0343eb48d3e6`. Receipt `d05b78ec1d50c7d489495c7a`. Remaining High findings, Debian source versions and live linked operations need further qualification.

The current image's 354 Debian binary names and versions matched the earlier exact dpkg inventory exactly (receipt `8b09af1f362edc7d237be83a`). For its 255 source names, the Debian Bookworm tracker snapshot `4f4b590a147cacec398ed5e6185d13b7aadd56c84d81d0baa7559183f8668533` reported 956 open records, 12 undetermined, and nine issues where installed versions predated a recorded fix. The latter nine map to four source packages: libzstd, PAM, util-linux and zlib (receipt `85c054c54504ec5433682263`). Official ARM64 indexes offered all 14 corresponding binary versions (receipt `b018f9f8466ee4ac595ffac7`). The next isolated image explicitly pins those binaries and rechecks the installed source versions with Debian's tracker. This version comparison does not measure runtime reachability.

Node tar 8.1.8 passed the isolated archive round-trip fixture (receipt `17118f13bc6f280118b698ba`). The Yarn 4.17.1 trial independently reproduced lock SHA-256 `cbc591149dcde501624cbee3bfe05ff99ed4243c1f81faa5ab508c7d03c9ef99` (receipts `789d04822013720a869b1c45` and `a1c01337495f436a64103859`). Full WAHA compilation and verification against the exact installed package inventory remain part of the hosted run.

The 14 pinned Debian updates passed full ARM64 build, exact installed-version checks, SPDX and independent import in 49070069542. The same Debian tracker snapshot reported zero installed source versions below a recorded fix, compared with nine earlier, with 956 open and 12 undetermined entries unchanged. The independently imported image was `sha256:79aa6c7664941e42c4ab271f166f33e723ef5928419bd8914abb6faa11a5b62e`, compressed SHA-256 `0c8a69ad10aeffbcf8c0d539b64c5f9b6f66a3b186135d181db0452e05418c5b` (receipt `7841a11ab9f4fbd630b327c7`).

The tar 8 trial failed the full WAHA dependency build in 49070313340 with Yarn native build failures in grpc-tools, bufferutil and msgpackr-extract (receipt `ac59dba894880f93fb5de66a`). The workflow retains tar 7.5.19 as its tested default. The tar 8 patch is retained as experiment evidence for dependency-specific diagnosis.

The tagged GOWS release binary records clean source revision `b4ef66df58ab5454151b662d81c3f31174e22491` and Go 1.26.10. The same upstream source is available under src/ in gows-plus. The new isolated ARM64 trial uses pinned Go 1.26.10 and 1.26.12 images and the same protobuf generators to compare a source rebuild against x/net 0.65.0. Its native tests and profiling run with networking disabled after module retrieval. It does not replace the official GOWS executable.

Run 49070654038 rebuilt both GOWS binaries from the same clean source, passed upstream tests with networking disabled, and collected 21 idle samples per binary on one ARM64 runner. Median RSS was 55,360 KiB for Go 1.26.10 and 55,104 KiB for Go 1.26.12 with x/net 0.65.0. Both reported four goroutines and zero measured idle CPU over the sample window. The full binary-inventory advisory comparison moved from eight distinct OSV IDs to two, both attached to the unchanged AWS SDK v1.55.8. The candidate binary SHA-256 is `54370b5f9d5f60b73cb38d040c25534201a2a14f489c208c5775bfbcb9eb5520` (receipt `046fa53525b8238c5667bfcd`). The comparison does not establish active-session compatibility, and the installed experiment still uses the official upstream release binary.

### Rebuilt GOWS inside the verified WAHA image

[ARM64 compatibility run 49071278804](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/49071278804)
passed the source comparison and composed-image offline integration jobs. It
replaced only the GOWS executable in the exact archive from run 49070069542.
The embedded executable matched SHA-256
`54370b5f9d5f60b73cb38d040c25534201a2a14f489c208c5775bfbcb9eb5520`.
The disposable image ID was
`sha256:8b3ca0e7531e5b5d503c8b49e073419216f54e71080c85f89b8cd1197971f298`.
The receipt reported WAHA 2026.11.1 CORE, GOWS on Linux ARM64, denied
anonymous session access, and zero linked sessions. The distributed installation
archive still contains the official GOWS release binary. Linked protocol operation
and active-session performance remain open.

### Non-root WAHA installation archive

[ARM64 run 49072367517](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/49072367517)
built and independently imported the non-root WAHA archive. The build verified
a healthy listener, a non-root runtime, a writable private session volume, the
official embedded GOWS executable and authenticated offline API access. The
independent importer recorded image ID
`sha256:2d5f27ad394ed09a06c8b9e6f00a48f4910d77148e1fccbea46192a85f59a6ce`
and archive SHA-256
`9b023eb00fd71965360f8bc197b12b8cc7aad6caa01214414aba874a443d4dc2`.
GitHub artifact 16658622414 was available at verification and expires at
07:40 Harare time on 20 December 2026.

[ARM64 run 49072367514](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/49072367514)
also rebuilt and tested GOWS as a non-root build user and passed offline WAHA API
compatibility against the earlier archived WAHA image.

The staging preflight checks the imported image ID and tests the actual
container user against the mode-0700 bind mount. It creates and removes one
empty file in a disposable network-disabled container. Unit tests and a
disposable local ARM64 Docker probe verified that an inaccessible directory
is rejected. The production host reported 2.5 GiB available on its shared
system and Docker filesystem and no separate session storage device was visible
at the time of inspection. Receipts b766cda35bf6219966a52d63,
40cc440db98e513b1e95c32a and 19be2b19b6c6189563a5582a. A later exact
reading recorded 2,193,829,888 free bytes on the Docker filesystem, and Docker
reported zero reclaimable image data and no build cache. Receipts
5f1f20acbd590744e809e599 and d488cd259788d25280b635ef.

[ARM64 run 49096447142](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/49096447142)
passed both pinned Go source builds and the offline WAHA check against the
independently imported non-root installation archive. The rebuild reproduced
binary SHA-256
`9d76fa8803cc434640872ab3847c8890b4b9e8919797c78dfd23407718b681c7`
from run 49072367514. The disposable composed image was
`sha256:4b435ee202e2f524fae23f6920df51eb2a3bde54f6c661132a09ac21baa45603`.
The check verified a healthy listener, a non-root runtime, private session
directory access, authenticated WAHA 2026.11.1 API access and denial of
anonymous session access. It used zero linked sessions.
[Checkov run 49096460118](https://github.com/Vanguduza/Nissan-Gtr-Auto/actions/runs/49096460118)
passed with both explicit base image pins, non-root runtime users and fixed
workflow artifact inputs.

The latest 21-sample idle comparison in 49096447142 recorded baseline and
candidate median RSS of 55,064 and 55,148 KiB, with four goroutines and zero
reported idle CPU in each 5.01-second window. The prior paired measurement
showed the small RSS difference in the opposite direction. These runs establish
offline startup compatibility and do not show a repeatable idle RSS advantage.

### Production storage preflight (13 December 2026)

A fresh read-only TetherBound inventory found 2,146,156,544 available bytes
on van-trading-core root (receipt e83e36de7cb146a1389b64ca). The only
persistent block disk is the 50 GiB system disk (41c2fb6e1fc1383e573952e4).
Docker reports 27/27 active images and 37/37 active containers, no image
reclaimable bytes and no build cache (3bb338c39359bd31228d5a80).
No separate persistent session filesystem was discovered. The candidate
archive ZIP 16658622414 is 701,585,872 bytes, expires 20 December 2026
05:40:22 UTC, and has GitHub archive digest
sha256:d9452eb8718f1975074847f442bb01df2b74f185ac725da8b3edb1ff40304fc2.
The embedded image checksum and exact image ID are distinct from the ZIP
digest and are recorded above.

The new read-only capacity checker, scripts/verify_waha_staging_storage.py,
requires explicit byte budgets for peak image import, archive staging,
rollback, session growth and filesystem reserve. It groups actual directories
by filesystem device, counts shared free space only once, rejects a session
filesystem shared with the system or image store, and verifies canonical
mode-0700 archive and session paths. A separate Docker/containerd filesystem
is conservatively budgeted for the full image allocation on each. The
operator must determine the actual runtime paths and import budget from
the exact image, including peak temporary allocations; no particular
byte budget is asserted as sufficient. The checker does not mount, format,
delete or provision storage, nor verify encryption or actual runtime UID
access. Use it before fetching the archive, then use the existing linked
staging preflight to verify image identity and non-root write access.

Six local Python storage tests passed (0f27a14594a0fa1dc5bf861b);
the hybrid regression workflow now runs these tests. This is a preventive
qualification improvement, not evidence of production capacity or installation.

### Single-disk host adaptation without external block storage (17 December 2026)

Owner constraint confirmed on 17 December 2026: attaching an additional cloud
block volume to van-trading-core is currently unavailable. To preserve strict
filesystem device (`st_dev`) isolation so runaway WhatsApp session storage can
never exhaust `/` or Docker storage on a single-disk host:

1. Core ERP deployment (Supabase PostgreSQL/Edge Functions, Vercel Web, Paynow,
   search indexers, and signed Android/iOS apps) proceeds independently with
   `WAHA_*_ENABLED` flags defaulting to off.
2. When staging WAHA on the single-disk host, `scripts/provision_waha_loopback_session.py`
   verifies aggregate `/` free space (`--plan`, non-root) including the unallocated
   backing-file cost, image extraction, rollback margin and system reserve before
   allocating physical blocks up front via `os.posix_fallocate` (never sparse),
   formatting `ext4 -m 0`, and mounting with `loop,nodev,nosuid,noexec` and mode `0700`.
3. `scripts/verify_waha_staging_storage.py` retains mandatory distinct-device
   isolation (`sessions not in {root, docker, containerd}`) and supports explicit
   `--session-reserve-bytes` and `--loopback-backing-bytes` budgets.

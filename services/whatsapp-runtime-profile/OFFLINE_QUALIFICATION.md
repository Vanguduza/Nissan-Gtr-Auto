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

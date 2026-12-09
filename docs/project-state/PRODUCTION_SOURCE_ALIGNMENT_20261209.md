# Production application source alignment — 2026-12-09

Canonical production source: Vanguduza/Nissan-Gtr-Auto, refs/heads/main. The reviewed consolidation candidate 830285ffc0c38c00396b8f9667729bc2ffabb073 is the parent of this focused source-policy change. All application ancestor pins and prior reconciliation evidence remain unchanged. This change does not publish a live deployment, switch endpoint traffic, sign an app, or modify provider credentials.

| Application lane | Source contract |
|---|---|
| Web (customer, staff, POS) | Vercel production Git metadata must name repository ID 1308612796, main, and a full SHA. Preview and local build fixtures remain testable. Enable Vercel system environment variables and keep Production branch tracking on main. |
| Android customer | Signed APK/AAB workflow only runs on main; Gradle and release manifest independently require current published main SHA, clean ledger-verified source. |
| Android management phone/tablet and integrated POS | Same signed-release source check, both variants; never revive standalone POS. |
| Android delivery | Same signed-release source check. |
| iOS customer | Physical-device Release configuration and exported IPA provenance require current published main SHA and clean ledger-verified source; simulator-only CI and Debug remain testable. |
| Backend and supporting services | Build artifacts and operational migrations from the consolidated main revision; existing independent production acceptance and installation procedures retained. |

The production source guard reads the canonical public Git remote ref, rather than a stale local ref or branch name. It fails closed if the published source has moved or is unavailable. Production signing and distribution remain subject to the existing signing identity, configuration, security and native compatibility requirements. No deployment/release control is removed.

Legacy push-only CI references are removed from current workflow definitions; normal PR validation stays active. Windows checkout defaults to main and updates it fast-forward-only; perform development on a separate branch and submit a PR. Preserve old branch history rather than merging superseded source or using it for releases. Historical branch workflow copies are not rewritten by this change; the GitHub default branch and repository-level production environment restrictions require separate hosting settings verification.

The existing Vercel main automatic-deployment hold is retained while consolidation is separate from live transition. Latest observed Vercel production record is from main at 9d46b90720fd1dd6f3b886d4638562a063ea8b7d (not the updated candidate). A source-aligned build is not evidence of an installed update: signed mobile artifacts, device distribution, and actual web promotion require separate receipts.

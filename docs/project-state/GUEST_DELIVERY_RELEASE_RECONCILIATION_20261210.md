# Guest delivery source reconciliation — 2026-12-10

PR 103's tested head 1b4a031bae6b8fe212c5bc8c055a446ef220d752 passed all six PR workflows. GitHub merged it as 726f3391d37921c1dd620a2e6c67f97d3934d697 with first parent 17651ef71e98d70e5af492b9da7110c4bf3010e7.
Both trees are b0a40d3b758f8ede2f408cc56f3087fdeb2ca467, but the merge's first parent is not an ancestor of the PR head. Project Truth Autolog 48528467214 and Guard 48528467281 failed. The historical merge is not a qualified production source; its original ledger and CI evidence remain unchanged.

The new delivery browser acceptance branch is based directly on the published merge. It contains actual form hardening, referral session gating and isolated browser tests covering fee recalculation, address submission, token-scoped receipt recovery and account access boundaries. Hooks record these changes against their actual parents. Do not release until the new candidate has passed the unchanged canonical guard, CI and production-source verification. No ledger records have been removed or retroactively relabelled.

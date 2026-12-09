# Provenance digest reconciliation — 2026-12-09

The existing commit 9a4e3367e721421c436c4278a05f7950cc221715 has source parent
ff178984f44767162389f5682fcafcd8d855da1e and tree
d250bf535a8a43659f880e3b7737bd625c00c134. Its original receipt is preserved.
The Project Truth Guard and Autolog failures (PR workflow runs 48303524065
and 48303524071) remain historical evidence, not passing CI results.

An isolated full-history checkout reproduced the mismatch. The exact binary
diff of the ten non-ledger files was compared using the original Git command
with seven-character and eight-character object abbreviations. Only the
object identifier abbreviation in index lines differed; the patch content was
identical. SHA-256:

- Seven characters (matches the recorded receipt):
  ee03060749d939a5a48693042db84849eab78d9f278b9e721ea0810da664b078
- Eight characters (full-history checkout default):
  3a595bb330b8442d4be0e76150e200cadeac42695f4cc424b2da0b1a711e766f
- Full object identifiers:
  d7f64550b059984d9fd528337f6e0309ab218c0639e9990ab6ae7142da8360f6

New schema-2 records hash the complete binary diff with full object IDs.
Schema-1 verification is unchanged; unknown versions are rejected.
Parent, exact file list, append-only ledger, LAST_CHANGE equality,
merge-tree/ancestry and release-lineage checks are retained. No old record
has been overwritten or declared a passing historical CI result. This
correction neither changes a production target nor authorizes a release.

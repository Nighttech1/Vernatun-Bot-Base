# Vernatun encrypted participant backup

Only age ciphertext and nonsecret snapshot metadata belong in this repository.
`latest.age` is the current encrypted snapshot. Git history retains older
encrypted versions; there is no automatic history deletion or 30-day pruning.

Recovery requires the private age identity kept OFF the VPS and OFF GitHub.
Download the desired commit, verify status.json SHA256, decrypt off the VPS,
then follow RESTORE.md inside the authenticated archive. Never restore directly
over a working database: validate first in an isolated PostgreSQL 15 instance.

This is a participant/database/state backup, not a complete server/media image.
Separate PostgreSQL and CSV snapshots have a documented capture window.

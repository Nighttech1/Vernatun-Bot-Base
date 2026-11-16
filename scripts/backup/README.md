# Daily encrypted participant backup

Standalone operations code, outside the bot. Installing or running it does not
restart the bot, migrate PostgreSQL, write fake registrations or send messages.

## Installed layout

- Code: `/opt/vernatun-participants-backup/{backup.py,validate_restore.py}`.
- Public configuration: `/etc/vernatun-backup/config.json` from
  `config.example.json`, root-owned and not writable by group/others.
- Public age recipient: `/etc/vernatun-backup/age-recipient.txt`.
- Repository-scoped writable deploy key: `/etc/vernatun-backup/github-deploy-key`,
  mode0600; pinned `/etc/vernatun-backup/known_hosts` and strict `ssh_config`.
- Ciphertext-only Git tree: `/var/lib/vernatun-participants-backup/repository`.
- Local nonsecret status and last confirmed ciphertext:
  `/var/lib/vernatun-participants-backup/state`.
- Plaintext private staging: `/run/vernatun-participants-backup/run-<uuid>`.
  Deployment must verify `/run` is tmpfs and has adequate free space. Staging
  directories are0700, files0600, removed on normal completion/failure; validated
  owned stale run directories are cleaned at the next start. SIGKILL/power loss
  cleanup is not guaranteed, and secure erasure on storage is not claimed.

The private age identity is generated and retained ONLY on the recovery PC under
`D:\Infinity_server\Backups\Vernatun\Recovery`, with owner-only ACL. Its exact
protected filename is recorded by provisioning. It must never be copied to the
VPS, GitHub, service logs, repository or package. Losing it loses the ability to
decrypt all snapshots encrypted to that public recipient. Keep a separate
user-controlled protected copy.

Prerequisites: Python3.11+ with system timezone data, Node with the existing bot's
trusted dotenv dependency, Docker, source container `vernatun-postgres` with
PostgreSQL15 `pg_dump`/`pg_restore`, trusted Git and age. Host PostgreSQL18 tools
are deliberately not used. Source local Unix-socket authentication is used;
database passwords never appear in CLI arguments or logs. Missing authentication
fails instead of weakening the source server's access rules.

## Included data and consistency

A full custom-format PostgreSQL15 dump includes all current application tables,
schema and sequences. Schema definitions contain no application token/password
columns. The bot `.env` is parsed narrowly by existing dotenv: only database
identity and explicit state-path override keys leave that parser, never its
password or unrelated secrets. No shell source/eval.

Selected files are an explicit allowlist in `STATE_FILES`: mandatory users.csv,
optional broadcast_stats.csv and complete JSONL journal, invitation poll index,
audience/latest/history/last-announcement metadata, guest-intro and new-member
welcome dedup state. Configured overrides must remain under this bot's data
directory. Symlinks, special files, incomplete journal lines, invalid/empty
required member CSV, duplicate IDs, unexpected headers and oversized packages
fail closed. Nothing recursively scans other project directories. Images,
audio/video, HTML previews, old proof packets, vocabulary caches, bot `.env`,
SSH/OAuth/age identities and proxy/Codex configuration are excluded. This is not
a complete media/server image. A recovered local-image-only announcement needs
its media restored or recreated separately before sending.

PostgreSQL uses pg_dump's consistent transaction snapshot. Manifest table counts,
sorted COPY-row SHA256 and user role/XP aggregates derive from **the captured
dump itself**, using matching pg_restore15, not later live SELECT counts. Each
file is read through an opened regular descriptor and checked for size/mtime
changes. CSV/state files are copied after the dump, so this is not a global
cross-store transaction. Capture timestamps are recorded and recovery must
conservatively reconcile newer private registrations rather than invent consent.

The authenticated inner archive contains `database.dump`, `RESTORE.md`,
`manifest.json` and `state/<canonical-file-name>`. Manifest records original
relative selected-file paths, exact bytes/hashes/counts and missing optional
state. Empty required state is not silently replaced with a sample database.
Selected plaintext is capped64MiB, a state file32MiB, encrypted Git artifact80MiB.
Oversize fails; records are not silently dropped to fit GitHub's file limit.

## Publication, retry and daily schedule

Only `latest.age`, a five-field-safe nonsecret `status.json`, and static README
are staged by exact filename, **after** age succeeds and its header/size/hash
validate. Plaintext dump/tar/manifest/contacts never enter the Git working tree,
index or objects. The remote must equal
`git@github.com:Nighttech1/Vernatun-Bot-Base.git`; pinned SSH and one-repository
deploy key are required. There is no force-push or history rewrite. Existing
foreign paths/dirty worktrees/diverged branches fail rather than overwrite them.

Normal updates fetch and fast-forward. Push retries are bounded to three, with
remote commit confirmation even after an uncertain push response. A clean local
encrypted commit ahead of remote can be resumed after validating tracked paths,
age header and metadata hash. On a pre-commit failure only the three owned paths
and their index entries are restored, never HEAD or unrelated files. Last-success
and `last-confirmed.age` update only after remote commit verification; failed
attempts retain the prior confirmed backup and write only safe local failure
status. Logs show fixed categories and run/commit timestamps, not raw CLI stderr.

The timer runs at03:00 **Europe/Moscow** every day with `Persistent=true`, no
multi-hour jitter. A missed run is attempted when the timer/machine returns.
An initial manual run does not suppress that day's scheduled fresh snapshot.
`flock` prevents overlapping runs; the oneshot has a20-minute upper bound.
This is not an external monitor proving detection of a completely dead VPS.

The current tree contains one latest snapshot. Git history retains previous
encrypted snapshots without automatic30-day deletion. Repository growth must be
reviewed over time; rotation is a separate deliberate decision, not a force-push.
Select an older commit to recover an earlier day.

## Recovery drill

1. Download `latest.age` and `status.json` from the same exact GitHub commit on
   the recovery PC. Verify the ciphertext SHA256 against status.json.
2. Decrypt **off the VPS**, using the locally protected identity:
   `age --decrypt --identity <local-identity> --output snapshot.tar.gz latest.age`.
3. Run `python validate_restore.py --archive snapshot.tar.gz --extract-to <new-empty-private-directory>`.
   Validation rejects traversal, symlinks, unexpected/duplicate tar members and
   mismatched inner hashes before extraction. Do not extract blindly with tar.
4. Restore database.dump using PostgreSQL15 into a genuinely new throwaway
   PostgreSQL15 container with `--network none`, no published ports, a unique
   disposable volume and no bot. Never attach a live volume. Restore with
   `pg_restore --exit-on-error --no-owner --no-privileges` to that isolated DB.
5. Produce plain data SQL from that restored database using matching `pg_dump
   --data-only`; save it in protected drill staging. Run the validator again with
   `--archive snapshot.tar.gz --sql-file restored-data.sql` to compare every table
   count/COPY-row digest and users role/XP totals to the captured manifest.
   CSV/state hashes and member unique counts are checked independently.
6. Real production recovery is a separate explicitly approved cutover, preceded
   by backups of current state, new credentials and reconciliation of records
   newer than the snapshot. Do not overwrite current registrations with an old
   CSV or infer private consent from group profiles.

No container/volume cleanup uses Docker prune or broad wildcard deletes. The
operator verifies exact drill-owned names and removes only those disposable
resources after saving proof. This code never decrypts on the VPS or receives the
private identity. Unit fixtures do not replace the real remote-download/decrypt/
isolated-restore evidence required by Client acceptance.

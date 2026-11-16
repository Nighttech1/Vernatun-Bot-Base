#!/usr/bin/env python3
"""Encrypted participant snapshots. Plaintext never enters the Git working tree."""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tarfile
import time
import uuid
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

REMOTE = "git@github.com:Nighttech1/Vernatun-Bot-Base.git"
TRACKED = ("latest.age", "status.json", "README.md")
MAX_CIPHER_BYTES = 80 * 1024 * 1024
MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_PACKAGE_BYTES = 64 * 1024 * 1024
PUBLIC_ERRORS = set("""command_unavailable_or_timeout unsafe_configuration unexpected_repository invalid_configuration invalid_container unsafe_staging_location database_settings_unavailable invalid_database_settings state_path_outside_data state_symlink_rejected required_state_missing state_unreadable state_type_or_size_rejected state_changed_during_copy invalid_state_payload invalid_user_role_in_dump incomplete_database_dump postgres_version_unavailable postgres_major_mismatch database_dump_failed invalid_or_oversized_dump postgres_restore_unavailable postgres_restore_major_mismatch database_dump_validation_failed database_validation_output_oversized package_oversized recipient_unavailable invalid_age_recipient encryption_failed ciphertext_size_invalid ciphertext_header_invalid unsafe_git_credential_path unsafe_git_key_permissions git_failed remote_unavailable unexpected_remote_ref push_failed push_not_confirmed unsafe_repository_path unexpected_repository_contents repository_not_clean repository_diverged unexpected_tracked_paths unrecognized_pending_history ciphertext_validation_failed commit_failed backup_already_running unsafe_stale_staging backup_internal_failure backup_interrupted""".split())
STATE_FILES = (
    ("users.csv", "BROADCASTER_USERS_CSV", True),
    ("broadcast_stats.csv", "BROADCASTER_STATS_CSV", False),
    ("broadcast_stats.journal.jsonl", "BROADCASTER_STATS_JOURNAL", False),
    ("invite_poll_index.json", "BROADCASTER_POLL_INDEX", False),
    ("invite_audience_mode.json", "BROADCASTER_INVITE_AUDIENCE", False),
    ("latest_invite_broadcast.json", "BROADCASTER_LATEST_BROADCAST", False),
    ("invite_broadcast_history.json", "BROADCASTER_BROADCAST_HISTORY", False),
    ("last_meeting_announce.json", "BROADCASTER_LAST_ANNOUNCE_META", False),
    ("guest_private_intro_seen.json", "GUEST_PRIVATE_INTRO_SEEN", False),
    ("new-member-welcome-state.json", None, False),
)
SETTINGS_KEYS = [key for _, key, _ in STATE_FILES if key]
REPOSITORY_README = """# Vernatun encrypted participant backup

Only age ciphertext and nonsecret snapshot metadata belong in this repository.
`latest.age` is the current encrypted snapshot. Git history retains older
encrypted versions; there is no automatic history deletion or 30-day pruning.

Recovery requires the private age identity kept OFF the VPS and OFF GitHub.
Download the desired commit, verify status.json SHA256, decrypt off the VPS,
then follow RESTORE.md inside the authenticated archive. Never restore directly
over a working database: validate first in an isolated PostgreSQL 15 instance.

This is a participant/database/state backup, not a complete server/media image.
Separate PostgreSQL and CSV snapshots have a documented capture window.
"""
RESTORE_README = """# Isolated recovery

1. Obtain latest.age and status.json from the same GitHub commit. Verify the
   ciphertext SHA256. Keep the private age identity only on the recovery PC.
2. Run age --decrypt --identity <protected-local-identity> --output snapshot.tar.gz latest.age.
3. Validate the archive paths, manifest and hashes with validate_restore.py
   before extraction. Extract only into a NEW private empty directory.
4. Use PostgreSQL 15 pg_restore, not an older major. Provision a NEW isolated
   PostgreSQL 15 container with --network none and NO published ports. Do not
   mount any production volume or run the bot. Restore database.dump with
   --exit-on-error --no-owner --no-privileges to that disposable database.
5. Compare restored table COPY counts/digests and users roles/XP aggregates to
   manifest.json database_snapshot. Confirm exact selected CSV hashes/counts.
6. Future production cutover requires an explicit operator decision, backups
   of current live state, reconciliation of newer records and new credentials.
   Never copy an old CSV over newer registrations blindly or fabricate consent.

PostgreSQL is a transaction-consistent dump. CSV/state files were captured after
the dump, individually from opened regular files. They are NOT one cross-store
transaction: registrations can occur between captures. Reconcile the separate
stores conservatively. Media, tokens, .env, SSH/OAuth/age identities and server
configuration are excluded. A saved announcement may reference excluded local
media; regenerate/recover that media separately before sending it.
"""


class BackupError(Exception):
    """A fixed public category, never raw subprocess output or credentials."""


def public_category(error):
    return str(error) if str(error) in PUBLIC_ERRORS else "backup_internal_failure"


def now_utc():
    return datetime.now(timezone.utc).isoformat()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        with open(temporary, "x", encoding="utf-8") as handle:
            os.chmod(temporary, 0o600)
            json.dump(value, handle, ensure_ascii=False, sort_keys=True, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def ensure_private_dir(path):
    path = Path(path).absolute()
    current = Path(path.anchor)
    for component in path.parts[1:]:
        current = current / component
        if current.is_symlink():
            raise BackupError("unsafe_staging_location")
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    info = path.stat()
    if not path.is_dir() or info.st_mode & 0o077 or (hasattr(os, "getuid") and info.st_uid != os.getuid()):
        raise BackupError("unsafe_staging_location")
    return path


class CommandRunner:
    def run(self, args, *, input=None, stdout=None, env=None, timeout=180):
        clean = {"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root", "LANG": "C.UTF-8"}
        clean.update(env or {})
        try:
            return subprocess.run(args, input=input, stdout=stdout or subprocess.PIPE,
                                  stderr=subprocess.PIPE, env=clean, timeout=timeout, check=False)
        except (OSError, subprocess.TimeoutExpired):
            raise BackupError("command_unavailable_or_timeout") from None


def checked(runner, args, category, **kwargs):
    result = runner.run(args, **kwargs)
    if result.returncode != 0:
        raise BackupError(category)
    return result.stdout or b""


def load_config(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o022:
        raise BackupError("unsafe_configuration")
    config = json.loads(path.read_text(encoding="utf-8"))
    if config.get("remote", REMOTE) != REMOTE:
        raise BackupError("unexpected_repository")
    for key in ("bot_dir", "env_file", "repo_dir", "state_dir", "staging_root", "recipient_file", "ssh_key", "known_hosts"):
        if not isinstance(config.get(key), str) or not Path(config[key]).is_absolute():
            raise BackupError("invalid_configuration")
    config.setdefault("age_bin", "/usr/bin/age")
    config.setdefault("git_bin", "/usr/bin/git")
    config.setdefault("docker_bin", "/usr/bin/docker")
    config.setdefault("node_bin", "/usr/bin/node")
    config.setdefault("postgres_container", "vernatun-postgres")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", config["postgres_container"]):
        raise BackupError("invalid_container")
    repo, staging = Path(config["repo_dir"]).resolve(), Path(config["staging_root"]).resolve()
    if repo == staging or repo in staging.parents or staging in repo.parents:
        raise BackupError("unsafe_staging_location")
    config.setdefault("ssh_config", "/etc/vernatun-backup/ssh_config")
    return config


def read_bot_settings(config, runner):
    # Existing trusted dotenv parser, never eval/source an .env shell program.
    script = """import fs from 'node:fs';import{createRequire}from'node:module';
const req=createRequire(process.argv[1]+'/package.json');
const e=req('dotenv').parse(fs.readFileSync(process.argv[2]));
const u=new URL(e.DATABASE_URL);if(!['postgres:','postgresql:'].includes(u.protocol))throw Error();
if(!['localhost','127.0.0.1','[::1]','::1'].includes(u.hostname)||(u.port&&u.port!=='5432'))throw Error();
const allowed=JSON.parse(process.argv[3]);const paths={};for(const key of allowed)if(e[key]?.trim())paths[key]=e[key].trim();
console.log(JSON.stringify({user:decodeURIComponent(u.username),database:decodeURIComponent(u.pathname.slice(1)),paths}));"""
    raw = checked(runner, [config["node_bin"], "--input-type=module", "-e", script,
                          config["bot_dir"], config["env_file"], json.dumps(SETTINGS_KEYS)], "database_settings_unavailable")
    try:
        settings = json.loads(raw)
        if any(not re.fullmatch(r"[A-Za-z0-9_]+", settings[key]) for key in ("user", "database")):
            raise ValueError()
        if set(settings.get("paths", {})) - set(SETTINGS_KEYS):
            raise ValueError()
        return settings
    except (ValueError, KeyError, TypeError):
        raise BackupError("invalid_database_settings") from None


def read_regular_snapshot(path, root, required):
    path, root = Path(path), Path(root).resolve()
    try:
        relative = path.relative_to(root)
    except ValueError:
        raise BackupError("state_path_outside_data") from None
    current = root
    for component in relative.parts:
        current = current / component
        if current.is_symlink():
            raise BackupError("state_symlink_rejected")
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except FileNotFoundError:
        if required:
            raise BackupError("required_state_missing") from None
        return None
    except OSError:
        raise BackupError("state_unreadable") from None
    with os.fdopen(descriptor, "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_FILE_BYTES:
            raise BackupError("state_type_or_size_rejected")
        payload = handle.read(MAX_FILE_BYTES + 1)
        after = os.fstat(handle.fileno())
        if len(payload) > MAX_FILE_BYTES or info.st_size != len(payload) or info.st_mtime_ns != after.st_mtime_ns:
            raise BackupError("state_changed_during_copy")
    return payload


def validate_state(name, payload):
    try:
        text = payload.decode("utf-8-sig")
        if name.endswith(".json"):
            json.loads(text)
        elif name.endswith(".jsonl"):
            if text and not text.endswith("\n"):
                raise ValueError()
            for line in text.splitlines():
                if line.strip():
                    json.loads(line)
        elif name.endswith(".csv"):
            rows = list(csv.DictReader(io.StringIO(text)))
            if any(None in row or any(value is None for value in row.values()) for row in rows):
                raise ValueError()
            if name == "users.csv":
                reader = csv.DictReader(io.StringIO(text))
                if reader.fieldnames != ["user_id", "username", "first_name", "joined_date"]:
                    raise ValueError()
                ids = [row["user_id"] for row in rows]
                if not ids or any(not re.fullmatch(r"[1-9]\d*", value or "") for value in ids) or len(set(ids)) != len(ids):
                    raise ValueError()
                return {"rows": len(rows), "unique_ids": len(set(ids))}
            return {"rows": len(rows)}
        return None
    except (UnicodeError, ValueError, KeyError, csv.Error):
        raise BackupError("invalid_state_payload") from None


def database_copy_manifest(sql):
    """Count/hash COPY rows from THIS captured dump, never unrelated live SELECTs."""
    tables, table, columns, count, copied_rows = {}, None, [], 0, []
    sequences = {}
    users = {"rows": 0, "xp_sum": 0, "roles": {}}
    for line in sql.splitlines(keepends=True):
        if table is not None:
            if line.rstrip(b"\r\n") == b"\\.":
                tables[table] = {"rows": count, "copy_sha256": sha256(b"".join(sorted(copied_rows)))}
                table = None
                continue
            count += 1
            copied_rows.append(line)
            if table == "public.users":
                values = line.rstrip(b"\r\n").split(b"\t")
                users["rows"] += 1
                if "xp" in columns:
                    users["xp_sum"] += int(values[columns.index("xp")])
                if "role" in columns:
                    role = values[columns.index("role")].decode("ascii")
                    if role not in ("member", "moderator", "admin"):
                        raise BackupError("invalid_user_role_in_dump")
                    users["roles"][role] = users["roles"].get(role, 0) + 1
            continue
        match = re.match(rb"COPY ([A-Za-z0-9_.\"]+) \((.*?)\) FROM stdin;", line)
        if match:
            table = match[1].decode("ascii").replace('"', '')
            columns = [part.strip().strip('"') for part in match[2].decode("ascii").split(",")]
            count, copied_rows = 0, []
        sequence = re.match(rb"SELECT pg_catalog\.setval\('([^']+)', (-?\d+), (true|false)\);", line)
        if sequence:
            sequences[sequence[1].decode("ascii")] = {"last_value": int(sequence[2]), "is_called": sequence[3] == b"true"}
    if table is not None or "public.users" not in tables or "public._prisma_migrations" not in tables:
        raise BackupError("incomplete_database_dump")
    if users["rows"] < 1:
        raise BackupError("incomplete_database_dump")
    return {"tables": tables, "users": users, "sequences": sequences,
            "source": "Counts, sorted COPY-row hashes and sequence state from captured PostgreSQL15 custom dump"}


def collect_snapshot(config, staging, runner):
    staging = Path(staging)
    snapshot = staging / "snapshot"
    snapshot.mkdir(mode=0o700)
    started = now_utc()
    settings = read_bot_settings(config, runner)
    docker = [config["docker_bin"], "exec", config["postgres_container"]]
    version = checked(runner, docker + ["pg_dump", "--version"], "postgres_version_unavailable").decode("ascii", errors="replace")
    if not re.search(r"\b15\.", version):
        raise BackupError("postgres_major_mismatch")
    dump = snapshot / "database.dump"
    dump_started = now_utc()
    with open(dump, "xb") as handle:
        checked(runner, docker + ["pg_dump", "--username=" + settings["user"], "--dbname=" + settings["database"],
                                  "--format=custom", "--no-owner", "--no-privileges"], "database_dump_failed", stdout=handle, timeout=300)
    dump_completed = now_utc()
    if not 5 < dump.stat().st_size <= MAX_PACKAGE_BYTES:
        raise BackupError("invalid_or_oversized_dump")
    dump_bytes = dump.read_bytes()
    if not dump_bytes.startswith(b"PGDMP"):
        raise BackupError("invalid_or_oversized_dump")
    restore_version = checked(runner, docker + ["pg_restore", "--version"], "postgres_restore_unavailable")
    if not re.search(rb"\b15\.", restore_version):
        raise BackupError("postgres_restore_major_mismatch")
    sql_path = staging / "captured-dump-copy.sql"
    with open(sql_path, "xb") as handle:
        checked(runner, [config["docker_bin"], "exec", "-i", config["postgres_container"], "pg_restore",
                        "--data-only", "--no-owner", "--no-privileges", "--file=-"],
                "database_dump_validation_failed", input=dump_bytes, stdout=handle, timeout=300)
    if sql_path.stat().st_size > MAX_PACKAGE_BYTES:
        raise BackupError("database_validation_output_oversized")
    db_snapshot = database_copy_manifest(sql_path.read_bytes())
    sql_path.unlink()
    manifest = {"version": 1, "run_id": staging.name, "started_utc": started,
                "postgres_major": 15, "database_snapshot": db_snapshot, "files": [], "absent": [],
                "database_capture": {"started_utc": dump_started, "completed_utc": dump_completed},
                "consistency": "PostgreSQL transaction snapshot; subsequent individually intact file snapshots, not one global transaction",
                "excluded": [".env and credentials", "SSH/OAuth/age identities", "Codex/proxy state", "generated media and old proof artifacts", "other projects"]}
    files = {"database.dump": dump_bytes, "RESTORE.md": RESTORE_README.encode()}
    data_root = Path(config["bot_dir"]).resolve() / "data"
    manifest["source_boundaries"] = {"postgres_container": config["postgres_container"], "database": settings["database"],
                                     "state_root": str(data_root), "state_paths": {}}
    for name, env_key, required in STATE_FILES:
        candidate = settings["paths"].get(env_key) if env_key else None
        if name == "broadcast_stats.journal.jsonl" and not candidate:
            stats_path = settings["paths"].get("BROADCASTER_STATS_CSV", str(data_root / "broadcast_stats.csv"))
            candidate = re.sub(r"\.csv$", "", stats_path, flags=re.I) + ".journal.jsonl"
        if name == "invite_broadcast_history.json" and not candidate:
            latest_path = settings["paths"].get("BROADCASTER_LATEST_BROADCAST", str(data_root / "latest_invite_broadcast.json"))
            candidate = str(Path(latest_path).parent / name)
        source = Path(candidate) if candidate else data_root / name
        if not source.is_absolute():
            source = Path(config["bot_dir"]) / source
        # Normalize traversal BEFORE containment, but preserve symlinks for rejection.
        source = Path(os.path.abspath(source))
        payload = read_regular_snapshot(source, data_root, required)
        if payload is None:
            manifest["absent"].append("state/" + name)
            continue
        counts = validate_state(name, payload)
        selected = "state/" + name
        files[selected] = payload
        manifest["source_boundaries"]["state_paths"][selected] = str(source.relative_to(data_root)).replace(os.sep, "/")
        if counts:
            manifest.setdefault("state_counts", {})[selected] = counts
    if sum(map(len, files.values())) > MAX_PACKAGE_BYTES:
        raise BackupError("package_oversized")
    for relative, payload in files.items():
        target = snapshot / relative
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if relative != "database.dump":
            target.write_bytes(payload)
        os.chmod(target, 0o600)
        manifest["files"].append({"path": relative, "bytes": len(payload), "sha256": sha256(payload)})
    manifest["completed_utc"] = now_utc()
    manifest["completed_moscow"] = datetime.now(ZoneInfo("Europe/Moscow")).isoformat()
    atomic_json(snapshot / "manifest.json", manifest)
    archive = staging / "snapshot.tar.gz"
    with tarfile.open(archive, "w:gz") as handle:
        for item in sorted(snapshot.rglob("*")):
            if item.is_file():
                handle.add(item, arcname=str(item.relative_to(snapshot)).replace(os.sep, "/"), recursive=False)
    os.chmod(archive, 0o600)
    return archive, manifest


def encrypt_package(config, archive, cipher, runner):
    recipient_path = Path(config["recipient_file"])
    if recipient_path.is_symlink() or not recipient_path.is_file():
        raise BackupError("recipient_unavailable")
    recipient = recipient_path.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"age1[0-9a-z]{58}", recipient):
        raise BackupError("invalid_age_recipient")
    checked(runner, [config["age_bin"], "--recipient", recipient, "--output", str(cipher), str(archive)], "encryption_failed", timeout=180)
    cipher = Path(cipher)
    if cipher.is_symlink() or not cipher.is_file() or not 100 < cipher.stat().st_size <= MAX_CIPHER_BYTES:
        raise BackupError("ciphertext_size_invalid")
    with open(cipher, "rb") as handle:
        if handle.read(22) != b"age-encryption.org/v1\n":
            raise BackupError("ciphertext_header_invalid")
    os.chmod(cipher, 0o600)
    return {"bytes": cipher.stat().st_size, "sha256": sha256(cipher.read_bytes())}


def git_environment(config):
    for key in ("ssh_key", "known_hosts", "ssh_config"):
        target = Path(config[key])
        if target.is_symlink() or not target.is_file() or target.stat().st_mode & 0o022:
            raise BackupError("unsafe_git_credential_path")
    if Path(config["ssh_key"]).stat().st_mode & 0o077:
        raise BackupError("unsafe_git_key_permissions")
    command = "ssh -F " + shlex.quote(config["ssh_config"])
    return {"GIT_SSH_COMMAND": command, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"}


def git(config, runner, arguments, category="git_failed"):
    return checked(runner, [config["git_bin"], "-C", config["repo_dir"], *arguments], category, env=git_environment(config), timeout=120).decode("utf-8", errors="strict").strip()


def remote_head(config, runner):
    lines = git(config, runner, ["ls-remote", "--heads", "origin", "refs/heads/main"], "remote_unavailable").splitlines()
    if not lines:
        return None
    if len(lines) != 1 or not re.fullmatch(r"[0-9a-f]{40}\s+refs/heads/main", lines[0]):
        raise BackupError("unexpected_remote_ref")
    return lines[0].split()[0]


def validate_committed_snapshot(config, runner, commit, expected_metadata):
    # A clean-looking working tree is not proof of what Git will transmit:
    # skip-worktree/assume-unchanged may hide different committed blob bytes.
    # Check the actual HEAD tree and bounded blobs, not just filesystem copies.
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise BackupError("unrecognized_pending_history")
    entries = git(config, runner, ["ls-tree", "-r", commit]).splitlines()
    names = []
    for entry in entries:
        match = re.fullmatch(r"100644 blob [0-9a-f]{40}\t([^\t\r\n]+)", entry)
        if not match:
            raise BackupError("unexpected_tracked_paths")
        names.append(match.group(1))
    if len(names) != len(TRACKED) or set(names) != set(TRACKED):
        raise BackupError("unexpected_tracked_paths")
    contents = {}
    limits = {"latest.age": MAX_CIPHER_BYTES, "status.json": 4096, "README.md": len(REPOSITORY_README.encode("utf-8"))}
    for name in TRACKED:
        reference = commit + ":" + name
        size = git(config, runner, ["cat-file", "-s", reference])
        if not size.isdecimal() or not 0 < int(size) <= limits[name]:
            raise BackupError("ciphertext_validation_failed")
        if name == "latest.age" and int(size) <= 100:
            raise BackupError("ciphertext_validation_failed")
        contents[name] = checked(runner, [config["git_bin"], "-C", config["repo_dir"], "show", reference],
                                 "git_failed", env=git_environment(config), timeout=120)
        if len(contents[name]) != int(size):
            raise BackupError("ciphertext_validation_failed")
    try:
        metadata = json.loads(contents["status.json"].decode("utf-8"))
    except (ValueError, UnicodeError):
        raise BackupError("ciphertext_validation_failed") from None
    if not isinstance(metadata, dict):
        raise BackupError("ciphertext_validation_failed")
    validate_public_metadata(metadata, contents["latest.age"])
    if metadata != expected_metadata or contents["README.md"] != REPOSITORY_README.encode("utf-8"):
        raise BackupError("unexpected_repository_contents")


def publish_current_commit(config, runner, metadata):
    commit = git(config, runner, ["rev-parse", "HEAD"])
    validate_committed_snapshot(config, runner, commit, metadata)
    for attempt in range(3):
        remote = remote_head(config, runner)
        if remote == commit:
            return commit
        # This workflow creates one encrypted commit then immediately publishes
        # it. A later run resumes that commit first. Extra unpublished ancestors
        # are foreign history and must never sneak removed plaintext into a push.
        revision = [commit, "^" + remote] if remote else [commit]
        count = git(config, runner, ["rev-list", "--count", *revision])
        if count != "1":
            raise BackupError("unrecognized_pending_history")
        try:
            git(config, runner, ["push", "origin", commit + ":refs/heads/main"], "push_failed")
        except BackupError:
            pass
        if remote_head(config, runner) == commit:
            return commit
        if attempt < 2:
            time.sleep(2)
    raise BackupError("push_not_confirmed")


def validate_public_metadata(metadata, payload):
    if set(metadata) != {"version", "run_id", "snapshot_utc", "bytes", "sha256"} or metadata.get("version") != 1:
        raise BackupError("ciphertext_validation_failed")
    if not re.fullmatch(r"run-[0-9a-f]{32}", str(metadata.get("run_id", ""))) or \
       not re.fullmatch(r"[0-9a-f]{64}", str(metadata.get("sha256", ""))) or \
       metadata.get("bytes") != len(payload) or len(str(metadata.get("snapshot_utc", ""))) > 64:
        raise BackupError("ciphertext_validation_failed")
    try:
        datetime.fromisoformat(metadata["snapshot_utc"])
    except (ValueError, TypeError):
        raise BackupError("ciphertext_validation_failed") from None
    if not payload.startswith(b"age-encryption.org/v1\n") or sha256(payload) != metadata["sha256"]:
        raise BackupError("ciphertext_validation_failed")


def record_success(config, metadata, commit):
    success = {**metadata, "commit": commit, "confirmed_utc": now_utc()}
    state = Path(config["state_dir"])
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    temp = state / (".confirmed-" + uuid.uuid4().hex + ".age")
    shutil.copyfile(Path(config["repo_dir"]) / "latest.age", temp)
    os.chmod(temp, 0o600)
    os.replace(temp, state / "last-confirmed.age")
    atomic_json(state / "last-success.json", success)
    return success


def prepare_repository(config, runner):
    repo = ensure_private_dir(config["repo_dir"])
    if repo.is_symlink() or (repo / ".git").is_symlink():
        raise BackupError("unsafe_repository_path")
    if not (repo / ".git").exists():
        if any(repo.iterdir()):
            raise BackupError("unexpected_repository_contents")
        git(config, runner, ["init", "--initial-branch=main"])
        git(config, runner, ["remote", "add", "origin", REMOTE])
    if git(config, runner, ["remote", "get-url", "origin"]) != REMOTE:
        raise BackupError("unexpected_repository")
    git(config, runner, ["config", "user.name", "Vernatun participant backup"])
    git(config, runner, ["config", "user.email", "vernatun-backup@localhost"])
    git(config, runner, ["config", "core.hooksPath", "/dev/null"])
    if git(config, runner, ["status", "--porcelain", "--untracked-files=all"]):
        raise BackupError("repository_not_clean")
    tracked = git(config, runner, ["ls-files"]).splitlines()
    if set(tracked) - set(TRACKED) or any((repo / name).is_symlink() for name in TRACKED):
        raise BackupError("unexpected_tracked_paths")
    head_result = runner.run([config["git_bin"], "-C", config["repo_dir"], "rev-parse", "--verify", "HEAD"], env=git_environment(config), timeout=30)
    local = head_result.stdout.decode().strip() if head_result.returncode == 0 else None
    remote = remote_head(config, runner)
    if local and not remote:
        old_meta = json.loads((repo / "status.json").read_text())
        validate_public_metadata(old_meta, (repo / "latest.age").read_bytes())
        if (repo / "README.md").read_text() != REPOSITORY_README:
            raise BackupError("unexpected_repository_contents")
        commit = publish_current_commit(config, runner, old_meta)
        record_success(config, old_meta, commit)
    if remote and local != remote:
        git(config, runner, ["fetch", "origin", "main"])
        if not local:
            git(config, runner, ["checkout", "-B", "main", "FETCH_HEAD"])
        else:
            ancestor = runner.run([config["git_bin"], "-C", config["repo_dir"], "merge-base", "--is-ancestor", local, remote], env=git_environment(config), timeout=30)
            if ancestor.returncode == 0:
                git(config, runner, ["merge", "--ff-only", "FETCH_HEAD"])
            else:
                pending = runner.run([config["git_bin"], "-C", config["repo_dir"], "merge-base", "--is-ancestor", remote, local], env=git_environment(config), timeout=30)
                if pending.returncode != 0:
                    raise BackupError("repository_diverged")
                # Resume a prior committed-but-unconfirmed encrypted snapshot.
                old_meta = json.loads((repo / "status.json").read_text())
                validate_public_metadata(old_meta, (repo / "latest.age").read_bytes())
                if (repo / "README.md").read_text() != REPOSITORY_README:
                    raise BackupError("unexpected_repository_contents")
                commit = publish_current_commit(config, runner, old_meta)
                record_success(config, old_meta, commit)
    tracked = git(config, runner, ["ls-files"]).splitlines()
    if set(tracked) - set(TRACKED):
        raise BackupError("unexpected_tracked_paths")


def publish_ciphertext(config, cipher, public_metadata, runner):
    prepare_repository(config, runner)
    repo = Path(config["repo_dir"])
    cipher = Path(cipher)
    if not cipher.is_file() or cipher.is_symlink() or not 100 < cipher.stat().st_size <= MAX_CIPHER_BYTES:
        raise BackupError("ciphertext_size_invalid")
    payload = cipher.read_bytes()
    validate_public_metadata(public_metadata, payload)
    previous = {name: (repo / name).read_bytes() if (repo / name).exists() else None for name in TRACKED}
    old_head = runner.run([config["git_bin"], "-C", config["repo_dir"], "rev-parse", "--verify", "HEAD"], env=git_environment(config), timeout=30)
    old_commit = old_head.stdout.decode().strip() if old_head.returncode == 0 else None
    try:
        (repo / "latest.age").write_bytes(payload)
        (repo / "status.json").write_text(json.dumps(public_metadata, sort_keys=True, indent=2) + "\n", encoding="utf-8")
        (repo / "README.md").write_bytes(REPOSITORY_README.encode("utf-8"))
        git(config, runner, ["add", "--", *TRACKED])
        git(config, runner, ["commit", "-m", "Encrypted participant snapshot " + public_metadata["run_id"]], "commit_failed")
    except Exception:
        current = runner.run([config["git_bin"], "-C", config["repo_dir"], "rev-parse", "--verify", "HEAD"], env=git_environment(config), timeout=30)
        current_commit = current.stdout.decode().strip() if current.returncode == 0 else None
        if current_commit == old_commit:
            # Restore only this operation's three owned paths, never move HEAD.
            if old_commit:
                git(config, runner, ["restore", "--staged", "--source=HEAD", "--", *TRACKED])
            else:
                git(config, runner, ["rm", "--cached", "--ignore-unmatch", "--", *TRACKED])
            for name, old in previous.items():
                if old is None:
                    (repo / name).unlink(missing_ok=True)
                else:
                    (repo / name).write_bytes(old)
        raise
    commit = publish_current_commit(config, runner, public_metadata)
    return record_success(config, public_metadata, commit)


class BackupLock:
    def __init__(self, path):
        self.path, self.handle = Path(path), None

    def __enter__(self):
        import fcntl
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.path.is_symlink():
            raise BackupError("unsafe_staging_location")
        descriptor = os.open(self.path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
        self.handle = os.fdopen(descriptor, "a")
        os.chmod(self.path, 0o600)
        try:
            fcntl.flock(self.handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.handle.close()
            raise BackupError("backup_already_running") from None
        return self

    def __exit__(self, *_):
        self.handle.close()


def run_backup(config, runner=None):
    runner = runner or CommandRunner()
    state = Path(config["state_dir"])
    state = ensure_private_dir(state)
    staging_root = ensure_private_dir(config["staging_root"])
    if staging_root.is_symlink() or state.is_symlink():
        raise BackupError("unsafe_staging_location")
    with BackupLock(staging_root / "backup.lock"):
        # Fixed owned names only. No broad recursive cleanup of arbitrary data.
        for stale in staging_root.glob("run-*"):
            if stale.is_symlink() or not stale.is_dir() or not re.fullmatch(r"run-[0-9a-f]{32}", stale.name) or \
               stale.stat().st_mode & 0o077 or stale.stat().st_dev != staging_root.stat().st_dev or \
               (hasattr(os, "getuid") and stale.stat().st_uid != os.getuid()):
                raise BackupError("unsafe_stale_staging")
            shutil.rmtree(stale)
        run_id = "run-" + uuid.uuid4().hex
        staging = staging_root / run_id
        staging.mkdir(mode=0o700)
        try:
            archive, manifest = collect_snapshot(config, staging, runner)
            cipher = staging / "latest.age"
            details = encrypt_package(config, archive, cipher, runner)
            public_metadata = {"version": 1, "run_id": run_id, "snapshot_utc": manifest["completed_utc"], **details}
            success = publish_ciphertext(config, cipher, public_metadata, runner)
            atomic_json(state / "status.json", {"status": "success", "run_id": run_id, "completed_utc": now_utc(), "commit": success["commit"]})
            return success
        except BackupError as error:
            atomic_json(state / "status.json", {"status": "failed", "run_id": run_id, "failed_utc": now_utc(), "category": public_category(error)})
            raise
        except Exception:
            atomic_json(state / "status.json", {"status": "failed", "run_id": run_id, "failed_utc": now_utc(), "category": "backup_internal_failure"})
            raise BackupError("backup_internal_failure") from None
        finally:
            shutil.rmtree(staging)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="/etc/vernatun-backup/config.json")
    arguments = parser.parse_args()
    os.umask(0o077)
    try:
        success = run_backup(load_config(arguments.config))
        print(json.dumps({"status": "success", "run_id": success["run_id"], "commit": success["commit"], "confirmed_utc": success["confirmed_utc"]}))
    except BackupError as error:
        print(json.dumps({"status": "failed", "category": public_category(error)}))
        return 1
    except Exception:
        print(json.dumps({"status": "failed", "category": "invalid_configuration_or_internal_failure"}))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

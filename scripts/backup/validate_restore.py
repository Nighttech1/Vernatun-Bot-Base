#!/usr/bin/env python3
"""Validate an age-decrypted archive before extraction or isolated DB recovery."""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import sys
import tarfile

from backup import BackupError, MAX_PACKAGE_BYTES, STATE_FILES, database_copy_manifest, sha256, validate_state


def validate_archive(archive, extract_to=None):
    archive = Path(archive)
    if archive.is_symlink() or not archive.is_file():
        raise BackupError("restore_archive_invalid")
    allowed = {"manifest.json", "database.dump", "RESTORE.md", *("state/" + entry[0] for entry in STATE_FILES)}
    with tarfile.open(archive, "r:gz") as handle:
        members = handle.getmembers()
        names = [item.name for item in members]
        if len(names) != len(set(names)) or sum(item.size for item in members) > MAX_PACKAGE_BYTES:
            raise BackupError("restore_archive_invalid")
        for item in members:
            name = PurePosixPath(item.name)
            if not item.isfile() or item.name not in allowed or name.is_absolute() or ".." in name.parts or "\\" in item.name:
                raise BackupError("restore_archive_invalid")
        if not {"manifest.json", "database.dump", "RESTORE.md", "state/users.csv"}.issubset(names):
            raise BackupError("restore_archive_incomplete")
        manifest_member = handle.getmember("manifest.json")
        if manifest_member.size > 1024 * 1024:
            raise BackupError("restore_manifest_invalid")
        manifest = json.load(handle.extractfile(manifest_member))
        if manifest.get("version") != 1 or manifest.get("postgres_major") != 15 or not isinstance(manifest.get("files"), list):
            raise BackupError("restore_manifest_invalid")
        declared = {item["path"]: item for item in manifest["files"]}
        if len(declared) != len(manifest["files"]) or set(declared) != set(names) - {"manifest.json"}:
            raise BackupError("restore_manifest_invalid")
        payloads = {}
        for relative, entry in declared.items():
            payload = handle.extractfile(relative).read()
            if len(payload) != entry.get("bytes") or sha256(payload) != entry.get("sha256"):
                raise BackupError("restore_hash_mismatch")
            if relative.startswith("state/"):
                counts = validate_state(relative.removeprefix("state/"), payload)
                if counts and counts != manifest.get("state_counts", {}).get(relative):
                    raise BackupError("restore_manifest_invalid")
            payloads[relative] = payload
        if not payloads["database.dump"].startswith(b"PGDMP"):
            raise BackupError("restore_dump_invalid")
        if extract_to is not None:
            destination = Path(extract_to).absolute()
            if destination.resolve() != destination or str(destination) == os.path.abspath(os.sep):
                raise BackupError("restore_destination_invalid")
            if destination.exists() and (not destination.is_dir() or any(destination.iterdir())):
                raise BackupError("restore_destination_not_empty")
            destination.mkdir(parents=True, exist_ok=True, mode=0o700)
            for relative, payload in {**payloads, "manifest.json": json.dumps(manifest, ensure_ascii=False, indent=2).encode()}.items():
                target = destination / relative
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                with open(target, "xb") as output:
                    os.chmod(target, 0o600)
                    output.write(payload)
        return manifest


def validate_database_sql(manifest, sql_path):
    path = Path(sql_path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_PACKAGE_BYTES:
        raise BackupError("restore_database_output_invalid")
    actual = database_copy_manifest(path.read_bytes())
    expected = manifest["database_snapshot"]
    if actual["tables"] != expected["tables"] or actual["users"] != expected["users"] or actual["sequences"] != expected.get("sequences", {}):
        raise BackupError("restore_database_mismatch")
    return {"tables": len(actual["tables"]), "sequences": len(actual["sequences"]), "profiles": actual["users"]["rows"],
            "roles": actual["users"]["roles"], "xp_sum": actual["users"]["xp_sum"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True)
    parser.add_argument("--extract-to")
    parser.add_argument("--sql-file", help="pg_dump plain data SQL from the isolated restored database")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        manifest = validate_archive(args.archive, args.extract_to)
        result = {"status": "verified", "run_id": manifest["run_id"], "selected_files": len(manifest["files"]),
                  "private_registrations": manifest["state_counts"]["state/users.csv"]["unique_ids"]}
        if args.sql_file:
            result["restored_database"] = validate_database_sql(manifest, args.sql_file)
        print(json.dumps(result, sort_keys=True))
        return 0
    except Exception:
        print(json.dumps({"status": "failed", "category": "restore_validation_failed"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())

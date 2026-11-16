"""Independent safety/retention tests: synthetic data, local Git only, no GitHub/DB/age secrets."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from datetime import timezone, timedelta

MODULE = Path(__file__).resolve().parents[1] / "backup.py"
spec = importlib.util.spec_from_file_location("backup", MODULE)
B = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = B
spec.loader.exec_module(B)
restore_spec = importlib.util.spec_from_file_location("independent_restore_subject", MODULE.with_name("validate_restore.py"))
R = importlib.util.module_from_spec(restore_spec)
restore_spec.loader.exec_module(R)
SECRET = b"SYNTHETIC_TOKEN_NEVER_GIT"
CONTACT = b"SYNTHETIC_CONTACT_NEVER_GIT"
CSV = b"user_id,username,first_name,joined_date\r\n940001,fixture_one,Fixture One,2026-11-01T00:00:00Z\r\n940002,fixture_two,Fixture Two,2026-11-02T00:00:00Z\r\n"
SQL = (b"COPY public.users (id, tg_id, xp, role) FROM stdin;\n"
       b"1\t940001\t31\tmember\n2\t940002\t9\tadmin\n\\.\n"
       b"COPY public._prisma_migrations (id, checksum) FROM stdin;\nfixture\tchecksum\n\\.\n"
       b"SELECT pg_catalog.setval('public.users_id_seq', 2, true);\n")
CIPHER = b"age-encryption.org/v1\n" + b"\x97" * 200


class Runner:
    """Only local Git subprocesses; data/version/encryption commands are explicitly injected."""
    def __init__(self, config, remote):
        self.config, self.remote, self.calls = config, remote, []
        self.dump, self.sql = b"PGDMP\x01fixture", SQL
        self.age_fail = self.dump_fail = self.push_fail = self.commit_fail = False
        self.uncertain_push = False
        self.dump_major = 15

    def run(self, args, *, input=None, stdout=None, env=None, timeout=180):
        args = list(map(str, args)); self.calls.append(args)
        result = lambda code=0, data=b"": subprocess.CompletedProcess(args, code, data, SECRET if code else b"")
        if args[0] == "fixture-node":
            return result(data=json.dumps({"user": "fixture", "database": "fixture", "paths": {}}).encode())
        if args[0] == "fixture-docker":
            if "--version" in args:
                return result(data=("PostgreSQL %s.9" % self.dump_major).encode())
            if "pg_dump" in args:
                if self.dump_fail: return result(1)
                stdout.write(self.dump); return result()
            if "pg_restore" in args:
                if stdout is not None: stdout.write(self.sql); return result()
                return result(data=self.sql)
            raise AssertionError("Unexpected Docker fixture command")
        if args[0] == "fixture-age":
            if self.age_fail: return result(1)
            Path(args[args.index("--output") + 1]).write_bytes(CIPHER)
            return result()
        if args[0] != "git": raise AssertionError("Unexpected external command forbidden")
        verb = args[3]
        if verb == "push" and self.push_fail: return result(1)
        if verb == "commit" and self.commit_fail: return result(1)
        safe = args.copy()
        if verb in {"push", "fetch", "ls-remote"}:
            self.assert_local_remote(args)
            safe[safe.index("origin")] = str(self.remote)
        allowed = {"init", "remote", "config", "status", "ls-files", "ls-tree", "cat-file", "show", "ls-remote", "rev-parse", "rev-list", "merge-base", "fetch", "checkout", "merge", "push", "add", "commit", "restore", "rm"}
        if verb not in allowed: raise AssertionError("Unexpected Git verb forbidden")
        clean = dict(os.environ)
        clean.update(env or {})
        clean.update({"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_TERMINAL_PROMPT": "0"})
        completed = subprocess.run(safe, input=input, stdout=stdout or subprocess.PIPE,
                                   stderr=subprocess.PIPE, env=clean, timeout=timeout, check=False)
        if verb == "push" and self.uncertain_push and completed.returncode == 0:
            self.uncertain_push = False
            return result(1)  # Remote accepted; only the response was lost.
        return completed

    @staticmethod
    def assert_local_remote(args):
        if "origin" not in args: raise AssertionError("Only the declared remote may be used")


class BackupIndependent(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="vernatun-independent-backup-")
        self.root = Path(self.temp.name)
        self.bot = self.root / "bot"; (self.bot / "data").mkdir(parents=True)
        (self.bot / "data/users.csv").write_bytes(CSV)
        (self.bot / "data/.env").write_bytes(SECRET)
        (self.bot / "data/id_ed25519").write_bytes(SECRET)
        (self.bot / "data/proof-artifact.json").write_bytes(CONTACT)
        self.config = {key: str(self.root / name) for key, name in {
            "repo_dir": "git-tree", "state_dir": "private-state", "staging_root": "staging", "recipient_file": "recipient.txt",
            "ssh_key": "fake-ssh-key", "known_hosts": "known_hosts", "ssh_config": "ssh_config", "env_file": "bot.env"}.items()}
        self.config.update({"bot_dir": str(self.bot), "git_bin": "git", "node_bin": "fixture-node", "docker_bin": "fixture-docker", "age_bin": "fixture-age", "postgres_container": "fixture-postgres"})
        for key in ("state_dir", "staging_root"): Path(self.config[key]).mkdir(mode=0o700)
        for key in ("ssh_key", "known_hosts", "ssh_config", "env_file"):
            Path(self.config[key]).write_bytes(SECRET); os.chmod(self.config[key], 0o600)
        Path(self.config["recipient_file"]).write_text("age1" + "q" * 58)
        self.remote = self.root / "remote.git"
        clean = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
        done = subprocess.run(["git", "init", "--bare", "--initial-branch=main", str(self.remote)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=clean)
        self.assertEqual(done.returncode, 0)
        self.runner = Runner(self.config, self.remote)
        # Windows cannot represent POSIX ssh-key modes or Moscow tzdata. Only
        # those environmental dependencies are stubbed; Linux final suite also
        # exercises the real permission/flock gates below.
        self.patches = [patch.object(B, "ZoneInfo", return_value=timezone(timedelta(hours=3)))]
        if os.name != "posix":
            self.patches.append(patch.object(B, "git_environment", return_value={"GIT_TERMINAL_PROMPT": "0"}))
            def windows_test_directory(path):
                target = Path(path); target.mkdir(parents=True, exist_ok=True)
                if target.is_symlink(): raise B.BackupError("unsafe_staging_location")
                return target
            self.patches.append(patch.object(B, "ensure_private_dir", side_effect=windows_test_directory))
        self.patches.append(patch.object(B.time, "sleep", return_value=None))
        for item in self.patches: item.start()

    def tearDown(self):
        for item in reversed(self.patches): item.stop()
        self.assertTrue(self.root.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()))
        self.temp.cleanup()

    def metadata(self, payload=CIPHER, suffix="a"):
        return {"version": 1, "run_id": "run-" + suffix * 32, "snapshot_utc": "2026-11-12T00:00:00+00:00", "bytes": len(payload), "sha256": B.sha256(payload)}

    def cipher(self):
        file = self.root / "encrypted.age"; file.write_bytes(CIPHER); return file

    def test_selected_snapshot_preserves_bytes_hashes_and_excludes_secret_files(self):
        staging = self.root / "collect"; staging.mkdir()
        archive, manifest = B.collect_snapshot(self.config, staging, self.runner)
        with tarfile.open(archive) as handle:
            members = {member.name: handle.extractfile(member).read() for member in handle.getmembers()}
        self.assertEqual(members["state/users.csv"], CSV)
        self.assertEqual(manifest["state_counts"]["state/users.csv"], {"rows": 2, "unique_ids": 2})
        self.assertEqual(manifest["database_snapshot"]["users"], {"rows": 2, "xp_sum": 40, "roles": {"member": 1, "admin": 1}})
        for record in manifest["files"]:
            self.assertEqual(B.sha256(members[record["path"]]), record["sha256"])
        self.assertFalse(any(SECRET in value or CONTACT in value for value in members.values()))
        self.assertEqual(set(members), {"database.dump", "RESTORE.md", "manifest.json", "state/users.csv"})

    def test_required_csv_missing_empty_duplicate_and_corrupt_fail(self):
        path = self.bot / "data/users.csv"
        for payload in (b"", b"user_id,username,first_name,joined_date\n", b"wrong,header\n1,2\n", CSV + b"940001,x,x,2026-01-01\n"):
            with self.subTest(kind=len(payload)):
                path.write_bytes(payload); staging = self.root / ("bad-" + str(len(payload))); staging.mkdir(exist_ok=True)
                with self.assertRaises(B.BackupError): B.collect_snapshot(self.config, staging, self.runner)
        path.unlink(); staging = self.root / "missing"; staging.mkdir()
        with self.assertRaises(B.BackupError): B.collect_snapshot(self.config, staging, self.runner)

    def test_postgres_dump_major_empty_failure_and_incomplete_copy_fail(self):
        for name in ("empty", "failure", "major", "incomplete"):
            with self.subTest(kind=name):
                runner = Runner(self.config, self.remote)
                if name == "empty": runner.dump = b""
                if name == "failure": runner.dump_fail = True
                if name == "major": runner.dump_major = 18
                if name == "incomplete": runner.sql = b"COPY public.users (id,xp,role) FROM stdin;\n"
                staging = self.root / name; staging.mkdir()
                with self.assertRaises(B.BackupError): B.collect_snapshot(self.config, staging, runner)
                self.assertFalse(any(call[0] == "fixture-age" or "push" in call for call in runner.calls))

    def test_encryption_failure_never_enters_git_or_replaces_success(self):
        state = Path(self.config["state_dir"]); old = b'{"commit":"last-good"}'
        (state / "last-success.json").write_bytes(old)
        self.runner.age_fail = True
        archive = self.root / "private.tar.gz"; archive.write_bytes(SECRET + CONTACT)
        with self.assertRaises(B.BackupError): B.encrypt_package(self.config, archive, self.root / "failed.age", self.runner)
        self.assertEqual((state / "last-success.json").read_bytes(), old)
        self.assertFalse(any(call[0] == "git" for call in self.runner.calls))

    def test_full_failed_run_cleans_plaintext_and_keeps_last_success(self):
        state = Path(self.config["state_dir"]); previous = b'{"commit":"previous-confirmed"}'
        (state / "last-success.json").write_bytes(previous)
        (state / "last-confirmed.age").write_bytes(CIPHER)
        self.runner.age_fail = True
        with patch.object(B, "BackupLock", return_value=contextlib.nullcontext()):
            with self.assertRaises(B.BackupError): B.run_backup(self.config, self.runner)
        self.assertEqual((state / "last-success.json").read_bytes(), previous)
        self.assertEqual((state / "last-confirmed.age").read_bytes(), CIPHER)
        self.assertEqual(list(Path(self.config["staging_root"]).glob("run-*")), [])
        status = (state / "status.json").read_bytes()
        self.assertEqual(json.loads(status)["status"], "failed")
        self.assertNotIn(SECRET, status); self.assertNotIn(CONTACT, status)
        self.assertFalse(any(call[0] == "git" for call in self.runner.calls))

    def test_ciphertext_only_git_objects_and_explicit_staging(self):
        result = B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        self.assertEqual(result["sha256"], B.sha256(CIPHER))
        self.assertEqual((Path(self.config["state_dir"]) / "last-confirmed.age").read_bytes(), CIPHER)
        names = subprocess.check_output(["git", "--git-dir", str(self.remote), "ls-tree", "--name-only", "main"]).decode().splitlines()
        self.assertEqual(set(names), set(B.TRACKED))
        objects = subprocess.check_output(["git", "--git-dir", str(self.remote), "rev-list", "--objects", "--all"]).splitlines()
        for item in objects:
            blob = subprocess.check_output(["git", "--git-dir", str(self.remote), "cat-file", "-p", item.split()[0].decode()])
            self.assertNotIn(SECRET, blob); self.assertNotIn(CONTACT, blob); self.assertNotIn(CSV, blob)
        adds = [call[4:] for call in self.runner.calls if len(call) > 3 and call[3] == "add"]
        self.assertEqual(adds, [["--", *B.TRACKED]])
        self.assertFalse(any("--force" in call or "reset" in call for call in self.runner.calls))

    def test_uncertain_push_is_confirmed_once_and_repeat_does_not_push(self):
        self.runner.uncertain_push = True
        first = B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        pushes = lambda: sum(len(call) > 3 and call[3] == "push" for call in self.runner.calls)
        self.assertEqual(pushes(), 1)
        self.assertEqual(B.publish_current_commit(self.config, self.runner, self.metadata()), first["commit"])
        self.assertEqual(pushes(), 1)

    def test_one_valid_initial_pending_commit_can_resume_without_rewriting_history(self):
        self.runner.push_fail = True
        with self.assertRaises(B.BackupError): B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        local = subprocess.check_output(["git", "-C", self.config["repo_dir"], "rev-parse", "HEAD"]).decode().strip()
        self.runner.push_fail = False; self.runner.calls.clear()
        B.prepare_repository(self.config, self.runner)
        remote = subprocess.check_output(["git", "--git-dir", str(self.remote), "rev-parse", "main"]).decode().strip()
        self.assertEqual(remote, local)
        self.assertEqual(sum(len(call) > 3 and call[3] == "push" for call in self.runner.calls), 1)
        self.assertEqual(subprocess.check_output(["git", "--git-dir", str(self.remote), "rev-list", "--count", "main"]).strip(), b"1")
        self.assertFalse(any("--force" in call or "reset" in call for call in self.runner.calls))

    def test_commit_failure_restores_only_owned_paths_and_preserves_last_good(self):
        B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        repo = Path(self.config["repo_dir"]); original = {name: (repo / name).read_bytes() for name in B.TRACKED}
        success = (Path(self.config["state_dir"]) / "last-success.json").read_bytes()
        self.runner.commit_fail = True
        with self.assertRaises(B.BackupError): B.publish_ciphertext(self.config, self.cipher(), self.metadata(suffix="b"), self.runner)
        self.assertEqual({name: (repo / name).read_bytes() for name in B.TRACKED}, original)
        self.assertEqual((Path(self.config["state_dir"]) / "last-success.json").read_bytes(), success)
        self.assertEqual(subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"]).strip(), b"")

    def test_push_failure_preserves_remote_last_good_and_confirmed_snapshot(self):
        first = B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        old_state = (Path(self.config["state_dir"]) / "last-success.json").read_bytes()
        self.runner.push_fail = True
        with self.assertRaises(B.BackupError): B.publish_ciphertext(self.config, self.cipher(), self.metadata(suffix="b"), self.runner)
        remote = subprocess.check_output(["git", "--git-dir", str(self.remote), "rev-parse", "main"]).decode().strip()
        self.assertEqual(remote, first["commit"])
        self.assertEqual((Path(self.config["state_dir"]) / "last-success.json").read_bytes(), old_state)
        self.assertEqual((Path(self.config["state_dir"]) / "last-confirmed.age").read_bytes(), CIPHER)

    def test_wrong_remote_and_extra_metadata_rejected_before_push(self):
        B.prepare_repository(self.config, self.runner)
        subprocess.check_call(["git", "-C", self.config["repo_dir"], "remote", "set-url", "origin", "git@github.com:wrong/repository.git"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        with self.assertRaises(B.BackupError): B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        self.assertFalse(any("push" in call for call in self.runner.calls))
        with self.assertRaises(B.BackupError): B.validate_public_metadata({**self.metadata(), "contact": CONTACT.decode()}, CIPHER)

    def test_resume_rejects_unencrypted_pending_snapshot_before_any_push(self):
        B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        repo = Path(self.config["repo_dir"])
        (repo / "latest.age").write_bytes(SECRET + b"x" * 120)
        subprocess.check_call(["git", "-C", str(repo), "add", "--", "latest.age"], stdout=subprocess.DEVNULL)
        subprocess.check_call(["git", "-C", str(repo), "commit", "-m", "invalid fixture pending"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.runner.calls.clear()
        with self.assertRaises(B.BackupError): B.prepare_repository(self.config, self.runner)
        self.assertFalse(any("push" in call for call in self.runner.calls))

    def test_resume_rejects_secret_in_unpublished_ancestor_even_when_head_is_clean(self):
        B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        repo = Path(self.config["repo_dir"])
        (repo / ".env").write_bytes(SECRET)
        for args in (["add", "--", ".env"], ["commit", "-m", "invalid fixture ancestor"], ["rm", "--", ".env"], ["commit", "-m", "remove fixture secret"]):
            subprocess.check_call(["git", "-C", str(repo), *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.runner.calls.clear()
        with self.assertRaises(B.BackupError): B.prepare_repository(self.config, self.runner)
        self.assertFalse(any("push" in call for call in self.runner.calls), "A clean current tree does not make prior unpublished Git objects safe")

    def test_push_checks_actual_commit_blobs_not_only_repaired_worktree(self):
        B.publish_ciphertext(self.config, self.cipher(), self.metadata(), self.runner)
        repo = Path(self.config["repo_dir"])
        (repo / "latest.age").write_bytes(SECRET + b"x" * 120)
        subprocess.check_call(["git", "-C", str(repo), "add", "--", "latest.age"], stdout=subprocess.DEVNULL)
        subprocess.check_call(["git", "-C", str(repo), "commit", "-m", "invalid fixture head"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        (repo / "latest.age").write_bytes(CIPHER)
        self.runner.calls.clear()
        with self.assertRaises(B.BackupError): B.publish_current_commit(self.config, self.runner, self.metadata())
        self.assertFalse(any("push" in call for call in self.runner.calls), "Git publishes committed blobs, not the current worktree bytes")

    def test_traversal_outside_data_and_partial_jsonl_rejected(self):
        outside = self.root / "outside"; outside.write_bytes(SECRET)
        with self.assertRaises(B.BackupError): B.read_regular_snapshot(outside, self.bot / "data", True)
        with self.assertRaises(B.BackupError): B.validate_state("broadcast_stats.journal.jsonl", b'{"valid":true}')

    @unittest.skipUnless(shutil.which("node"), "Actual installed Node needed for dotenv-helper URL boundary")
    def test_actual_node_selector_rejects_nonloopback_and_wrong_port_without_exporting_secrets(self):
        package = self.bot / "node_modules/dotenv"; package.mkdir(parents=True)
        (self.bot / "package.json").write_text('{"name":"independent-node-fixture"}')
        # Only the trusted parser dependency is substituted; execute the real
        # production Node selector/URL checks against synthetic env bytes.
        (package / "index.js").write_text("exports.parse=b=>Object.fromEntries(b.toString().trim().split('\\n').map(l=>{const i=l.indexOf('=');return[l.slice(0,i),l.slice(i+1)]}));")
        config = {**self.config, "node_bin": shutil.which("node")}
        class NodeRunner:
            def run(self, args, **kwargs):
                return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, check=False)
        for host in ("198.51.100.10:5432", "127.0.0.1:5433"):
            Path(config["env_file"]).write_text("DATABASE_URL=postgresql://fixture:" + SECRET.decode() + "@" + host + "/fixture\nBOT_TOKEN=" + SECRET.decode())
            with self.assertRaises(B.BackupError): B.read_bot_settings(config, NodeRunner())
        Path(config["env_file"]).write_text("DATABASE_URL=postgresql://fixture:" + SECRET.decode() + "@127.0.0.1:5432/fixture\nBOT_TOKEN=" + SECRET.decode())
        result = B.read_bot_settings(config, NodeRunner())
        self.assertEqual(result, {"user": "fixture", "database": "fixture", "paths": {}})
        self.assertNotIn(SECRET.decode(), json.dumps(result))

    def test_archive_restore_paths_hashes_and_declared_counts_are_verified(self):
        staging = self.root / "restore-source"; staging.mkdir()
        archive, manifest = B.collect_snapshot(self.config, staging, self.runner)
        valid = R.validate_archive(archive, self.root / "new-empty-recovery")
        self.assertEqual(valid["state_counts"]["state/users.csv"]["unique_ids"], 2)
        sql = self.root / "restored.sql"; sql.write_bytes(SQL)
        self.assertEqual(R.validate_database_sql(valid, sql)["xp_sum"], 40)
        sql.write_bytes(SQL.replace(b"\t31\t", b"\t32\t"))
        with self.assertRaises(B.BackupError): R.validate_database_sql(valid, sql)
        sql.write_bytes(SQL.replace(b", 2, true", b", 3, true"))
        with self.assertRaises(B.BackupError): R.validate_database_sql(valid, sql)
        with tarfile.open(archive) as handle:
            payloads = {member.name: handle.extractfile(member).read() for member in handle.getmembers()}
        for mutation in ("path", "hash", "count", "duplicate", "symlink"):
            with self.subTest(mutation=mutation):
                data = dict(payloads)
                if mutation == "path": data["../escape"] = SECRET
                if mutation == "hash": data["state/users.csv"] += b"corruption"
                if mutation == "count":
                    bad = json.loads(data["manifest.json"]); bad["state_counts"]["state/users.csv"]["unique_ids"] = 0
                    data["manifest.json"] = json.dumps(bad).encode()
                target = self.root / (mutation + ".tar.gz")
                with tarfile.open(target, "w:gz") as handle:
                    for name, value in data.items():
                        info = tarfile.TarInfo(name); info.size = len(value); handle.addfile(info, io.BytesIO(value))
                    if mutation == "duplicate":
                        info = tarfile.TarInfo("manifest.json"); info.size = len(data["manifest.json"]); handle.addfile(info, io.BytesIO(data["manifest.json"]))
                    if mutation == "symlink":
                        info = tarfile.TarInfo("state/linked"); info.type = tarfile.SYMTYPE; info.linkname = "/outside"; handle.addfile(info)
                destination = self.root / ("rejected-" + mutation)
                with self.assertRaises(B.BackupError): R.validate_archive(target, destination)
                self.assertFalse(destination.exists(), "Validate all archive entries before any extraction")

    def test_timer_is_daily_moscow_persistent_without_bot_restart(self):
        timer = MODULE.with_name("vernatun-participants-backup.timer").read_text()
        service = MODULE.with_name("vernatun-participants-backup.service").read_text()
        self.assertIn("OnCalendar=*-*-* 03:00:00 Europe/Moscow", timer)
        self.assertIn("Persistent=true", timer); self.assertIn("RandomizedDelaySec=0", timer)
        self.assertIn("Type=oneshot", service); self.assertIn("UMask=0077", service)
        self.assertNotIn("restart-bot", service); self.assertNotIn("systemctl restart", service)

    @unittest.skipUnless(os.name == "posix", "Real POSIX symlinks/flock must also run in isolated Linux suite")
    def test_real_symlink_and_concurrent_lock_fail_closed(self):
        target = self.root / "outside-secret"; target.write_bytes(SECRET)
        link = self.bot / "data/link"; link.symlink_to(target)
        with self.assertRaises(B.BackupError): B.read_regular_snapshot(link, self.bot / "data", True)
        lock = Path(self.config["staging_root"]) / "test.lock"
        with B.BackupLock(lock):
            with self.assertRaises(B.BackupError):
                with B.BackupLock(lock): pass
        with B.BackupLock(lock): pass
        lock.unlink(); lock.symlink_to(target)
        with self.assertRaises(B.BackupError):
            with B.BackupLock(lock): pass

    @unittest.skipUnless(os.name == "posix", "Config/credential mode enforcement uses real POSIX modes")
    def test_real_config_nested_staging_and_unsafe_key_or_known_host_paths_rejected(self):
        file = self.root / "configuration.json"
        for changed in ({**self.config, "remote": "git@github.com:wrong/repository.git"}, {**self.config, "staging_root": str(Path(self.config["repo_dir"]) / "plaintext")}):
            file.write_text(json.dumps(changed)); os.chmod(file, 0o600)
            with self.assertRaises(B.BackupError): B.load_config(file)
        os.chmod(self.config["ssh_key"], 0o644)
        with self.assertRaises(B.BackupError): B.git_environment(self.config)
        os.chmod(self.config["ssh_key"], 0o600)
        Path(self.config["known_hosts"]).unlink()
        with self.assertRaises(B.BackupError): B.git_environment(self.config)


if __name__ == "__main__":
    unittest.main(verbosity=2)

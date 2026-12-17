"""Take the product lock remotely and wait for the disk check before streaming."""
import base64, hashlib, os, pathlib, re, shlex, subprocess, sys, tarfile

job, mode, revision, destination, *opts = sys.argv[1:]
archive = pathlib.Path("release.tgz")
with tarfile.open(archive) as t:
    size = sum(((m.size + 4095)//4096+2)*4096 for m in t)
digest = hashlib.file_digest(archive.open('rb'), "sha256").hexdigest()
program = base64.b64encode(pathlib.Path("scripts/release/remote.py").read_bytes()).decode()
runner = f"import base64;exec(compile(base64.b64decode('{program}'), 'remote.py','exec'))"
cmd = shlex.join(['sudo','-n','flock','-w','120','/var/lock/vernatun-bot-deploy.lock',
                  '/usr/bin/python3','-u','-c',runner,job,mode,revision,str(archive.stat().st_size),str(size),digest])
url = os.environ["GITHUB_SERVER_URL"]+"/"+os.environ["GITHUB_REPOSITORY"]+"/actions/runs/"+os.environ["GITHUB_RUN_ID"]
with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as out:
    print(f"### Vernatun · {job} · {mode}\n\n[Run]({url})\n\n```",file=out)
    try:
        with subprocess.Popen(['ssh','-T',*opts,destination,cmd],stdin=subprocess.PIPE,stdout=subprocess.PIPE) as p:
            sent=False
            if mode=='preview': p.stdin.close()
            for raw in p.stdout:
                line=raw.decode(errors='replace').strip()
                if line.startswith('REPORT '):
                    print(line[7:],file=out,flush=True)
                    print(line[7:],flush=True)
                elif line=='READY_FOR_ARCHIVE' and mode=='apply' and not sent:
                    sent=True
                    with archive.open('rb') as data:
                        while block:=data.read(262144): p.stdin.write(block)
                    p.stdin.close()
            if p.wait() or (mode=='apply' and not sent): raise SystemExit("Deployment did not finish successfully")
    finally: print('```',file=out)

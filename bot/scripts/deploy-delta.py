"""Source-only deployment inventory/plan/verification. No credentials are read."""
import argparse
import hashlib
import json
import pathlib
import shutil

DIRS = {'src', 'scripts', 'resources', 'prisma'}
ROOT_FILES = {'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json'}
EXTENSIONS = {'.ts', '.js', '.mjs', '.cjs', '.json', '.md', '.sh', '.ps1', '.sql', '.prisma', '.ttf', '.txt', '.py'}

def allowed(name):
    p = pathlib.PurePosixPath(name)
    return (not p.is_absolute() and '..' not in p.parts and '\\' not in name
            and not any(part.startswith('.') for part in p.parts)
            and (name in ROOT_FILES or (len(p.parts) > 1 and p.parts[0] in DIRS and p.suffix in EXTENSIONS)))

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def no_links(path, root):
    while path != root:
        if path.is_symlink():
            raise ValueError('Symlink in delta path')
        path = path.parent

def inventory(root):
    root = pathlib.Path(root).resolve()
    files = {}
    for candidate in list(root.iterdir()):
        if candidate.name not in DIRS | ROOT_FILES:
            continue
        if candidate.is_symlink():
            raise ValueError('Symlink in code tree')
        for path in ([candidate] if candidate.is_file() else candidate.rglob('*')):
            if path.is_symlink():
                raise ValueError('Symlink in code tree')
            if path.is_file():
                name = path.relative_to(root).as_posix()
                if allowed(name):
                    files[name] = digest(path)
    package = json.loads((root / 'package.json').read_text(encoding='utf-8-sig'))
    dependencies = {k: package.get(k) for k in ('dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'engines', 'type')}
    return {'files': files, 'dependencies': dependencies}

def plan(root, remote, stage):
    root, stage = pathlib.Path(root), pathlib.Path(stage)
    local = inventory(root)
    if local['dependencies'] != remote['dependencies']:
        raise ValueError('Dependencies changed; use full deployment')
    removed = set(remote['files']) - set(local['files'])
    if removed:
        raise ValueError('Remote-only code exists; review and use full deployment: ' + ', '.join(sorted(removed)))
    changed = [p for p, h in local['files'].items() if remote['files'].get(p) != h]
    if any(p == 'package-lock.json' or p.startswith('prisma/') for p in changed):
        raise ValueError('Lock/schema/migrations changed; use full deployment')
    stage.mkdir(parents=True, exist_ok=False)
    entries = []
    for name in changed:
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / name, target)
        entries.append({'path': name, 'before': remote['files'].get(name), 'after': local['files'][name]})
    manifest = {'version': 1, 'entries': entries}
    (stage / 'deploy-delta-manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
    return len(entries)

def verify(root, stage):
    root, stage = pathlib.Path(root).resolve(), pathlib.Path(stage).resolve()
    manifest = json.loads((stage / 'deploy-delta-manifest.json').read_text(encoding='utf-8-sig'))
    if manifest.get('version') != 1:
        raise ValueError('Unknown delta manifest')
    seen = set()
    for entry in manifest['entries']:
        name = entry['path']
        if not allowed(name) or name in seen or name == 'package-lock.json' or name.startswith('prisma/'):
            raise ValueError('Disallowed delta path')
        seen.add(name)
        source, target = stage / name, root / name
        no_links(source, stage)
        no_links(target, root)
        if not source.resolve().is_relative_to(stage) or not target.resolve().is_relative_to(root):
            raise ValueError('Path escapes source root')
        if source.is_symlink() or target.is_symlink() or not source.is_file():
            raise ValueError('Nonregular delta file')
        if digest(source) != entry['after']:
            raise ValueError('Delta payload hash mismatch: ' + name)
        before = digest(target) if target.exists() else None
        if before != entry['before']:
            raise ValueError('Concurrent remote edit: ' + name)
    actual = {p.relative_to(stage).as_posix() for p in stage.rglob('*') if p.is_file()}
    if actual != seen | {'deploy-delta-manifest.json'}:
        raise ValueError('Unexpected file in delta archive')
    if 'package.json' in seen:
        def deps(path):
            p = json.loads(path.read_text(encoding='utf-8-sig'))
            return {k: p.get(k) for k in ('dependencies','devDependencies','optionalDependencies','peerDependencies','engines','type')}
        if deps(stage / 'package.json') != deps(root / 'package.json'):
            raise ValueError('Dependency changes require full deployment')
    return len(seen)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=['inventory', 'plan', 'verify'])
    parser.add_argument('root')
    parser.add_argument('--remote')
    parser.add_argument('--stage')
    args = parser.parse_args()
    if args.mode == 'inventory':
        print(json.dumps(inventory(args.root)))
    elif args.mode == 'plan':
        print(plan(args.root, json.loads(pathlib.Path(args.remote).read_text(encoding='utf-8-sig')), args.stage))
    else:
        print(verify(args.root, args.stage))

#Requires -Version 5.1
<#
  Safe update of the installed production bot on the Selectel VPS.
  Default archive excludes .env, data, memory, logs and assets.
  Server creates a code/state archive and a PostgreSQL dump before replacement.
  -SyncEnv merges selected keys after an .env backup; DATABASE_URL stays unchanged.
  -SyncAssets merges external logo/background files after backups.
  Initial migration must provision the working .env, database and npm dependencies first.
#>
param(
  [string] $SshKey,
  [string] $User,
  [string] $SshHost,
  [string] $RemoteBotDir,
  [switch] $SkipBuild,
  [switch] $SyncAssets,
  [switch] $SyncEnv,
  [switch] $Fast,
  [switch] $ChangedOnly,
  [switch] $OfflineChecks
)

if (-not $OfflineChecks) { throw 'Use GitHub Actions vps-deploy.yml. See scripts/release/README.md' }
$ErrorActionPreference = "Stop"
if ($ChangedOnly -and ($SyncEnv -or $SyncAssets)) { throw 'ChangedOnly cannot synchronize state or assets' }

. (Join-Path $PSScriptRoot "load-vernatun-ssh-env.ps1")

if (-not $SshKey) { $SshKey = $env:VERNATUN_SSH_KEY }
if (-not $User) { $User = $env:VERNATUN_SSH_USER }
if (-not $SshHost) { $SshHost = $env:VERNATUN_SSH_HOST }
if (-not $RemoteBotDir) { $RemoteBotDir = $env:VERNATUN_REMOTE_BOT_DIR }

if (-not $SshKey -or -not $User -or -not $SshHost -or -not $RemoteBotDir) {
  Write-Error "VERNATUN_SSH_* не заданы после load-vernatun-ssh-env.ps1. См. scripts/set-vernatun-ssh-env.ps1"
  exit 1
}

if ($RemoteBotDir -ne '/opt/vernatun-bot/bot') { throw 'Unexpected deployment directory; review explicitly before deployment' }
$repoRoot = Split-Path -Parent $PSScriptRoot
$botDir = Join-Path $repoRoot "bot"
# Архив в %TEMP% — избегаем проблем с кодировкой пути к папке проекта
$tgz = Join-Path $env:TEMP "vernatun-bot-deploy.tgz"
$deploySh = Join-Path $botDir "scripts\vps-deploy-remote.sh"
$localEnv = Join-Path $repoRoot ".env"
$sshTarget = "${User}@${SshHost}"
# Таймауты, чтобы зависший SSH не блокировал деплой бесконечно
$commonSsh = @(
  "-i", $SshKey,
  "-o", "BatchMode=yes",
  "-o", "StrictHostKeyChecking=accept-new",
  "-o", "ConnectTimeout=25",
  "-o", "ServerAliveInterval=12",
  "-o", "ServerAliveCountMax=4"
)

& ssh @commonSsh $sshTarget 'test -d /opt/vernatun-bot/bot/node_modules && test -s /opt/vernatun-bot/.env'
if ($LASTEXITCODE -ne 0) { throw 'SSH preflight failed; no deployment started' }

if (-not $SkipBuild) {
  $npm = Get-Command npm -ErrorAction SilentlyContinue
  if ($npm) {
    Push-Location $botDir
    try {
      npm run build
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    finally {
      Pop-Location
    }
  }
  else {
    Write-Warning "Skipping local npm run build: npm not in PATH. Server will run build after extract."
  }
}
else {
  Write-Host "SkipBuild: local npm run build skipped (dist/ must already exist)."
}

if (Test-Path -LiteralPath $tgz) { Remove-Item -LiteralPath $tgz -Force }
if (-not $ChangedOnly) {
$welcomeForTar = Join-Path $repoRoot "Start message about bot"
$welcomeBundleDir = Join-Path $botDir "welcome"
$welcomeBundleFile = Join-Path $welcomeBundleDir "start-message-about-bot.txt"
if (Test-Path -LiteralPath $welcomeForTar) {
  New-Item -ItemType Directory -Force -Path $welcomeBundleDir | Out-Null
  Copy-Item -LiteralPath $welcomeForTar -Destination $welcomeBundleFile -Force
  Write-Host "Bundled welcome -> bot/welcome/start-message-about-bot.txt for deploy tarball"
}

# Century Gothic в архив деплоя (на Linux VPS системного шрифта может не быть)
$fontDestDir = Join-Path $botDir "assets\fonts"
$fontDest = Join-Path $fontDestDir "CenturyGothic.ttf"
$fontCandidates = @(
  (Join-Path $repoRoot "fonts\CenturyGothic.ttf"),
  (Join-Path $repoRoot "fonts\GOTHIC.TTF"),
  "$env:WINDIR\Fonts\GOTHIC.TTF"
)
foreach ($fc in $fontCandidates) {
  if ($fc -and (Test-Path -LiteralPath $fc)) {
    New-Item -ItemType Directory -Force -Path $fontDestDir | Out-Null
    Copy-Item -LiteralPath $fc -Destination $fontDest -Force
    Write-Host "Bundled font -> bot/assets/fonts/CenturyGothic.ttf"
    break
  }
}

$bodoniDest = Join-Path $fontDestDir "bodoni.ttf"
$bodoniCandidates = @(
  (Join-Path $fontDestDir "bodoni.ttf"),
  (Join-Path $repoRoot "fonts\bodoni.ttf")
)
foreach ($bc in $bodoniCandidates) {
  if ($bc -and (Test-Path -LiteralPath $bc)) {
    New-Item -ItemType Directory -Force -Path $fontDestDir | Out-Null
    $destNorm = [System.IO.Path]::GetFullPath($bodoniDest)
    $srcNorm = [System.IO.Path]::GetFullPath($bc)
    if ($srcNorm -cne $destNorm) {
      Copy-Item -LiteralPath $bc -Destination $bodoniDest -Force
    }
    Write-Host "Bundled font -> bot/assets/fonts/bodoni.ttf"
    break
  }
}

$logoIconScript = Join-Path $botDir "scripts\bundle-logo-icon.ts"
$logoCandidates = @(
  (Join-Path $repoRoot "logo\logo-removebg-preview.png"),
  (Join-Path $repoRoot "logo\logo.png")
)
$hasLogo = $false
foreach ($lc in $logoCandidates) {
  if ($lc -and (Test-Path -LiteralPath $lc)) { $hasLogo = $true; break }
}
if ($hasLogo -and (Test-Path -LiteralPath $logoIconScript)) {
  $tsx = Get-Command npx -ErrorAction SilentlyContinue
  if ($tsx) {
    Push-Location $botDir
    try {
      npx tsx scripts/bundle-logo-icon.ts
      if ($LASTEXITCODE -ne 0) { Write-Warning "bundle-logo-icon failed (exit $LASTEXITCODE)" }
    }
    finally {
      Pop-Location
    }
  }
  else {
    Write-Warning "Skip bundle-logo-icon: npx not in PATH"
  }
}

Push-Location $botDir
try {
  tar -czf $tgz --exclude=node_modules --exclude=dist --exclude=.git --exclude=.env --exclude=.env.* --exclude=data --exclude=memory --exclude=logs --exclude=assets .
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
  Pop-Location
}
} else {
  $deltaHelper = Join-Path $botDir 'scripts\deploy-delta.py'
  $python = (Get-Command python -ErrorAction Stop).Source
  $remoteInventory = Join-Path $env:TEMP ('vernatun-inventory-' + [guid]::NewGuid().ToString('N') + '.json')
  $deltaStage = Join-Path $env:TEMP ('vernatun-delta-' + [guid]::NewGuid().ToString('N'))
  $helperCode = [IO.File]::ReadAllText($deltaHelper)
  $remoteProgram = "import sys; sys.argv=['deploy-delta.py','inventory','/opt/vernatun-bot/bot'];" + "`n" + $helperCode
  $encodedProgram = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remoteProgram))
  $inventory = & ssh @commonSsh $sshTarget "python3 -c `"import base64; exec(base64.b64decode('$encodedProgram'))`""
  if ($LASTEXITCODE -ne 0) { throw 'Remote source inventory failed' }
  [IO.File]::WriteAllText($remoteInventory, ($inventory -join "`n"), [Text.UTF8Encoding]::new($false))
  try {
    $count = & $python $deltaHelper plan $botDir --remote $remoteInventory --stage $deltaStage
    if ($LASTEXITCODE -ne 0) { throw 'Delta planning failed; no files uploaded' }
    if ([int]$count -eq 0) { Write-Host 'No changed source files; no restart required.'; exit 0 }
    Write-Host "Delta deployment: $count changed source files"
    tar -czf $tgz -C $deltaStage .
    if ($LASTEXITCODE -ne 0) { throw 'Delta archive creation failed' }
  } finally {
    Remove-Item -LiteralPath $remoteInventory -Force -ErrorAction SilentlyContinue
    $tempRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
    if ([IO.Path]::GetFullPath($deltaStage).StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $deltaStage)) {
      Remove-Item -LiteralPath $deltaStage -Recurse -Force
    }
  }
}

# Рядом с каталогом bot на сервере лежит .env (dotenv-cli -e ../.env)
$trim = $RemoteBotDir.TrimEnd("/")
$remoteEnvParent = if ($trim.EndsWith("/bot")) { $trim.Substring(0, $trim.Length - 4) } else { $trim }
$envFileRemote = "$remoteEnvParent/.env"

Write-Host "SCP bot-deploy.tgz -> ${sshTarget}:~/bot-deploy.tgz"
& scp @commonSsh $tgz "${sshTarget}:~/bot-deploy.tgz"
if ($LASTEXITCODE -ne 0) { throw "SCP archive failed" }

Write-Host "SCP vps-deploy-remote.sh -> ${sshTarget}:~/vps-deploy-remote.sh"
& scp @commonSsh $deploySh "${sshTarget}:~/vps-deploy-remote.sh"
if ($LASTEXITCODE -ne 0) { throw "SCP deployment script failed" }
if ($ChangedOnly) {
  & scp @commonSsh $deltaHelper "${sshTarget}:~/vps-deploy-delta.py"
  if ($LASTEXITCODE -ne 0) { throw 'SCP delta validator failed' }
}

# Фоны анонса (1.jpg, 9.jpg…) всегда синхронизируем — иначе «фон 9» на VPS ≠ папке на ПК.
$announceLocal = Join-Path $repoRoot "announce pictures"
if ($SyncAssets -and (Test-Path -LiteralPath $announceLocal)) {
  $announceRemote = "$remoteEnvParent/announce pictures".Replace("\", "/")
  $announceTgz = Join-Path $env:TEMP "vernatun-announce-pictures.tgz"
  if (Test-Path -LiteralPath $announceTgz) { Remove-Item -LiteralPath $announceTgz -Force }
  Push-Location $announceLocal
  try {
    tar -czf $announceTgz .
    if ($LASTEXITCODE -ne 0) { Write-Error "tar announce pictures failed"; exit $LASTEXITCODE }
  }
  finally {
    Pop-Location
  }
  Write-Host "Sync announce pictures -> ${sshTarget}:$announceRemote (backup then merge)"
  & ssh @commonSsh $sshTarget "if [ -d '$announceRemote' ]; then cp -a '$announceRemote' '$announceRemote.backup-$(Get-Date -Format yyyyMMddHHmmss)'; fi; mkdir -p '$announceRemote'"
  if ($LASTEXITCODE -ne 0) { Write-Error "SSH rm/mkdir announce pictures failed"; exit $LASTEXITCODE }
  & scp @commonSsh $announceTgz "${sshTarget}:~/announce-pictures.tgz"
  if ($LASTEXITCODE -ne 0) { Write-Error "SCP announce pictures tgz failed"; exit $LASTEXITCODE }
  & ssh @commonSsh $sshTarget "tar -xzf ~/announce-pictures.tgz -C '$announceRemote' && rm -f ~/announce-pictures.tgz"
  if ($LASTEXITCODE -ne 0) { Write-Error "SSH extract announce pictures failed"; exit $LASTEXITCODE }
}

if ($SyncAssets) {
  $logoLocal = Join-Path $repoRoot "logo"
  if (Test-Path -LiteralPath $logoLocal) {
    $logoRemote = "$remoteEnvParent/logo".Replace("\", "/")
    Write-Host "SCP logo -> ${sshTarget}:$logoRemote"
    & ssh @commonSsh $sshTarget "if [ -d '$logoRemote' ]; then cp -a '$logoRemote' '$logoRemote.backup-$(Get-Date -Format yyyyMMddHHmmss)'; fi"
    if ($LASTEXITCODE -ne 0) { throw "Logo backup failed" }
    & ssh @commonSsh $sshTarget "mkdir -p '$logoRemote'"
    Get-ChildItem -LiteralPath $logoLocal -File | ForEach-Object {
      $remoteFile = "$logoRemote/$($_.Name)"
      Write-Host "  -> $remoteFile"
      & scp @commonSsh $_.FullName "${sshTarget}:$remoteFile"
      if ($LASTEXITCODE -ne 0) { Write-Error "SCP logo $($_.Name) failed"; exit $LASTEXITCODE }
    }
  }

  $welcomeLocal = Join-Path $repoRoot "Start message about bot"
  if (Test-Path -LiteralPath $welcomeLocal) {
    $welcomeRemote = "$remoteEnvParent/Start message about bot".Replace("\", "/")
    Write-Host "SCP Start message about bot -> ${sshTarget}:$welcomeRemote"
    & ssh @commonSsh $sshTarget "if [ -f '$welcomeRemote' ]; then cp -a '$welcomeRemote' '$welcomeRemote.backup-$(Get-Date -Format yyyyMMddHHmmss)'; fi"
    if ($LASTEXITCODE -ne 0) { throw "Welcome backup failed" }
    $remoteWelcome = ('{0}:"{1}"' -f $sshTarget, $welcomeRemote)
    & scp @commonSsh $welcomeLocal $remoteWelcome
  }
}
else {
  Write-Host "Skip logo/welcome upload. Use -SyncAssets when logo or welcome text changed."
}

function Get-EnvLineValue {
  param([string]$Path, [string]$Key)
  $line = Get-Content -LiteralPath $Path -Encoding UTF8 -ErrorAction SilentlyContinue |
    Where-Object { $_ -match ("^\s*" + [regex]::Escape($Key) + "\s*=\s*(.+)\s*$") } |
    Select-Object -First 1
  if (-not $line) { return $null }
  return ($line -replace ("^\s*" + [regex]::Escape($Key) + "\s*=\s*"), "").Trim()
}

if ($SyncEnv -and (Test-Path -LiteralPath $localEnv)) {
  $keysToSync = @(
    "NODE_ENV",
    "BROADCAST_CHAT_MODE",
    "BOT_TOKEN",
    "TEST_CHAT_ID",
    "MAIN_CHAT_ID",
    "TELEGRAM_CHANNEL_ID",
    "MAIN_GAME_THREAD_ID",
    "TEST_GAME_THREAD_ID",
    "GAME_THREAD_ID",
    "POLZA_API_KEY",
    "OPENAI_API_KEY",
    "BOT_CREATOR_TELEGRAM_USER_ID",
    "CARTEL_TELEGRAM_USER_IDS",
    "LLM_CHAT_MODEL",
    "LLM_IMAGE_MODEL"
  )
  $ef = $envFileRemote.Replace("\", "/")
  Write-Host "Merge selected keys from local .env into server $($ef) (one SSH batch); DATABASE_URL on server is not overwritten."
  $pairs = @{}
  foreach ($key in $keysToSync) {
    $val = Get-EnvLineValue -Path $localEnv -Key $key
    if (-not [string]::IsNullOrWhiteSpace($val)) {
      $pairs[$key] = $val
    }
  }
  if ($pairs.Count -gt 0) {
    $payload = @{ path = $ef; pairs = $pairs } | ConvertTo-Json -Compress
    $payloadB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payload))
    $batchPy = @'
import base64, json, pathlib, shutil, datetime
data = json.loads(base64.b64decode("__PAYLOAD__").decode())
path = pathlib.Path(data["path"])
if not path.exists():
    raise SystemExit("Server .env is required; provision the working database first")
shutil.copy2(path, str(path) + ".backup-" + datetime.datetime.now().strftime("%Y%m%d%H%M%S"))
lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
for key, val in data["pairs"].items():
    pref = key + "="
    out, found = [], False
    for line in lines:
        if line.startswith(pref):
            out.append(key + "=" + val + "\n")
            found = True
        else:
            out.append(line)
    if not found:
        out.append(key + "=" + val + "\n")
    lines = out
path.write_text("".join(lines), encoding="utf-8")
path.chmod(0o640)
print("Merged", len(data["pairs"]), "keys")
'@
    $batchPy = $batchPy.Replace("__PAYLOAD__", $payloadB64)
    $batchPyB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($batchPy))
    & ssh @commonSsh $sshTarget "echo $batchPyB64 | base64 -d | python3"
    if ($LASTEXITCODE -ne 0) {
      Write-Error "SSH .env batch sync failed (exit $LASTEXITCODE)"
      exit $LASTEXITCODE
    }
  }

  $modLine = Get-Content -LiteralPath $localEnv -Encoding UTF8 | Where-Object { $_ -match '^\s*CONTENT_MODERATION_TELEGRAM_USER_ID=\d+\s*$' } | Select-Object -First 1
  if ($modLine) {
    $modLine = $modLine.Trim()
    $b64m = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("`n$modLine`n"))
    $efq = $envFileRemote.Replace("'", "'\''")
    $syncCmd = "if ! grep -q '^CONTENT_MODERATION_TELEGRAM_USER_ID=' '$efq' 2>/dev/null; then echo $b64m | base64 -d >> '$efq' && echo 'Appended CONTENT_MODERATION'; else echo 'CONTENT_MODERATION already set'; fi"
    Write-Host "Sync CONTENT_MODERATION_TELEGRAM_USER_ID on server if missing..."
    & ssh @commonSsh $sshTarget $syncCmd
    if ($LASTEXITCODE -ne 0) {
      Write-Error "SSH CONTENT_MODERATION sync failed (exit $LASTEXITCODE)"
      exit $LASTEXITCODE
    }
  }
}
elseif (Test-Path -LiteralPath $localEnv) {
  Write-Host "Skip .env sync (use -SyncEnv when tokens or chat ids changed)."
}

$fastFlag = if ($Fast) { "1" } else { "0" }
$offlineFlag = if ($OfflineChecks) { "1" } else { "0" }
$assetsFlag = if ($SyncAssets) { "1" } else { "0" }
$deltaFlag = if ($ChangedOnly) { "1" } else { "0" }
$run = "chmod +x ~/vps-deploy-remote.sh && VERNATUN_DEPLOY_DELTA='$deltaFlag' VERNATUN_DEPLOY_FAST='$fastFlag' VERNATUN_DEPLOY_OFFLINE='$offlineFlag' VERNATUN_SYNC_ASSETS='$assetsFlag' BOT_DIR='$RemoteBotDir' bash ~/vps-deploy-remote.sh"
Write-Host "SSH: run vps-deploy-remote.sh (BOT_DIR=$RemoteBotDir, Fast=$Fast)"
& ssh @commonSsh $sshTarget $run
exit $LASTEXITCODE

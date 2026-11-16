#Requires -Version 5.1
<#
.SYNOPSIS
  По умолчанию — полная выкладка кода бота на VPS (архив, npm ci, build, миграции, selftest, старт).
  С -Quick — только перезапуск уже собранного процесса на сервере (без загрузки файлов).

  Переменные окружения:
    $env:VERNATUN_SSH_KEY   = "D:\path\to\id_ed25519"
    $env:VERNATUN_SSH_USER  = "root"
    $env:VERNATUN_SSH_HOST  = "176.53.250.26"
    $env:VERNATUN_REMOTE_BOT_DIR = "/opt/vernatun-bot/bot"

  Примеры:
    .\scripts\restart-bot.ps1
    .\scripts\restart-bot.ps1 -SkipLocalBuild -Fast
    .\scripts\restart-bot.ps1 -SyncAssets -SyncEnv
    .\scripts\restart-bot.ps1 -Quick
    .\scripts\restart-bot.ps1 -Quick -BuildOnRemote
    .\scripts\restart-bot.ps1 -SkipLocalBuild
#>
param(
  [string] $SshKey,
  [string] $User,
  [string] $SshHost,
  [string] $RemoteBotDir,
  [switch] $Quick,
  [switch] $BuildOnRemote,
  [switch] $SkipLocalBuild,
  [switch] $Fast,
  [switch] $ChangedOnly,
  [switch] $OfflineChecks,
  [switch] $SyncAssets,
  [switch] $SyncEnv
)

$ErrorActionPreference = "Stop"
if ($ChangedOnly -and ($Quick -or $SyncAssets -or $SyncEnv)) { throw 'ChangedOnly cannot be combined with Quick/SyncAssets/SyncEnv' }

. (Join-Path $PSScriptRoot "load-vernatun-ssh-env.ps1")

if (-not $SshKey) { $SshKey = $env:VERNATUN_SSH_KEY }
if (-not $User) { $User = $env:VERNATUN_SSH_USER }
if (-not $SshHost) { $SshHost = $env:VERNATUN_SSH_HOST }
if (-not $RemoteBotDir) { $RemoteBotDir = $env:VERNATUN_REMOTE_BOT_DIR }

if (-not $SshKey -or -not $User -or -not $SshHost -or -not $RemoteBotDir) {
  Write-Error "VERNATUN_SSH_* не заданы после load-vernatun-ssh-env.ps1. См. scripts/set-vernatun-ssh-env.ps1"
  exit 1
}

if (-not (Test-Path -LiteralPath $SshKey)) {
  Write-Error "SSH key not found: $SshKey"
  exit 1
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$deployScript = Join-Path $PSScriptRoot "deploy-bot-to-vps.ps1"

if (-not $Quick) {
  if (-not (Test-Path -LiteralPath $deployScript)) {
    Write-Error "Missing $deployScript"
    exit 1
  }
  Write-Host "Full deploy to VPS (sync code, build on server, migrate, tests, start)..."
  $deployArgs = @{
    SshKey       = $SshKey
    User         = $User
    SshHost      = $SshHost
    RemoteBotDir = $RemoteBotDir
  }
  if ($SkipLocalBuild) {
    $deployArgs.SkipBuild = $true
  }
  if ($Fast) {
    $deployArgs.Fast = $true
  }
  if ($OfflineChecks) { $deployArgs.OfflineChecks = $true }
  if ($ChangedOnly) { $deployArgs.ChangedOnly = $true }
  if ($SyncAssets) {
    $deployArgs.SyncAssets = $true
  }
  if ($SyncEnv) {
    $deployArgs.SyncEnv = $true
  }
  & $deployScript @deployArgs
  exit $LASTEXITCODE
}

# --- Quick: только перезапуск без выкладки архива ---
$restartSh = Join-Path $repoRoot "bot\scripts\vps-restart-bot.sh"
if (-not (Test-Path -LiteralPath $restartSh)) {
  Write-Error "Missing $restartSh"
  exit 1
}

$dirQ = $RemoteBotDir -replace "'", "'\''"
$sshTarget = "${User}@${SshHost}"
$remoteTmp = "/tmp/vernatun-restart-bot.sh"
$commonSsh = @(
  "-i", $SshKey,
  "-o", "BatchMode=yes",
  "-o", "StrictHostKeyChecking=accept-new",
  "-o", "ConnectTimeout=25",
  "-o", "ServerAliveInterval=12",
  "-o", "ServerAliveCountMax=4"
)

if ($BuildOnRemote) {
  $pathBashSingle = $RemoteBotDir -replace "'", "'\\''"
  $remoteBuild = "bash -lc `"cd '$pathBashSingle' && npm run build`""
  Write-Host "SSH ${sshTarget}: npm run build"
  & ssh @commonSsh $sshTarget $remoteBuild
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "SCP vps-restart-bot.sh -> ${sshTarget}:${remoteTmp}"
& scp @commonSsh $restartSh "${sshTarget}:${remoteTmp}"
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$remoteRun = "chmod +x '$remoteTmp' && VERNATUN_BOT_DIR='$dirQ' bash '$remoteTmp'"
Write-Host "SSH ${sshTarget}: run restart script (Quick, no file sync)"
& ssh @commonSsh $sshTarget $remoteRun

if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

Write-Host "OK: quick restart finished."

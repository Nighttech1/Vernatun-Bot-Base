#Requires -Version 5.1
<#
  Подгружает VERNATUN_SSH_* для deploy/restart скриптов.
  Вызывается автоматически из restart-bot.ps1 и deploy-bot-to-vps.ps1.

  Порядок (локальные файлы перекрывают defaults):
    1) scripts/set-vernatun-ssh-env.ps1 — значения репозитория
    2) vps door/set-vernatun-ssh-env.local.ps1 — личные переопределения
    3) scripts/set-vernatun-ssh-env.local.ps1 — ещё один optional local

  Если все четыре переменные уже заданы в окружении процесса — ничего не делаем.
#>
param(
  [switch] $Quiet
)

function Test-VernatunSshEnvComplete {
  return (
    -not [string]::IsNullOrWhiteSpace($env:VERNATUN_SSH_KEY) -and
    -not [string]::IsNullOrWhiteSpace($env:VERNATUN_SSH_USER) -and
    -not [string]::IsNullOrWhiteSpace($env:VERNATUN_SSH_HOST) -and
    -not [string]::IsNullOrWhiteSpace($env:VERNATUN_REMOTE_BOT_DIR)
  )
}

if (Test-VernatunSshEnvComplete) {
  if (-not $Quiet) {
    Write-Host "VERNATUN_* уже заданы ($env:VERNATUN_SSH_USER@$env:VERNATUN_SSH_HOST)."
  }
  return
}

$scriptDir = $PSScriptRoot
$repoRoot = Split-Path -Parent $scriptDir

$sources = @(
  (Join-Path $scriptDir "set-vernatun-ssh-env.ps1"),
  (Join-Path $repoRoot "vps door\set-vernatun-ssh-env.local.ps1"),
  (Join-Path $scriptDir "set-vernatun-ssh-env.local.ps1")
)

foreach ($src in $sources) {
  if (-not (Test-Path -LiteralPath $src)) { continue }
  if (-not $Quiet) {
    Write-Host "Load SSH env: $src"
  }
  . $src
}

if (-not (Test-VernatunSshEnvComplete)) {
  Write-Host @"
Не удалось загрузить VERNATUN_SSH_* автоматически.

Проверьте scripts/set-vernatun-ssh-env.ps1 или создайте локальный файл:
  vps door/set-vernatun-ssh-env.local.ps1  (скопируйте из vps door/set-vernatun-ssh-env.EXAMPLE.ps1)

Нужны переменные:
  VERNATUN_SSH_KEY, VERNATUN_SSH_USER, VERNATUN_SSH_HOST, VERNATUN_REMOTE_BOT_DIR
"@
  exit 1
}

if (-not $Quiet) {
  Write-Host "VERNATUN_* готовы: $env:VERNATUN_SSH_USER@$env:VERNATUN_SSH_HOST"
}

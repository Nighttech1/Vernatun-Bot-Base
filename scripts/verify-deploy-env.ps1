#Requires -Version 5.1
<#
  Быстрая проверка: SSH-переменные и ключ на месте, сервер отвечает.
  Запуск из корня репозитория:
    powershell -ExecutionPolicy Bypass -File "scripts/verify-deploy-env.ps1"
#>
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "load-vernatun-ssh-env.ps1")

$key = $env:VERNATUN_SSH_KEY
$user = $env:VERNATUN_SSH_USER
$hostName = $env:VERNATUN_SSH_HOST
$remoteDir = $env:VERNATUN_REMOTE_BOT_DIR

Write-Host "SSH key : $key"
Write-Host "Target  : ${user}@${hostName}"
Write-Host "Bot dir : $remoteDir"

if (-not (Test-Path -LiteralPath $key)) {
  Write-Error "SSH key not found: $key"
  exit 1
}

$sshArgs = @(
  "-i", $key,
  "-o", "BatchMode=yes",
  "-o", "StrictHostKeyChecking=accept-new",
  "-o", "ConnectTimeout=15",
  "${user}@${hostName}",
  "echo OK && test -d '$($remoteDir.Replace("'", "'\''"))' && echo BOT_DIR_OK"
)

Write-Host "SSH probe..."
& ssh @sshArgs
if ($LASTEXITCODE -ne 0) {
  Write-Error "SSH probe failed (exit $LASTEXITCODE)"
  exit $LASTEXITCODE
}

Write-Host "verify-deploy-env: OK"

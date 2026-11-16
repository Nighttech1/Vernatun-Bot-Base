#Requires -Version 5.1
<#
  Задаёт переменные для scripts/restart-bot.ps1 и scripts/deploy-bot-to-vps.ps1.
  Обычно вызывается автоматически через scripts/load-vernatun-ssh-env.ps1.

  Ручной запуск (если нужно переопределить в текущей сессии):
    . .\scripts\set-vernatun-ssh-env.ps1

  Путь к ключу совпадает с «Server door.txt» в корне репозитория.
  При смене сервера или ключа отредактируйте значения ниже.
#>
$env:VERNATUN_SSH_KEY = "D:\Infinity_server\id_ed25519"
$env:VERNATUN_SSH_USER = "root"
$env:VERNATUN_SSH_HOST = "176.53.250.26"
$env:VERNATUN_REMOTE_BOT_DIR = "/opt/vernatun-bot/bot"

Write-Host "VERNATUN_* заданы для пользователя $env:VERNATUN_SSH_USER@$env:VERNATUN_SSH_HOST"

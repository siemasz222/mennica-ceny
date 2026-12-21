# Instaluje na komputerze z Windows runner GitHub Actions dla siemasz222/mennica-ceny,
# żeby dzienny odczyt cen szedł z polskiego adresu (sklep Mennicy od 2026-12-18
# odrzuca ruch spoza Polski). Można zainstalować na kilku komputerach.
#
# Uruchom w PowerShell otwartym jako administrator (Start > wpisz PowerShell >
# prawy przycisk > Uruchom jako administrator):
#
#   $t='TOKEN'; irm https://raw.githubusercontent.com/siemasz222/mennica-ceny/main/scripts/setup-runner-windows.ps1 | iex
#
# TOKEN: github.com/siemasz222/mennica-ceny > Settings > Actions > Runners >
# New self-hosted runner > Windows; ciąg po --token w sekcji Configure (ważny godzinę).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RepoUrl   = 'https://github.com/siemasz222/mennica-ceny'
$RunnerDir = 'C:\actions-runner-mennica'

function Fail($msg) { Write-Host "BŁĄD: $msg" -ForegroundColor Red; throw $msg }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
              [Environment]::GetEnvironmentVariable('Path', 'User')
}

if (-not $t) { Fail 'Brak tokenu. Wklej całą komendę razem z $t=''...''.' }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Fail 'Otwórz PowerShell jako administrator i spróbuj jeszcze raz.' }

Write-Host '== Czy sklep Mennicy wpuszcza ten komputer?'
try {
  $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -UserAgent 'Mozilla/5.0' `
    -Uri 'https://inwestycje.mennica.com.pl/wp-json/wc/store/v1/products?category=160&per_page=1'
  Write-Host "Odpowiedź sklepu: HTTP $($r.StatusCode)"
} catch {
  Fail "Sklep nie wpuszcza tego komputera ($($_.Exception.Message)). Nic nie zainstalowano."
}

Write-Host '== Python i Git'
Refresh-Path
$winget = Get-Command winget -ErrorAction SilentlyContinue
# Nie uruchamiamy "python" na próbę: w Windows często jest to atrapa ze Sklepu
# (WindowsApps), która pisze błąd i przerywa skrypt.
function Has-RealPython {
  $c = Get-Command python -ErrorAction SilentlyContinue
  return [bool]($c -and $c.Source -notlike '*\WindowsApps\*')
}
if (-not (Has-RealPython)) {
  if (-not $winget) { Fail 'Zainstaluj Pythona 3 z python.org (zaznacz "Add to PATH" i "for all users") i uruchom skrypt ponownie.' }
  winget install -e --id Python.Python.3.12 --scope machine --silent --accept-package-agreements --accept-source-agreements `
    --override '/quiet InstallAllUsers=1 PrependPath=1 Include_test=0'
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  if (-not $winget) { Fail 'Zainstaluj Git z git-scm.com i uruchom skrypt ponownie.' }
  winget install -e --id Git.Git --scope machine --silent --accept-package-agreements --accept-source-agreements
}
Refresh-Path
if (-not (Has-RealPython)) { Fail 'Python nie jest dostępny po instalacji. Zamknij PowerShell, otwórz go ponownie jako administrator i wklej komendę jeszcze raz.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'Git nie jest dostępny po instalacji. Zamknij PowerShell, otwórz go ponownie jako administrator i wklej komendę jeszcze raz.' }
Write-Host ("Python: " + (Get-Command python).Source)
Write-Host ("Git:    " + (Get-Command git).Source)

Write-Host '== Runner GitHub Actions'
$rel = Invoke-RestMethod -UseBasicParsing 'https://api.github.com/repos/actions/runner/releases/latest'
$ver = $rel.tag_name.TrimStart('v')
$zip = Join-Path $env:TEMP "actions-runner-$ver.zip"
Invoke-WebRequest -UseBasicParsing -OutFile $zip `
  -Uri "https://github.com/actions/runner/releases/download/v$ver/actions-runner-win-x64-$ver.zip"

New-Item -ItemType Directory -Force -Path $RunnerDir | Out-Null
Expand-Archive -Path $zip -DestinationPath $RunnerDir -Force
Remove-Item $zip

Push-Location $RunnerDir
& .\config.cmd --unattended --replace --url $RepoUrl --token $t `
  --name $env:COMPUTERNAME --labels pl --runasservice
$code = $LASTEXITCODE
Pop-Location
if ($code -ne 0) { Fail "Konfiguracja runnera nie powiodła się (kod $code). Token mógł wygasnąć." }

Write-Host ''
Write-Host "Gotowe. Runner '$env:COMPUTERNAME' działa jako usługa Windows i startuje sam z systemem." -ForegroundColor Green

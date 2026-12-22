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
  # To samo zapytanie i te same nagłówki co scraper/fetch_prices.py, żeby test
  # mówił, czy prawdziwy odczyt zadziała na tym komputerze.
  $ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  $hdr = @{
    'Accept'          = 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8'
    'Accept-Language' = 'pl-PL,pl;q=0.9,en;q=0.8'
    'Referer'         = 'https://inwestycje.mennica.com.pl/'
  }
  $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -UserAgent $ua -Headers $hdr `
    -Uri 'https://inwestycje.mennica.com.pl/wp-json/wc/store/v1/products?category=160&per_page=100&page=1'
  Write-Host "Odpowiedź sklepu: HTTP $($r.StatusCode)"
} catch {
  Fail "Sklep nie wpuszcza tego komputera ($($_.Exception.Message)). Nic nie zainstalowano."
}

Write-Host '== Python i Git'
Refresh-Path
# Nie uruchamiamy "python" na próbę: w Windows często jest to atrapa ze Sklepu
# (WindowsApps), która pisze błąd i przerywa skrypt.
function Has-RealPython {
  $c = Get-Command python -ErrorAction SilentlyContinue
  return [bool]($c -and $c.Source -notlike '*\WindowsApps\*')
}
function Run-Installer($url, $file, $installArgs) {
  $path = Join-Path $env:TEMP $file
  Write-Host "Pobieram $url"
  Invoke-WebRequest -UseBasicParsing -OutFile $path -Uri $url
  Write-Host "Instaluję $file (może potrwać 1-2 minuty)..."
  $p = Start-Process -FilePath $path -ArgumentList $installArgs -Wait -PassThru
  Remove-Item $path -ErrorAction SilentlyContinue
  if ($p.ExitCode -ne 0) { Fail "Instalator $file zakończył się kodem $($p.ExitCode)." }
}
# Instalatory pobierane wprost od producentów (winget bywa zepsuty).
if (-not (Has-RealPython)) {
  Run-Installer 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe' 'python-3.12.8-amd64.exe' `
    '/quiet InstallAllUsers=1 PrependPath=1 Include_test=0 Include_launcher=1'
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  $gitRel = Invoke-RestMethod -UseBasicParsing 'https://api.github.com/repos/git-for-windows/git/releases/latest'
  $asset = $gitRel.assets | Where-Object { $_.name -match '^Git-[\d.]+-64-bit\.exe$' } | Select-Object -First 1
  if (-not $asset) { Fail 'Nie znalazłem instalatora Gita. Zainstaluj Git z git-scm.com i uruchom komendę ponownie.' }
  Run-Installer $asset.browser_download_url $asset.name '/VERYSILENT /NORESTART /NOCANCEL /SP- /SUPPRESSMSGBOXES'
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

# Usługa domyślnie działa jako USŁUGA SIECIOWA i na polskim Windows potrafi nie
# wystartować. Przestawiamy ją na konto systemowe (LocalSystem) i uruchamiamy.
$svc = Get-Service -Name "actions.runner.*" -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like "*mennica-ceny.$env:COMPUTERNAME" } | Select-Object -First 1
if (-not $svc) { Fail "Konfiguracja runnera nie powiodła się (kod $code). Token mógł wygasnąć." }
& sc.exe config $svc.Name obj= LocalSystem | Out-Null
Start-Service -Name $svc.Name
Start-Sleep -Seconds 5
$svc.Refresh()
if ($svc.Status -ne 'Running') { Fail "Usługa $($svc.Name) nie działa (stan: $($svc.Status))." }

Write-Host ''
Write-Host "Gotowe. Runner '$env:COMPUTERNAME' działa jako usługa Windows i startuje sam z systemem." -ForegroundColor Green

#!/usr/bin/env bash
# Instaluje na serwerze w Polsce runner GitHub Actions dla siemasz222/mennica-ceny.
# Sklep Mennicy od 2026-12-18 wpuszcza tylko ruch z Polski, więc dzienny odczyt
# musi iść z polskiego adresu. Uruchom jako root na świeżym Ubuntu/Debianie:
#
#   curl -fsSL https://raw.githubusercontent.com/siemasz222/mennica-ceny/main/scripts/setup-runner.sh | bash -s -- TOKEN
#
# TOKEN: GitHub > repozytorium > Settings > Actions > Runners > New self-hosted runner
# (ciąg po --token w pokazanej komendzie; ważny 1 godzinę).
set -euo pipefail

TOKEN="${1:-}"
REPO_URL="https://github.com/siemasz222/mennica-ceny"
RUNNER_USER="runner"
RUNNER_DIR="/opt/actions-runner"

if [ -z "$TOKEN" ]; then echo "Podaj token jako argument." >&2; exit 1; fi
if [ "$(id -u)" -ne 0 ]; then echo "Uruchom jako root." >&2; exit 1; fi

echo "== Pakiety"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git python3 tzdata ca-certificates tar >/dev/null

echo "== Czy sklep Mennicy wpuszcza ten serwer?"
code=$(curl -s -o /dev/null -w '%{http_code}' -m 30 -A "mennica-ceny/1.0 (prywatny skrypt do sledzenia cen)" \
  "https://inwestycje.mennica.com.pl/wp-json/wc/store/v1/products?category=160&per_page=1" || true)
echo "Odpowiedź sklepu: HTTP $code"
if [ "$code" != "200" ]; then
  echo "Sklep nie wpuszcza tego serwera (HTTP $code). Przerywam, nic nie zainstalowano." >&2
  exit 2
fi

echo "== Czy GitHub jest osiągalny?"
curl -fsS -m 30 -o /dev/null https://api.github.com/ || { echo "Brak połączenia z GitHubem (potrzebny IPv4)." >&2; exit 3; }

echo "== Runner GitHub Actions"
id "$RUNNER_USER" >/dev/null 2>&1 || useradd -m -s /bin/bash "$RUNNER_USER"
mkdir -p "$RUNNER_DIR"
case "$(uname -m)" in
  x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) echo "Nieobsługiwana architektura $(uname -m)" >&2; exit 4 ;;
esac
VER=$(curl -fsS https://api.github.com/repos/actions/runner/releases/latest | grep -m1 '"tag_name"' | sed -E 's/.*"v([^"]+)".*/\1/')
curl -fsSL -o /tmp/runner.tgz "https://github.com/actions/runner/releases/download/v${VER}/actions-runner-linux-${ARCH}-${VER}.tar.gz"
tar xzf /tmp/runner.tgz -C "$RUNNER_DIR"
rm -f /tmp/runner.tgz
"$RUNNER_DIR/bin/installdependencies.sh" >/dev/null || true
chown -R "$RUNNER_USER:$RUNNER_USER" "$RUNNER_DIR"

runuser -u "$RUNNER_USER" -- "$RUNNER_DIR/config.sh" --unattended --replace \
  --url "$REPO_URL" --token "$TOKEN" --name "mennica-pl" --labels "pl"

cd "$RUNNER_DIR"
./svc.sh install "$RUNNER_USER"
./svc.sh start

echo
echo "Gotowe. Runner 'mennica-pl' działa jako usługa i startuje sam po restarcie serwera."

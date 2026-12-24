"""Zakłada zgłoszenie na GitHubie o nowych hitach cenowych (GitHub wysyła je Andrzejowi mailem).

Czyta plik zapisany przez `fetch_prices.py --hits-file`. Bez pliku nic nie robi.
Wymaga zmiennych GITHUB_TOKEN i GITHUB_REPOSITORY (w GitHub Actions).
"""

import json
import os
import sys
import urllib.request
from pathlib import Path


def zl(grosze: int) -> str:
    return f"{grosze // 100:,}".replace(",", " ") + f",{grosze % 100:02d} zł"


def build_issue(hits: list[dict], owner: str) -> dict:
    first = hits[0]
    title = f"Hit cenowy: {first['producer']} {first['label']} za {zl(first['price_grosze'])}"
    if len(hits) > 1:
        title += f" i {len(hits) - 1} więcej"
    lines = [f"- [{h['producer']} {h['label']}]({h['url']}): **{zl(h['price_grosze'])}**"
             + ("" if h["in_stock"] else " (brak na stanie)") for h in hits]
    body = "Sklep Mennicy oznaczył te sztabki jako hit cenowy:\n\n" + "\n".join(lines) + (
        "\n\nCena z chwili odczytu, w sklepie mogła się już zmienić. "
        "Aplikacja nadal pokazuje ceny standardowe.")
    return {"title": title, "body": body, "assignees": [owner]}


def main(path: str) -> int:
    file = Path(path)
    if not file.exists():
        print("Brak nowych hitów cenowych.")
        return 0
    repo = os.environ["GITHUB_REPOSITORY"]
    issue = build_issue(json.loads(file.read_text(encoding="utf-8")), repo.split("/")[0])
    req = urllib.request.Request(
        f"https://api.github.com/repos/{repo}/issues", data=json.dumps(issue).encode("utf-8"), method="POST",
        headers={"Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        print("Zgłoszenie:", json.load(resp)["html_url"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))

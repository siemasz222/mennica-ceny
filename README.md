# Ceny sztabek Mennicy Polskiej

Codzienny zapis cen sztabek złota i srebra (wszystkich producentów) ze sklepu
[inwestycje.mennica.com.pl](https://inwestycje.mennica.com.pl/) i strona z wykresami:
**https://siemasz222.github.io/mennica-ceny/**

- `scraper/fetch_prices.py` pobiera ceny (API sklepu, sprawdzone ceną ze strony produktu) i notowania kruszcu ze stron odkupu.
- `scraper/fetch_www.py` pobiera ceny dziewięciu sztabek złota z firmowej strony www.mennica.com.pl, gdy sklep odrzuca odczyt (`price_check` = `www`). Uruchamia go `.github/workflows/www.yml` cztery razy dziennie; zostaje najnowsza cena z dnia, z godziną odczytu.
- `docs/data/` to zebrane dane: `prices.csv` (ceny w groszach), `spot.csv` (USD/oz i USD/PLN), `products.json` (opis sztabek).
- Strona pokazuje dla każdej gramatury najtańszą dostępną sztabkę, bez względu na producenta. Odlewane są zapisywane w danych, ale na stronie pomijane.
- `docs/` to dashboard publikowany przez GitHub Pages. `?demo=1` pokazuje go na losowych danych testowych.
- `.github/workflows/daily.yml` uruchamia odczyt codziennie o 10:07 czasu polskiego przez cały rok (crony 8:07 i 9:07 UTC, przebieg przed 10:00 w Polsce jest pomijany), z zapasowymi przebiegami o 9:37, 11:23 i 14:13 UTC. Minuty są celowo nierówne, bo starty o pełnej godzinie GitHub często opóźnia albo pomija.

## Lokalnie

```powershell
py scraper/fetch_prices.py --dry-run          # pobierz i pokaż, bez zapisu
py scraper/fetch_prices.py                    # zapisz dzisiejszy odczyt
py -m unittest discover -s scraper/tests -v   # testy
py -m http.server 8765 --directory docs       # dashboard pod http://localhost:8765
```

Plan i ustalenia z rozeznania: [PLAN.md](PLAN.md).

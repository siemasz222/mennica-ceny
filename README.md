# Ceny sztabek Mennicy Polskiej

Codzienny zapis cen sztabek złota i srebra Mennicy Polskiej ze sklepu
[inwestycje.mennica.com.pl](https://inwestycje.mennica.com.pl/) i strona z wykresami:
**https://siemasz222.github.io/mennica-ceny/**

- `scraper/fetch_prices.py` pobiera ceny (API sklepu, sprawdzone ceną ze strony produktu) i notowania kruszcu ze stron odkupu.
- `docs/data/` to zebrane dane: `prices.csv` (ceny w groszach), `spot.csv` (USD/oz i USD/PLN), `products.json` (opis sztabek).
- `docs/` to dashboard publikowany przez GitHub Pages. `?demo=1` pokazuje go na losowych danych testowych.
- `.github/workflows/daily.yml` uruchamia odczyt codziennie o 10:07 UTC (11:07 zimą, 12:07 latem), z zapasowymi przebiegami o 10:37, 12:23 i 15:13 UTC. Minuty są celowo nierówne, bo starty o pełnej godzinie GitHub często opóźnia albo pomija.

## Lokalnie

```powershell
py scraper/fetch_prices.py --dry-run          # pobierz i pokaż, bez zapisu
py scraper/fetch_prices.py                    # zapisz dzisiejszy odczyt
py -m unittest discover -s scraper/tests -v   # testy
py -m http.server 8765 --directory docs       # dashboard pod http://localhost:8765
```

Plan i ustalenia z rozeznania: [PLAN.md](PLAN.md).

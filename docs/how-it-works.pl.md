# Hangar: jak to działa (szczegóły techniczne)

Notatki dla osób, które chcą zrozumieć kod albo coś w nim zmienić. Opis dla użytkowników jest w [README](../README.pl.md).

**Folder danych**: `~/Library/Application Support/Hangar` (instalacje sprzed zmiany nazwy używają `~/Library/Application Support/Solaris - Work Management`). Zmienna `CLAUDE_DECK_DATA` pozwala wskazać inny folder, np. do testów.

**Instalacja z kodu**: `./install.sh` buduje aplikację, zamyka działającą i podmienia ją w `/Applications` przez przeniesienie starej wersji na bok. Nie używaj `cp -R` na zainstalowanej aplikacji: nadpisanie plików w miejscu może zabić sesje działające w tle (ich procesy używają binarki z pakietu aplikacji).

## Jak to działa
- **Konto** = katalog `CLAUDE_CONFIG_DIR` (np. `~/.claude-work`). Każdy tab działa pod swoim kontem, więc oba konta pracują równolegle.
- **Powiadomienia**: każda sesja startuje z `--settings <userData>/claude-deck-settings.json`. Ten plik dodaje hooki `Stop` / `Notification` / `UserPromptSubmit` / `SessionStart`, które wysyłają sygnał na lokalny port aplikacji (z tokenem).
- **Trwałość**: tab ma `sessionId` (`--session-id` przy tworzeniu, `--resume` po restarcie). Hooki aktualizują ID po `/clear`. Stan zapisywany jest atomowo (tmp + fsync + rename) przy każdej zmianie. Do tego `state.json.bak` i kopie co 15 min w `<folder danych>/backups`. Ustawiamy `cleanupPeriodDays: 36500`, żeby Claude nie kasował starych transkryptów.

## Sesje w tle (przetrwają zamknięcie aplikacji)
- Każdy tab działa w osobnym procesie „holder” (`holder.js`, uruchamiany tą samą binarką w trybie Node, `ELECTRON_RUN_AS_NODE=1`). Holder trzyma PTY z Claude i ostatnie ~600 KB wyjścia.
- Aplikacja łączy się z holderem przez gniazdo `/tmp/solaris-<uid>/<losowe>.s` (ścieżka zapisana w tabie jako `holder`). Po ponownym uruchomieniu podłącza się do działającej sesji i odtwarza ekran.
- ⌘Q zamyka tylko okno aplikacji, agenci pracują dalej. Menu aplikacji: „Zakończ, gdy agenci skończą pracę” oraz „Zakończ i zatrzymaj wszystkie sesje…” (⌘⌥Q, pyta, jeśli ktoś pracuje).
- Zamknięcie taba zatrzymuje jego holdera. Restart komputera kończy wszystkie sesje, a po starcie taby wznawiają rozmowy przez `--resume`, jak wcześniej.
- Hooki (`hook.sh` w folderze danych) zawsze zapisują status taba do `status/<tab>`, a potem wysyłają zdarzenie do aplikacji (port i token z pliku `hook-endpoint`, usuwanego przy zamknięciu). Gdy aplikacja jest zamknięta, zdarzenie trafia do `spool/`.
- Po starcie aplikacja podłącza się od razu do wszystkich sesji w tle (statusy są aktualne, także dla nieotwartych tabów), przetwarza `spool/` (zmiany ID sesji, nieprzeczytane, artefakty) i pokazuje jedno powiadomienie: kto skończył, kto czeka.
- Jeśli holder nie wystartuje, tab działa w trybie awaryjnym (stary sposób, z komunikatem w terminalu). Wymuszenie trybu awaryjnego: `SOLARIS_NO_HOLDER=1`.

## Kontekst, koszt i limity
- Aplikacja ustawia w sesjach własny `statusLine` (`statusline.sh` w folderze danych), który wysyła dane do aplikacji, a potem uruchamia własny status line konta, jeśli taki jest w jego `settings.json`.
- Pasek statusu pokazuje kontekst (%) i model. Koszt w $ tylko dla kont bez limitów planu (API), bo przy Pro/Max to jedynie teoretyczna wycena.
- Limity planu aktywnego konta w pasku statusu: 5h i 7d z paskiem zużycia, godziną resetu i prognozą („limit ~23:37”), kiedy limit się skończy przy obecnym tempie (z odczytów z ostatniej godziny dla 5h i 12 h dla 7d). Szczegóły po najechaniu. Odczyty są zapisywane w `state.json` (`limits`), więc prognoza przetrwa restart. Na tabie pojawia się % kontekstu od 70% (pomarańczowy) i 90% (czerwony). Pod nazwą konta są limity 5h / 7d (dla planów Pro/Max).

## Podgląd taba, przełącznik, szukanie
- Najechanie na tab pokazuje kartę: status, konto, folder, ostatnie polecenie, kontekst/koszt, ☕, czy sesja działa w tle.
- ⌘P: szybkie przełączanie między tabami wszystkich kont (i ostatnio zamkniętymi), szuka po nazwie, folderze, koncie i ostatnim poleceniu.
- ⌘F: szukanie w terminalu (⏎ / ⇧⏎ albo ⌘G / ⌘⇧G, przełączniki Aa i .*).

## Konta Claude
- Konto = osobny katalog konfiguracji Claude Code (`CLAUDE_CONFIG_DIR`) z własnym logowaniem, ustawieniami, historią i limitami.
- Dodawanie: **+** przy „Konta” (albo Pomoc → Dodaj konto). Nazwa uzupełnia katalog `~/.claude-<nazwa>`. Dla nowego katalogu Hangar od razu otwiera tab logowania (subskrypcja Pro/Max/Team albo klucz API z Anthropic Console). Istniejące logowanie: wskaż jego katalog, zwykle `~/.claude`.
- Pełna instrukcja w aplikacji: Pomoc → Jak dodać konto Claude.
- Przy pierwszym uruchomieniu Hangar sam wykrywa katalogi `~/.claude` i `~/.claude-*`.

## Instalacja na innym Macu
Wymagania: macOS na Apple Silicon (M1 i nowsze) oraz zainstalowany Claude Code (`curl -fsSL https://claude.ai/install.sh | bash`). Gdy go brakuje, tab pokazuje instrukcję instalacji.

1. Tutaj: `./dist.sh` tworzy `dist/Hangar-<wersja>-mac-arm64.zip`.
2. Przenieś zip na drugi Mac (AirDrop, dysk, chmura), rozpakuj i przeciągnij `Hangar.app` do `/Applications`.
3. Aplikacja nie jest podpisana certyfikatem Apple, więc macOS zablokuje pierwsze uruchomienie („nie można otworzyć” albo „jest uszkodzona”). Jednorazowo, w Terminalu na drugim Macu:
   `xattr -dr com.apple.quarantine /Applications/Hangar.app`
   (albo: Ustawienia systemowe → Prywatność i ochrona → „Otwórz mimo to”).
4. Dodaj konta (Pomoc → Jak dodać konto Claude) i zaloguj się.

Taby, układ i ustawienia nie przenoszą się: każdy Mac ma własny folder danych. Żeby dawać Hangar innym osobom bez kroku 3, potrzebne jest konto Apple Developer (99 USD rocznie), podpis certyfikatem Developer ID i notaryzacja. Mac z procesorem Intel wymaga osobnej wersji x64 (`electron-builder --mac --x64`), jeszcze nietestowanej.

## Ustawienia (⌘,)
- **Motyw**: 16 motywów dla całej aplikacji i terminala: Hangar ciemny/jasny, Północ (wysoki kontrast), Dracula, One Dark, Tokyo Night, Catppuccin Mocha/Latte, Nord, Gruvbox, Solarized ciemny/jasny, GitHub ciemny, Monokai, Rosé Pine, Everforest. Opcja „Dopasuj do trybu macOS” przełącza osobno wybrany motyw jasny i ciemny razem z systemem. Motywy są w `src/themes.js`.
- **Terminal**: czcionka (domyślnie Menlo; JetBrains Mono jest wbudowana w aplikację, licencja OFL w `src/fonts`; pozostałe na liście tylko jeśli są zainstalowane), rozmiar (też ⌘+ / ⌘−), odstęp między liniami i literami, kursor (blok, kreska, podkreślenie, miganie), historia przewijania, rozjaśnianie słabo widocznych kolorów, kopiowanie po zaznaczeniu.
- **Klikalne ścieżki plików**: ścieżki w wyjściu terminala (`src/app.ts`, `src/lib/util.js:42:7`, `./docs`, `~/notatki.md`) są podkreślane po najechaniu, jeśli istnieją (względem folderu taba). Kliknięcie otwiera plik na tej linii w wybranym edytorze (Cursor, VS Code, Windsurf, Zed, Sublime, Xcode albo aplikacja domyślna macOS), katalog w Finderze. ⌥+klik pokazuje plik w Finderze. Edytor wybierasz w Ustawieniach → Ścieżki plików.
- Zmiany działają od razu we wszystkich tabach i zapisują się między uruchomieniami. Otwieranie: menu Hangar → Ustawienia, ⌘, albo ⚙ na dole panelu kont.

## Panele (podział ekranu jak w tmux)
- Kilku agentów naraz na ekranie, także z różnych kont. Menu „Panele”: ⌘D podziel w prawo, ⌘⇧D podziel w dół, ⌘⌥1/2/3/4 układy (jeden, dwa obok siebie, trzy, siatka 2×2), ⌘⌥W zamknij panel (tab działa dalej), ⌘⇧⏎ powiększ panel, ⌘⌥ + strzałki przełączanie paneli.
- Aktywny panel ma ramkę w kolorze konta. Kliknięcie taba wstawia go do aktywnego panelu (albo przechodzi do panelu, w którym już jest). Taba można też przeciągnąć z paska tabów na panel. Granice między panelami można przeciągać.
- Taby widoczne w panelach nie są oznaczane jako nieprzeczytane. Układ zapamiętuje się między uruchomieniami.

## Ikona w pasku menu
- Tytuł: `↻2` pracuje, `●1` czeka na Ciebie. Menu: wszyscy agenci ze statusami (kliknięcie otwiera taba), limity 5h/7d każdego konta z prognozą, przełącznik ekranu, nowa sesja, zakończenie.
- Ikona jest widoczna, dopóki aplikacja działa, także z zamkniętym oknem (czerwony przycisk / ⌘W na ostatnim tabie). Po ⌘Q znika, choć agenci pracują dalej w tle.

## Panel artefaktów (prawa strona)
- Wysuwany panel z podglądem HTML (⌘⇧A albo ikona ◧ w pasku tabów). Szerokość zmieniasz, przeciągając lewą krawędź (dwuklik = 40%).
- Gdy Claude zapisze/edytuje plik `.html` (hook `PostToolUse` na Write/Edit), plik trafia na listę artefaktów taba i panel sam się wysuwa (przełącznik `auto`).
- Podgląd odświeża się sam po każdej zmianie pliku. Można też: ⌘O (wybór pliku), upuścić plik na panel albo wkleić ścieżkę / URL (np. `localhost:3000`).
- Lista artefaktów jest zapisana per tab w `state.json` (`artifacts`, `activeArtifact`). Strona działa w odizolowanym `<webview>` (bez Node), linki zewnętrzne otwierają się w przeglądarce.
- Hook `PostToolUse` dochodzi do sesji dopiero po jej ponownym uruchomieniu (nowe taby mają go od razu).

## Caffeinate (nie usypiaj komputera)
- Ikona ☕ na tabie (widoczna po najechaniu, ⌘⇧K albo menu kontekstowe) włącza blokadę usypiania. ⌥+klik albo ⌘⌥K: tryb „do końca zadania”, w którym blokada działa tylko, gdy agent pracuje, i sama się zdejmuje, gdy skończy. Działa jak `caffeinate -i`: system nie zaśnie z bezczynności, ale ekran może się wygasić.
- Blokadę trzyma osobny proces `keeper.js` (uruchamia systemowe `caffeinate`), więc działa też po zamknięciu aplikacji, gdy agenci pracują w tle. Tryb „do końca zadania” wyłącza się sam także wtedy (`hook.sh` usuwa plik w `caffeinate/` przy Stop). Keeper kończy się sam, gdy nic nie trzeba blokować. „Zakończ i zatrzymaj wszystkie sesje” zdejmuje wszystkie blokady.
- **Nie wygaszaj ekranu** (ustawienie całej aplikacji, przełącznik w lewym dolnym rogu, menu aplikacji albo ⌘⇧E): komputer nie zaśnie i ekran się nie wygasi (`caffeinate -di`), niezależnie od tabów.
- Blokada trzyma, dopóki choć jeden tab ma ☕. Ustawienie zostaje po restarcie, zamknięcie taba je wyłącza.
- W lewym dolnym rogu widać ramkę „Komputer nie zaśnie” z listą tabów i przyciskiem „Wyłącz”. Przy schowanym panelu kont ta informacja jest w pasku statusu.
- Zamknięcie klapy MacBooka i tak uśpi komputer (chyba że jest podpięty do zasilania i zewnętrznego monitora).

## Skróty
⌘T nowy tab · ⌘⇧N nowy tab w tym samym folderze · ⌘W zamknij · ⌘⇧T przywróć zamknięty · ⌘1–9 · ⌘⇧[ ] · ⌘J następny nieprzeczytany · ⌘⇧R zmień nazwę · ⌘B panel kont · ⌘⇧A panel artefaktów · ⌘⇧K caffeinate · ⌘⌥K caffeinate do końca zadania · ⌘⇧E nie wygaszaj ekranu · ⌘D / ⌘⇧D podział · ⌘⌥ strzałki panele · ⌘⇧⏎ zoom panelu · ⌘P przełącznik · ⌘F szukaj · ⌘⌥Q zakończ i zatrzymaj sesje · ⌘O otwórz HTML w panelu · ⌘+/− czcionka · Shift+Enter nowa linia

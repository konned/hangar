<p align="center"><img src="build/icon.png" width="128" alt="Ikona Hangar"></p>

<h1 align="center">Hangar</h1>

<p align="center">Terminal na macOS do pracy z wieloma agentami <a href="https://docs.claude.com/en/docs/claude-code/overview">Claude Code</a> jednocześnie: kilka kont Claude obok siebie, taby i panele, sesje, które pracują dalej po zamknięciu aplikacji, oraz powiadomienia, gdy agent skończy albo czeka na ciebie.</p>

<p align="center"><a href="README.md">English</a> · <a href="docs/how-it-works.pl.md">Jak to działa (szczegóły)</a></p>

> Hangar to niezależny projekt, niezwiązany z Anthropic ani przez nią niepromowany. „Claude” i „Claude Code” są znakami towarowymi Anthropic.

![Hangar: dwa konta Claude, agenci w tabach, statusy i limity](docs/screenshots/01-glowne-okno.png)

## Co potrafi

- **Kilka kont Claude naraz.** Każde konto to osobny katalog konfiguracji Claude Code (`CLAUDE_CONFIG_DIR`) z własnym logowaniem, ustawieniami, historią i limitami, np. prywatny Pro obok firmowego Team.
- **Taby i panele jak w tmux.** Do czterech agentów na ekranie jednocześnie, z dowolnych kont (⌘D, ⌘⇧D, ⌘⌥1–4, powiększenie ⌘⇧⏎).
- **Sesje przetrwają zamknięcie aplikacji.** Każdy agent działa w osobnym procesie w tle. Po ⌘Q agenci pracują dalej; po ponownym otwarciu Hangar podłącza się do nich razem z historią ekranu. Po restarcie komputera taby wznawiają rozmowy (`--resume`).
- **Wiesz, kto na ciebie czeka.** Status na każdym tabie (pracuje, czeka na decyzję, skończył), powiadomienia systemowe, licznik nieprzeczytanych, ⌘J do następnego agenta, który cię potrzebuje, oraz ikona w pasku menu ze statusem wszystkich agentów.
- **Limity pod kontrolą.** Pasek stanu pokazuje limit 5-godzinny i tygodniowy aktywnego konta, godziny resetu i prognozę, kiedy skończy się limit przy obecnym tempie. Do tego zapełnienie kontekstu.
- **Mac nie zaśnie.** Na tab (☕), opcjonalnie tylko do końca zadania agenta, albo dla całej aplikacji razem z niewygaszaniem ekranu. Działa także przy zamkniętej aplikacji.
- **Zwykły terminal obok agentów.** Pozycja „Ten komputer” w panelu bocznym otwiera twoją zwykłą powłokę, bez Claude, w tabie lub panelu obok agentów (⌘⌥T). Tak jak agenci, przetrwa zamknięcie aplikacji.
- **Panel artefaktów HTML i Markdown.** Gdy agent zapisze albo wspomni plik `.html` lub `.md`, panel boczny pokazuje podgląd (Markdown wyrenderowany) i odświeża go na żywo. Kliknięcie takiej ścieżki w terminalu też otwiera ją w panelu.
- **Czytaj historię i pisz jednocześnie.** Po przewinięciu w górę pole wpisywania zostaje przypięte na dole i odświeża się na żywo, więc możesz pisać, czytając wcześniejsze odpowiedzi. Kliknięcie w nie wraca na dół.
- **Klikalne ścieżki plików.** `src/app.ts:42` w wyjściu otwiera plik na tej linii w edytorze (Cursor, VS Code, Windsurf, Zed, Sublime, Xcode albo domyślna aplikacja macOS).
- **16 motywów kolorystycznych** (Dracula, Tokyo Night, Catppuccin, Nord, Gruvbox, Solarized, GitHub…), opcjonalnie zgodnie z trybem jasnym/ciemnym macOS. Do wyboru czcionki (w tym wbudowana JetBrains Mono), kursor i odstępy.
- **Szybkie przełączanie (⌘P), szukanie w terminalu (⌘F), karty z ostatnim poleceniem po najechaniu na tab.**

## Zrzuty ekranu

Projekty, konta i rozmowy na zrzutach to wymyślone dane demonstracyjne.

| | |
|---|---|
| ![Czterech agentów w panelach, w tym zwykły terminal](docs/screenshots/03-panele.png) | ![Raport Markdown w panelu artefaktów](docs/screenshots/02-panel-artefaktow.png) |
| Panele: agenci z dwóch kont i zwykły terminal | Panel artefaktów z wyrenderowanym raportem Markdown |
| ![Ustawienia z 16 motywami](docs/screenshots/04-ustawienia.png) | ![Jasny motyw (Catppuccin Latte)](docs/screenshots/05-jasny-motyw.png) |
| Ustawienia: motywy, czcionka, kursor | Jasny motyw (Catppuccin Latte) |

## Wymagania

- macOS na Apple Silicon (M1 i nowsze). Na Macach z procesorem Intel nie było testów.
- Zainstalowany [Claude Code](https://docs.claude.com/en/docs/claude-code/setup), dostępny w `PATH`:
  ```sh
  curl -fsSL https://claude.ai/install.sh | bash
  ```
- Subskrypcja Claude (Pro, Max, Team, Enterprise) albo klucz API z Anthropic Console.

## Instalacja

### Gotowa wersja

1. Pobierz `Hangar-<wersja>-mac-arm64.zip` z zakładki [Releases](../../releases), rozpakuj i przenieś `Hangar.app` do `/Applications`.
2. Aplikacja nie jest podpisana certyfikatem Apple Developer ID, więc macOS zablokuje pierwsze uruchomienie („nie można otworzyć” albo „jest uszkodzona”). Jednorazowo usuń blokadę:
   ```sh
   xattr -dr com.apple.quarantine /Applications/Hangar.app
   ```
   Albo otwórz ją raz przez Ustawienia systemowe → Prywatność i ochrona → „Otwórz mimo to”.

### Z kodu źródłowego

Potrzebujesz Node.js 20+ i Xcode Command Line Tools (`xcode-select --install`), bo `node-pty` to moduł natywny.

```sh
git clone https://github.com/konned/hangar.git
cd hangar
npm ci                # przebudowuje też node-pty dla Electrona
npm start             # uruchomienie w trybie deweloperskim
./install.sh          # budowa, podpis ad hoc i instalacja w /Applications
./dist.sh             # albo: zip w dist/ do przekazania dalej
```

`install.sh` zamyka działający Hangar, przenosi starą wersję na bok zamiast ją nadpisywać (dzięki temu agenci w tle działają dalej) i uruchamia nową.

## Pierwsze kroki

1. **Dodaj konto:** kliknij **+** obok „Konta”. Hangar podpowie katalog, np. `~/.claude-work`. Dla nowego katalogu od razu otworzy tab logowania: wybierz logowanie subskrypcją albo przez Console i zaloguj się w przeglądarce. Masz już zalogowanego Claude Code? Wskaż jego katalog, zwykle `~/.claude`. Przy pierwszym uruchomieniu Hangar sam wykrywa `~/.claude` i `~/.claude-*`. Pełna instrukcja w aplikacji: Pomoc → „Jak dodać konto Claude”.
2. **Otwórz sesję:** ⌘T, wybierz folder i konto.
3. **Pracuj z kilkoma agentami:** podział ekranu ⌘D, przełączanie ⌘P, przejście do agenta, który czeka, ⌘J.

## Skróty

| | |
|---|---|
| ⌘T / ⌘W / ⌘⇧T | nowy tab / zamknij / przywróć zamknięty |
| ⌘⌥T | nowy zwykły terminal (bez Claude) |
| ⌘1–9, ⌘⇧[ ] | przełączanie tabów |
| ⌘J | następny tab, który na ciebie czeka |
| ⌘P | szybkie przełączanie |
| ⌘F, ⌘G | szukanie w terminalu |
| ⌘D / ⌘⇧D | podział w prawo / w dół |
| ⌘⌥1–4, ⌘⌥ strzałki, ⌘⇧⏎, ⌘⌥W | układy, przejście między panelami, powiększenie, zamknięcie panelu |
| ⌘⇧A, ⌘O | panel artefaktów, otwórz w nim plik HTML |
| ⌘⇧O | otwórz bieżący artefakt w przeglądarce (albo ⌘-klik na ścieżce) |
| ⌘⇧K / ⌘⌥K | nie usypiaj (tab) / do końca zadania |
| ⌘⇧E | nie usypiaj i nie wygaszaj ekranu (cała aplikacja) |
| ⌘, | ustawienia: motyw, czcionka, kursor, edytor |
| ⌘Q / ⌘⌥Q | zakończ (agenci działają dalej) / zakończ i zatrzymaj wszystkie sesje |
| Shift+Enter | nowa linia w poleceniu |
| ⌘← ⌘→ ⌥← ⌥→ ⌘⌫ | początek/koniec linii, słowo w lewo/prawo, usuń linię |

## Jak to działa

- Electron + [xterm.js](https://xtermjs.org/) + [node-pty](https://github.com/microsoft/node-pty), bez innych zależności.
- `claude` z każdego taba działa w małym, odłączonym procesie „holder” (`holder.js`), który trzyma terminal i łączy się z aplikacją przez gniazdo Unix. Dlatego sesje przeżywają zamknięcie aplikacji.
- Hangar uruchamia Claude Code z dodatkowym plikiem `--settings`, który dodaje hooki (`Stop`, `Notification`, `UserPromptSubmit`, `SessionStart`, `PostToolUse`) i status line. Przekazują one aplikacji statusy, limity i zapisane pliki HTML przez `localhost` z losowym tokenem, a gdy aplikacja jest zamknięta, zapisują zdarzenia na dysku. Twoje własne `settings.json` i status line działają dalej.
- Blokadę usypiania trzyma systemowe `caffeinate`, uruchamiane przez mały proces pomocniczy (`keeper.js`).
- Dane aplikacji: `~/Library/Application Support/Hangar` (`state.json` z tabami i kopie zapasowe).

Szczegóły: [docs/how-it-works.pl.md](docs/how-it-works.pl.md).

## Prywatność

Hangar nigdzie nic nie wysyła: nie ma telemetrii ani własnych połączeń sieciowych, wszystko zostaje na twoim Macu. Sam Claude Code łączy się z Anthropic jak zwykle.

## Współpraca

Zgłoszenia i pull requesty są mile widziane. Dobre pierwsze tematy: wersje na Intel i uniwersalne, podpisywanie i notaryzacja w CI.

## Licencja

[MIT](LICENSE). Wbudowana czcionka JetBrains Mono: [SIL Open Font License 1.1](src/fonts/JetBrainsMono-OFL.txt).

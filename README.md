# DanceFloorCraft

Wtyczka Obsidian: baza utworów do treningu finałów Standard i Latin.

## Instalacja przez BRAT
1. Zainstaluj i włącz wtyczkę BRAT w Obsidianie.
2. Dodaj w BRAT adres tego repozytorium.
3. Włącz DanceFloorCraft.

## Nowa wersja
Zmień `version` w `manifest.json`, dopisz ją w `versions.json` i wypchnij na `main`.
Wydanie tworzy się automatycznie.

## Logowanie do Spotify (wymaga Premium)
1. Na https://developer.spotify.com/dashboard utwórz aplikację (API: Web API).
2. Jako Redirect URI dodaj `obsidian://dancefloorcraft`.
3. Skopiuj Client ID do ustawień wtyczki i dotknij „Zaloguj”. Client Secret nie jest potrzebny.

Tokeny logowania są zapisane w `data.json` w folderze wtyczki. Nie udostępniaj tego pliku.

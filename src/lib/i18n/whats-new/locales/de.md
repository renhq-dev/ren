---
version: 0.6.0
locale: de
sourceDigest: 6aff3428dcd534c5c7cf2ab3e7c66a14c3fb5658d6cf15bfdb0df63f13020118
---

### Hinzugefügt

- **Alternative Harness-Konten:** Füge alternative Harness-Konten in den Einstellungen hinzu, konfiguriere sie und melde dich dort an – mit verwalteten Kontoverzeichnissen, eigenen Umgebungen, expliziten Speicherformularen und Nutzungszuordnung pro Konto.
- **Sofortige Terminal-Tabs:** Öffne neue Terminal-Tabs sofort und reihe Eingaben ein, während sich das Terminal verbindet, inklusive direktem Erneut versuchen bei Fehlern.
- **Hostübergreifende archivierte Threads und Worktrees im Schnellwechsler:** Durchsuche und finde archivierte Threads und Worktrees zusammengeführt über alle verbundenen Hosts hinweg.
- **Umbenennen des Primärhosts:** Benenne den Primärhost in den Einstellungen um und synchronisiere seinen Anzeigenamen über alle Clients hinweg.
- **Zwei-Wege-Routing für Host-Werkzeuge:** Leite Agenten-Werkzeuge über authentifizierte Host-Verbindungen zurück, inklusive wechselseitigem Host-Kontext zwischen verbundenen Rechnern.
- **Wiederherstellung ruhender Threads und Zielmodelle:** Stelle gespeicherte Eingabefeld-Einstellungen für ruhende Threads samt vorgeladenen Skills wieder her und zeige Zielmodelle bei `create_agent`-Schritten an.
- **Dynamische Harness-Erkennung und Kontingentverfolgung:** Erkenne Modelle und Reasoning-Optionen von Claude Code direkt aus der aktiven CLI, prüfe und aktualisiere die Antigravity-CLI, lies Antigravity-Kontingente über `agy usage` aus und melde erschöpfte Premium-Kontingente von GitHub Copilot.

### Geändert

- **Daemon auf Paseo `v0.23.0` synchronisiert:** Stelle die Terminal-Emulation auf Ghostty VT um, verlagere Arbeitsbereiche, Threads, Quittungen und verwaltete Kontogeheimnisse nach SQLite, lade Zeitleisten mit begrenzten Zeilenankern statt vollständigen Verlaufsabrufen nach, streame Live-Heartbeat-Sammlungen und setze direkte Host-Geräteregistrierung, Ablauf und Widerruf durch.
- **Getrennte Host-Updates und iOS-Kompatibilität:** Trenne Hinweise zu Host-Releases von nativen iOS-Kompatibilitätsprüfungen (`minNativeApi`) und löse TestFlight-Builds von Tag-Releases.
- **Überarbeitete Texte und Einrichtung im gesamten Produkt:** Vereinheitliche Begriffe und Formulierungen in allen neun Sprachen, gruppiere Wiederherstellungsaktionen bei der Einrichtung und verfeinere Onboarding, Dialogpfade, Einstellungsformulare und Diagnosen in schmalen Bereichen.
- **Flüssigeres Streaming, iOS-Tastatur und Bewegungsleistung:** Bündele Wort-Einblendungen beim Streaming, gib unterbrochene und nicht sichtbare Animationen frei, cache Geometrien von Medienbetrachter und Schubladen, fasse iOS-Tastaturbewegungen ab der Ruheposition zusammen und senke die Hauptthread-Last in langen Sitzungen.

### Behoben

- **Codex-Bildansichten und lokale Medien:** Falte `imageView`-Einträge von Codex in Leseschritte mit inhaltsgehashten Live-Snapshots ein, respektiere benutzerdefinierte `worktrees.root`-Pfade, liefere `paseo-attachments` über lokale Medien aus und stelle fehlende abschließende Codex-Antworten beim Neuladen wieder her.
- **Stabilität von iOS-Tastatur und Eingabefeld:** Halte das Eingabefeld ruhig, wenn Vorschläge für zuletzt Kopiertes erscheinen oder verschwinden, melde den Tastaturstatus vor Größenänderungen und halte mitwachsende Docks sauber ausgerichtet.
- **Multi-Host-Stabilität und Ausfälle entfernter Hosts:** Halte Subagenten bei Ausfällen verbundener Hosts sauber zurück, bewahre verschachtelte Aufmerksamkeitsmarkierungen, isoliere geroutete Clients sowie Uploads und erzwinge Host-Herkunft und Routen-Laufzeiten über Wiederverbindungen hinweg.
- **Zuverlässigkeit von Harnesses, Diktieren und Oberfläche:** Bewahre Kontoverzeichnisse beim Anmelde-Fallback, stelle lokale Parakeet-v3-Diktierdownloads mit serialisierten Worker-Watchdogs wieder her, halte die letzte Nachricht bei oberen Hinweisen und Overlay-Größenänderungen stabil, raste aktive Auswahlzeilen direkt ein und sichere Scroll- sowie Sheet-Messungen durch Fuzz-Tests ab.

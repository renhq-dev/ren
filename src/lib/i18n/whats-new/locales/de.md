---
version: 0.7.0
locale: de
sourceDigest: 041dd45b7ab214fd15f474033e3a91bccc56950df68a3fd18017430ec8e48ae5
---

### Hinzugefügt

- **Native Workflows:** Führe wiederverwendbare JavaScript-Workflows in QuickJS mit beständiger SQLite-Wiederholung, speicherortübergreifender Worker-Wiederverwendung, dauerhaftem Ausführungsverlauf samt Fortsetzen, Bewertungen und Roh-Ergebnissen, Live-Fortschritt in der rechten Seitenleiste und Timeline sowie dem integrierten Skill `ren-workflow` aus.
- **Native Schwärme:** Koordiniere Peer-Threads in einem Worktree über ein hostbezogenes SQLite-Board mit serialisierten Git-Commits, einem responsiven Board-Dialog, Inspektion von Hintergrund-Peers und gesammelten Koordinator-Blockern in der linken und rechten Seitenleiste.
- **Verwaltete Hosts und Flotten-Updates:** Liefere signierte und notarisierte Host-Laufzeiten für Apple Silicon und Linux mit automatischem Rollback, integrierter Mac-Einrichtung (Diesen Mac verwenden) und npm-Migration in `ren.app`, nutzerinitiierten Updates im Leerlauf sowie Flotten-Update-Steuerung über mehrere Hosts in Einstellungen › Hosts.
- **Live-Checklisten und Sprung zur Antwort:** Prüfe die Live-Checkliste eines aktiven Zuges über ein einklappbares Popover in der Statuszeile und springe in langen Threads direkt zum Anfang der letzten Antwort.
- **Primärhost-Wechsel auf dem Mac und aufgeteilte rechte Seitenleiste:** Wähle und merke dir in `ren.app` unter Einstellungen › Hosts einen entfernten Primärhost und durchsuche Gestartet von getrennt von Subagenten in der rechten Seitenleiste.
- **Singleton-Threads und Wiederverwendung lokaler Workspaces:** Vermeide doppelte parallele Thread-Erstellung über `singletonKey` bei `create_agent` und nutze bestehende lokale Verzeichnis-Workspaces über `reuseExisting` bei `create_workspace` wieder.

### Geändert

- **Migration auf Solid 2 und striktere Reaktivität:** Das Frontend läuft nun auf Solid 2.0.6 mit Zustandsableitung beim ersten Rendern, stabilem Listenabgleich, Text- und Tab-Messung vor dem ersten Zeichnen sowie geringerem reaktivem Aufwand in Timeline, Eingabefeld und Aktivitätszeilen.
- **Daemon auf Paseo `v0.23.3` synchronisiert:** Seitenweise Thread-Suche und Verlauf laufen über indizierte SQLite-Abfragen, SQLite-Schreiblast bei Thread-Updates sinkt, Plugin-Aufrufverbindungen öffnen sich erst bei Bedarf, direkte Einladungslinks funktionieren auch mit führendem Loopback-Listener und Plugins können projektlose Workspaces anlegen.
- **Mattglas-Kopfzeile im Hauptbereich und vereinheitlichte Karten:** Die Mattglas-Kopfzeile im Hauptbereich erhielt verfeinerte Randunschärfe und eine reine Ring-Kontextanzeige; Abstände und Kopier-Steuerelemente für Workflow-, Nachrichten- und Seitenleistenkarten wurden vereinheitlicht, Workflow-Karten in der Seitenleiste starten eingeklappt und `render_visual` nutzt standardmäßig den statischen Modus.
- **iOS-Tastaturflug und Zustellung von Service-Weckrufen:** Der native iOS-Tastaturflug wurde um interaktives Wegwischen in Scroll-Ansichten und asynchrone Fokus-Wiederherstellung im Eingabefeld erweitert; Workflow- und Service-Weckrufe steuern laufende Züge an, ohne eingereihte Nutzereingaben zu verdrängen, und das Eingabefeld unterstützt dauerhaftes `Enter`-Verhalten.

### Behoben

- **Timeline-Scrollen, Streaming und Fokus-Stabilität:** Automatisches Folgen und sanftes Scrollen weichen nativen Touch- und Mausrad-Eingaben sofort, unterbrochene Bewegungen und Größenanpassungen rasten ohne Sprünge ein, Live-Tool-Zeilen, Checklisten und Fokus bleiben über Updates und Thread-Wechsel hinweg stabil und zusammengesetzte Felder sind vor doppelten Fokusringen geschützt.
- **Offline-Hinweise für Hosts, Vorschauen und Zuverlässigkeit im Eingabefeld:** Verbindungsabbrüche zu Hosts zeigen einheitliche Hinweise bei erhaltenen zwischengespeicherten Aktivitäten und Timelines über Wiederverbindungen hinweg, Senden und Speicherort-Auswahl neuer Threads auf iOS wurden repariert, das Eingabefeld bleibt beim Beenden des Diktats ruhig und verzeichnisübergreifende Peer-Symlinks, Peer-Videos sowie relative Timeline-Links öffnen zuverlässig.
- **Harnesses, Nachrichtenzustellung und Daemon-Robustheit:** Direktsendungen werden vor dem Laden des Verlaufs gespeichert, während wiederholbare Quittungen und die Reihenfolge durch Stopp gehaltener Harness-Wechsel gewahrt bleiben; eingereihte Eingaben laufen bei Harnesses ohne Modi weiter, Threads lassen sich nach Leerlauf-Bereinigung zurückspulen, abgelaufene Codex-Nutzungsanmeldungen erneuern sich bei HTTP 401 und trennen Codex-Business-Plätze, und Probleme bei Codex-Reload/Unarchive/Custom-Provider-Fortsetzung, fehlgeschlagener Claude-Abfragevorbereitung, autonomer OMP-Zugsteuerung, CodeBuddy-ACP-Aufwand und ACP-Override-Argumenten wurden behoben.
- **Workflows, Schwärme und Paketierung:** Wiederholte Workflow-Phasen werden sauber zurückgesetzt samt synchronisierten Worker-Titeln und threadübergreifenden Lesezugriffen, Schwarm-Commits bleiben an den aktiven Git-Branch gebunden, macOS-Host-Archive enthalten keine AppleDouble-Metadaten mehr und `pnpm run deploy` funktioniert auch aus verknüpften Worktrees des besitzenden Checkouts.

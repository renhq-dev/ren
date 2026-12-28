---
version: 0.4.0
locale: de
sourceDigest: c2c0f69942e755bfdf9cebefcd82c771a55e29c618a536974e827ede1e9e1b7a
---

### Hinzugefügt

- **Lokalisierung in neun Sprachen:** Nutze `ren` auf Englisch, Japanisch, Spanisch, vereinfachtem Chinesisch, traditionellem Chinesisch, Koreanisch, Deutsch, Französisch und brasilianischem Portugiesisch – mit Sprachauswahl unter Einstellungen › Allgemein › Sprache, flackerfreiem Start in der gewählten Sprache, lokalisierten Apple-App-Paketen und lokalisierten Neuigkeiten.
- **Portable Host-übergreifende Forks und dateibasierte Übergaben:** Forke Threads über Remote-Hosts hinweg mit pfadbereinigten portablen Übergaben, ersetze die LLM-Kompaktierung durch einheitliche dateibasierte Übergaben, prüfe Fork-Umfang und Vorschau in einem ruhigen Hero-Layout ohne Chips und markiere geforkte Durchgang-1-Verläufe mit einer Abschnittslinie.
- **Interaktive Entwurf-Schaltflächen in Visualisierungen:** Unterstütze `data-ren-draft`-Schaltflächen in eingebetteten Visualisierungen und im Visualisierungsdialog, damit Diagramme und Grafiken den Entwurf im Eingabefeld direkt befüllen können.
- **Katzen-App-Icon und einheitlich schwarzer Start:** Übernimm das neue App-Icon mit sitzender Katze, das Seitenleisten-Symbol und maskierbare PWA-Icons zusammen mit einheitlich tiefschwarzen Boot- und Startflächen.
- **Neuigkeiten in den Einstellungen und im Schnellwechsler:** Lies Versionshinweise direkt in Einstellungen › Über ren oder öffne sie unmittelbar über den Schnellwechsler.
- **Worktree-Einrichtung in der Rechten Seitenleiste:** Prüfe und begutachte die Worktree-Einrichtung (`ren.json`, einschließlich blockierter Konfigurationen) direkt unter Speicherort in der Rechten Seitenleiste und im Lesedialog.
- **Antigravity-Kompaktierungsmarkierungen:** Gib Abschnittsmarkierungen in der Zeitleiste aus, wenn Antigravity den Kontext kompaktiert, und lösche veraltete Kontextnutzungsanzeigen.
- **iOS-Wiederherstellung bei Vordergrundwechsel und Netzwerkwechsel:** Verbinde native Vordergrund-Wakes, `NWPathMonitor`, WebContent-Prozesswiederherstellung und Einrichtungswiederholungen unter iOS, damit mobile Verbindungen nach dem Ruhezustand oder Netzwerkwechsel sauber wiederhergestellt werden.
- **Randlose mobile Blätter und Forced-Colors-Parität:** Dehne mobile Blätter mit einem Safe-Area-Verlauf am unteren Rand bis an die Kanten aus, koordiniere gemeinsame Dialog-Hintergründe bei Wechseln und ergänze vollständige Forced-Colors-Kontrastparität für Steuerelemente, Suchhervorhebungen und Bildlaufleisten.

### Geändert

- **Kalibrierte Slate- und Black-Design-Tokens:** Richte die neutrale Slate-Skala an einer 262-Grad-OKLCH-Achse aus, kalibriere gedämpfte APCA-Textfarben und P3-Semantiksignale, balanciere schwebende Black-Glasflächen, töne Slate-Schatten ein und hebe den Platzhalterkontrast in Slate auf AA an.
- **Stabile Klickziele und Layout-Ergonomie:** Friere flüchtige Listen- und Auswahlsortierungen während der Interaktion ein, um springende Klickziele zu vermeiden, beseitige kumulative Layoutverschiebungen bei Update-Prüfungen und Aktualisierungsplätzen, stabilisiere die angedockte Rechte Seitenleiste auf Neuer Thread, vergrößere die Ablagefläche im Eingang und richte Terminal-Hinweise oben mittig aus.
- **Feinschliff für Lesebereich, Eingabefeld, Git und Einstellungen:** Verfeinere Markdown-Typografie, Diffs und Tabellen im Lesebereich, Tempo-Zeiger in der Nutzung, Live-Aktivitäts-Punkte gegenüber belegten Steueranzeigen, Einblendungen am oberen Rand beim Seitenleistengleiten, Eingabeaufforderungen, Auswahllisten sowie das Scrollen bei niedrigen Viewports in den Einstellungen und im Eingabefeld.
- **Hauptthread-Leistung und virtualisierte Zeitleiste:** Behalte gerenderte virtuelle Zeilenfenster innerhalb der Overscan-Ränder bei, optimiere das Durchschalten von Suchhervorhebungen, vereinfache das Markdown-Blockpatching und Scroll-Verläufe, reduziere Start-Reflows sowie Hover-Glide-Aktivität und entferne ungenutzte Codepfade.
- **Härtung von Sicherheit, Architektur und Browser-Mindestanforderungen:** Ergänze Stage-A-Edge-Sicherheitsheader, ersetze den eigenen WebSocket-Server durch `ws`, parse Visualisierungs-HTML mit tiefenbegrenztem `parse5`, vereinheitliche typisierte Edge-HTTP- und Rust-TS-Bridge-Verträge, grenze `unsafe`-Blöcke in Rust ein, hebe die Mindest-Browserversion an und erzwinge striktes TypeScript (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) samt begrenzten Fuzz-Suiten über Frontend, Server, Daemon und native Schicht hinweg.

### Behoben

- **Mobile Schubladen, Blätter und Navigation:** Stelle Wischgesten zum Öffnen und Schließen der linken Schublade wieder her, schütze Kantenwischgesten über horizontal scrollenden Bereichen, verhindere abgebrochene Ziehbewegungen und Zurückschnappen, nutze `replaceState` für Thread-Wechsel auf Mobilgeräten sowie in eigenständigen PWAs und halte Hintergründe während des Wegwischens anklickbar.
- **Zuverlässigkeit von Forks, Eingabefeld und Zeitleiste:** Behalte frühere fehlgeschlagene Sendevorgänge beim Zusammenführen bei, lasse zurückgespulte Transkripte weiter entfernbar, bewahre den Fokus bei Wiederholen und beim Abschluss im Wartet-auf-Menü, sichere zu große Such-Regexes und gebrochene Zähler ab und verhindere Regressionen bei Entwurfskapazität oder Leerzeichen in Visualisierungen.
- **Speicherorte, Hosts und Wiederverbindungen:** Warte auf die Bereitschaft des Host-Katalogs, bevor Speicherort-Zeilen gerendert werden, halte Host-Auswahllisten auf Smartphones bei Verbindungsabbrüchen eingehängt, härte die mobile Abbrucherkennung und Wiederherstellung hängender Verbindungen und melde Tailscale-Konflikte klar.
- **Sicherheit bei Antigravity, Übergaben und Daemon:** Korrigiere die Nutzungsunterdrückung bei Antigravity-Kompaktierungen, das Leeren von Lenkungsnachrichten und die Deduplizierung nach Durchgängen, schließe fehlersicher bei werkzeugfähiger Kompaktierung ab, bereinige portable Übergabepfade und Zugangsdaten-Schlüssel, weise quellenbezogene Wildcard-Git-Refspecs ab und bewahre Dateiberechtigungen.
- **Feinschliff für Einstellungen, Updates und Lokalisierung:** Erhalte eine ausstehende Sprachauswahl über Neumontagen der Einstellungen hinweg, behalte native Update-Fehlermeldungen bei erneuten Prüfungen bei, schütze IME-Eingabesemantik sowie Tabellenkopf-Scopes und erhalte Leerzeichen und Zeilenumbrüche beim Kürzen von Dateinamen.

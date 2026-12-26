---
version: 0.3.0
locale: de
sourceDigest: 7d121bcbec0746d66dfb3204d8ab3db4094d57a0b1ff5529f17d5a08fb9356fd
---

### Hinzugefügt

- **Black-Oberflächenmodus:** Wähle zwischen Slate und der neuen dunklen Oberfläche Black mit überarbeiteter Tiefenhierarchie und eingebetteten Visualisierungen, die sich dem Erscheinungsbild anpassen.
- **Subagent-Baum und einheitliche Lesenavigation:** Prüfe aktive, wartende und abgeschlossene Subagents (einschließlich Harness- und archivierter Subagents) in einem einheitlichen Baum, wechsle im Lesebereich oder Schnellwechsler zwischen ihnen und springe über die einheitliche Zurück-Kapsel in der Thread-Titelleiste zurück.
- **Dialog „Neuigkeiten“:** Lies die Versionshinweise der laufenden Version offline über Einstellungen › Über oder den Update-Hinweis in der linken Seitenleiste.
- **Git-Dateibaum und intelligente Diff-Sortierung:** Durchsuche Änderungen über das einheitliche Ansicht-Popover als kompakten Dateibaum oder flache Liste, sortiere Diffs über die Sortierauswahl in intelligenter Reihenfolge und blättere auf Mobilgeräten per Wischgeste durch Diffs.
- **Kurzbefehl zum Archivieren von Threads:** Archiviere den aktuellen Thread direkt per Tastatur – mit Overlay-Schutz und nahtloser Fokusführung.
- **Automatische Aktualisierung inaktiver Haupt-Checkouts:** Aktualisiert den Haupt-Checkout eines Projekts automatisch, sobald sein letzter aktiver Thread in den Leerlauf wechselt.
- **CLI-Weiterleitung:** Führe Unterbefehle von `ren-daemon` direkt über `ren` aus.
- **Diagnosen ungelöster Harness-Probleme:** Zeigt ungelöste Harness-Probleme direkt im Popover „Nutzung“ an.
- **Startende Threads ziehen:** Ziehe und ordne Threads in der linken Seitenleiste bereits während sie noch starten.

### Geändert

- **Erlebnis für neue Threads:** Verwendet die zentrierte Ansicht „Neuer Thread“ mit rahmenloser Speicherortleiste als leeren Ausgangszustand und entfernt die temporäre Entwurfszeile der Seitenleiste sowie passive Abschnitte der rechten Seitenleiste.
- **Medienkacheln und einheitliche Medienansicht:** Vereinheitlicht Bild- und Videoanhangskacheln mit Grenzen des Hauptbereichs, einer einheitlichen zoombaren Medienansicht (inklusive iOS-Trackpad-Zoom) und Tastatur-Fokusbindung.
- **Dreistufiges Fokusring-System und Tastaturergonomie:** Führt ein dreistufiges Fokusring-System (Inline-Steuerelemente, gerahmte Scrollbereiche und begrenzte Scrollzonen), wandernden Tabindex in Listen und Menüs, Schutz gegen gedrückt gehaltenes Enter, Live-Ansagen für Kopier- und Bestätigungsvorgänge sowie durchlässige Tooltips ein.
- **Ruhige permanente Kopierleiste und verfeinerte Oberfläche:** Ersetzt hover-abhängige Kopierschaltflächen durch eine ruhige permanente Leiste, verfeinert das schwebende Slate-Glas und den AA-Kontrast, vereinheitlicht Eck-Icon-Badges, rendert redaktionelle Fehlerkarten in der Zeitleiste und ersetzt die Start-Wortmarke durch eine präzise App-Kachel.
- **Bewegungs- und Darstellungsleistung:** Öffnet tastaturausgelöste Overlays sofort bei strafferen Zeigerfedern, verringert Layout-Neuberechnungen in Zeitleiste, Seitenleisten, Eingabefeld und Popovern und isoliert reaktives Tracking, um O(N)-Folgeupdates zu vermeiden.
- **Härtung von Server, Hosts und nativer Schicht:** Setzt typisierte Sicherheitsrichtlinien für Edge-Routen und native Befehlszuordnungen durch, speichert `lastUsage` dauerhaft an Threads, vereinheitlicht die Konfigurationszuständigkeit pro Host und führt strengere Rust/Clippy-Regeln mit vergiftungssicheren Locks und ACL-Synchronisationstests ein.

### Behoben

- **Wiederherstellung bei Verbindungsabbruch während des Sendens:** Stellt laufende Nachrichten nach Verbindungsabbrüchen über Empfangsbestätigungen, Warteschlangen-Markierungen und Protokoll-Ablehnungsflags wieder her, sodass fehlgeschlagene Sendungen weder fälschlich bestätigt werden noch Wiederholungen blockieren.
- **Kontinuität von Subagents und Zeitleiste:** Hält fehlgeschlagene Harness-Subagents unter archivierten Subagents sichtbar und ansteuerbar, entfernt die Scrollrad-Sperre für sauberes Weiterscrollen in verschachtelten Tool-Details, bewahrt Kontingent-Fortsetzungen über Trenner hinweg und behebt Höhenflackern sowie Seitenbalken in Videovorschauen.
- **Zuverlässigkeit von Seitenleiste und Host-Konfiguration:** Bewahrt Thread-Position und Anheftungen beim Löschen eines Ordners, wiederholt das Auslesen von Remote-Host-Konfigurationen beim Wiederverbinden und behebt die tabübergreifende Bereinigung von Entwurfsordnern.
- **Feinschliff für Tastatur, IME und Touch:** Erhält die Fokuskontinuität über asynchrone Übergänge, Dialoge und scharfgeschaltete Bestätigungen hinweg (ein einzelnes Escape bricht alle ab), schützt IME-Eingaben sowie wiederholtes Enter und sorgt auf Smartphones für klar getrennte, vollhohe Tippziele bei geteilten Kapseln.
- **Visualisierungen, Terminals und lokale Medien:** Synchronisiert Terminal-Farbpaletten beim Wiederverbinden neu, isoliert lokale Medienansicht-Bild-URLs von WebKit-Vorschaucaches, entfernt nicht vertrauenswürdige Markdown-data-Attribute und hält Scroll-Ausblendungen gerahmter Textfelder beim Tippen synchron.

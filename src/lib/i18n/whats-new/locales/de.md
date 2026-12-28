---
version: 0.5.0
locale: de
sourceDigest: 7eb7a470a684ef447a82b9968e84c3afad79c102aa39cf97055f5e3aa1b8e8df
---

### Hinzugefügt

- **Multi-Host-Kontext und hostübergreifende Speicherortsuche:** Zeige Host-Kontext über Threads, Einstellungen, Git, Terminals und Dateivorschauen hinweg an, trenne Hosts klar von Konten mit einem vereinfachten Eingabefeld und durchsuche Speicherorte über verbundene Hosts hinweg vor der Auswahl.
- **Projekt- und Checkout-Standards:** Lege pro Host Standards für neue Threads auf Projekten und Checkouts fest (begrenzt auf gespeicherte Profile) und löse pro Entwurf ein einziges globales Lieblingsprojekt auf.
- **Verbindungszustand und Steuerung der Seitenleisten-Delegation:** Prüfe den Verbindungszustand entfernter Hosts samt bereinigten Diagnosen, verwalte die Seitenleisten-Delegation getrennt vom Host-Routing und spiele Offline-Ordnerbearbeitungen mit sequenzierten Ordner-Aliasen und Batch-Grenzen wieder ein.
- **Token-Diff-Hervorhebungen und Git-Leerzeichenfilter:** Hebe geänderte Tokens in Bearbeitungs- und Git-Diff-Zeilen hervor und zeige Leerzeichenänderungen standardmäßig mit einem dauerhaften Leerzeichenfilter an.
- **Heartbeat-Steuerung in der Rechten Seitenleiste:** Prüfe und starte Thread-Heartbeats direkt unter Hintergrund in der Rechten Seitenleiste.
- **Eingabe-Verlauf ohne Nachladen und Hervorheben eingehender Nachrichten:** Rufe ältere Eingaben aus dem Eingabefeld ab, ohne die Zeitleiste nachzuladen, und hebe eingehende Thread-Nachrichten beim Eintreffen hervor.
- **Remote-MCP-Dateianhänge und Host-Werkzeugrouting:** Hänge Aufrufer-Dateien an lokale und entfernte MCP-Thread-Anfragen an und leite die Werkzeuge `archive` und `cancel` an verbundene Remote-Hosts weiter.

### Geändert

- **Schnellerer Start, virtualisierte Zeitleiste und leichtere Pakete:** Lade sekundäre Bereiche, Schnellwechsler-Ergebnisse und Visualisierungen verzögert, teile die Rechte Seitenleiste auf, begrenze Sitzungscaches, halte virtuelle Zeitleistenzeilen bei Aktualisierungen stabil, schalte geschlossene mobile Schubladen unter iOS in den Leerlauf, streame Nutzungsberichte entfernter Hosts und verschlanke das Daemon-Paket-Staging (ohne die Produktions-Designgalerie).
- **Gehärtete Absturzgrenzen und native Befehlsautorisierung:** Härte Parser-, Visualisierungs-, Server- und Shell-Absturzgrenzen durch Fuzz-Tests, prüfe die native Befehlsautorisierung mit einem `syn`-AST-Visitor und biete bei Startfehlern kopierbare Absturzdiagnosen direkt neben Neu laden an.
- **Feinschliff beim Ziehen und sauberere Subagenten-Bäume:** Richte das Ablegen gezogener Threads am Zeileneinzug mit Hervorhebung der Quellgruppe und sichtbaren Statusabzeichen aus, entferne archivierte Threads aus dem Subagenten-Baum und vereinheitliche Dialog-Kopfzeilenhöhen, Eckabstände, Spinner-Ausrichtung sowie mobile Schrittabstände.

### Behoben

- **Multi-Host-Wiederherstellung, Routing und Offline-Seitenleisten-Wiedergabe:** Halte entfernte Threads, Hinweise, Eingabefeld-Steuerelemente, Ziele, Terminals und Entwurfskataloge über Aufwach-Wiederverbindungen, Routenwiederherstellungen und Host-Neustarts hinweg stabil, übersetze entfernte Erwähnungen, Eingabeverläufe und Nachrichtenlinks im Rahmen des Primärhosts und bewahre Ordneridentität sowie Offline-Bearbeitungen bei unterbrochener Wiedergabe.
- **Tastaturfokus und Barrierefreiheit:** Bewahre den Fokus über Thread-Wechsel, Zeilenentfernungen, gestapelte Overlays, Menüs und Touch-Schließungen hinweg, respektiere bewusstes Verlassen des Fokus bei sich ändernden Roving-Elementen, verknüpfe Steuerelemente mit ihren Bereichen und halte lokalisierte Aktionen sowie Statusbezeichnungen auf schmalen Bildschirmen lesbar.
- **Zuverlässigkeit von Eingabefeld, Git, Zeitleiste, Sprache und Einstellungen:** Isoliere Entwürfe, Eingabeabruf, Warteschlangenaktionen und Git-Checkout-Ladevorgänge zwischen Wechseln, halte zurückgespulte Nachrichten aus Live- und nachgeladenem Verlauf fern, gib unterbrochenes Diktieren sauber frei, härte die Wiederherstellung des Medienbetrachters, entschärfe Bestätigungen ausgeblendeter Skills und bewahre Zeitpläne sowie Kontoentwürfe.
- **Stabilität von Daemon, Server und nativer Schicht:** Bewahre funktionierende Server-Pins und gespeicherte Mediendateien bei fehlgeschlagenen nativen Vorgängen, schließe hängende Tunnel und räume abgelaufene Serverbefehle auf, brich veraltete Überwachungs- und Thread-Arbeiten ab, prüfe MCP-Dateisendungen vorab mit Raster-MIME-Erkennung und isoliere lokale Bereinigungsergebnisse sowie Detach-Elternsuchen.

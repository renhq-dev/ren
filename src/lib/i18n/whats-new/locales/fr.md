---
version: 0.3.0
locale: fr
sourceDigest: 7d121bcbec0746d66dfb3204d8ab3db4094d57a0b1ff5529f17d5a08fb9356fd
---

### Ajouts

- **Mode de surface Black :** choisissez entre Slate et la nouvelle surface noire Black, avec une hiérarchie d’élévation repensée et des visuels intégrés qui s’adaptent au thème.
- **Arborescence des sous-agents et navigation de lecture unifiée :** inspectez les sous-agents actifs, en attente et terminés (y compris les sous-agents de harness et archivés) dans une arborescence unique, passez d’un sous-agent à l’autre depuis la feuille de lecture ou le Sélecteur rapide, et revenez en arrière via la pastille de retour unifiée dans la barre de titre du fil.
- **Fenêtre Nouveautés :** consultez hors ligne les notes de version de la version en cours depuis Réglages › À propos ou l’avis de mise à jour de la Barre latérale gauche.
- **Arborescence Git et ordre intelligent des diffs :** parcourez Modifications en arborescence compacte ou en liste simple depuis le menu unifié Affichage, triez les diffs dans un ordre intelligent via le sélecteur de tri et parcourez les diffs sur mobile grâce au curseur Git balayable.
- **Raccourci pour archiver un fil :** archivez le fil actif au clavier, avec gestion des panneaux superposés et continuité du focus.
- **Mise à jour automatique du checkout principal inactif :** met automatiquement à jour le checkout principal d’un projet lorsque son dernier fil actif devient inactif.
- **Transfert CLI :** exécutez directement les sous-commandes `ren-daemon` via `ren`.
- **Diagnostics des problèmes de harness non résolus :** affiche les problèmes de harness non résolus directement dans le panneau Utilisation.
- **Glisser les fils en cours de démarrage :** glissez et organisez des fils dans la Barre latérale gauche pendant qu’ils démarrent encore.

### Modifications

- **Expérience Nouveau fil :** utilise le canevas centré Nouveau fil comme vue vide par défaut avec un bandeau d’emplacement sans bordure, en supprimant la ligne de brouillon temporaire de la barre latérale et les sections passives de la barre latérale droite.
- **Tuiles multimédias et visionneuse unifiée :** uniformise les tuiles d’images et de vidéos jointes aux limites de la scène, avec une visionneuse multimédia zoomable unifiée (y compris le zoom au trackpad sur iOS) et un piégeage du focus clavier.
- **Système d’anneaux de focus à trois niveaux et ergonomie clavier :** introduit un système de focus à trois niveaux (contrôles en ligne, volets défilants encadrés et zones défilantes bornées), un tabindex itinérant dans les listes et menus, une protection contre Entrée maintenue, des annonces en direct pour la copie et les confirmations, ainsi que des infobulles transparentes aux clics.
- **Rail de copie permanent discret et interface affinée :** remplace les boutons de copie au survol par un rail permanent discret, peaufine l’élévation en verre flottant Slate et le contraste AA, unifie les badges d’angle, affiche des cartes d’erreur éditoriales dans la chronologie et remplace le mot-symbole de démarrage par une tuile d’app usinée.
- **Performances d’animation et de rendu :** ouvre instantanément les panneaux déclenchés au clavier tout en resserrant les ressorts du pointeur, réduit les recalculs de mise en page dans la chronologie, les barres latérales, le champ de saisie et les panneaux, et isole le suivi réactif pour éliminer les propagations O(N).
- **Renforcement du serveur, des hôtes et de la couche native :** applique des politiques de sécurité typées pour les routes edge et les tables de commandes natives, enregistre `lastUsage` sur les fils stockés, unifie la propriété des configurations par hôte et renforce les vérifications Rust/Clippy avec des verrous protégés et des tests de synchronisation ACL.

### Corrections

- **Reprise après déconnexion en cours d’envoi :** récupère les messages en transit lors d’une déconnexion à l’aide d’accusés de réception, de marqueurs de file d’attente et d’indicateurs de rejet réseau afin qu’un envoi échoué ne soit jamais confirmé à tort ni ne bloque les nouvelles tentatives.
- **Continuité des sous-agents et de la chronologie :** conserve visibles et navigables les sous-agents de harness en échec sous des sous-agents archivés, supprime le verrouillage de molette pour enchaîner le défilement dans les détails d’outils, préserve le suivi de quota entre séparateurs et corrige le scintillement de hauteur ainsi que les bandes latérales des aperçus vidéo.
- **Fiabilité de la barre latérale et de la configuration d’hôte :** préserve l’emplacement et les épinglages des fils lors de la suppression d’un dossier, relance la lecture des configurations d’hôtes distants à la reconnexion et corrige le nettoyage des dossiers de brouillon entre onglets.
- **Finitions clavier, IME et tactile :** préserve la continuité du focus lors des transitions asynchrones, des dialogues et des confirmations armées (toutes annulées d’une seule touche Échap), protège la composition IME et les appuis répétés sur Entrée, et garantit sur mobile des zones tactiles distinctes pleine hauteur pour les pastilles scindées.
- **Visuels, terminaux et médias locaux :** resynchronise les palettes de terminaux à la reconnexion, isole les URL d’images locales de la visionneuse vis-à-vis du cache de vignettes WebKit, supprime les attributs data Markdown non fiables et synchronise les fondus de défilement des zones de texte pendant la saisie.

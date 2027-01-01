---
version: 0.7.0
locale: fr
sourceDigest: 041dd45b7ab214fd15f474033e3a91bccc56950df68a3fd18017430ec8e48ae5
---

### Ajouts

- **Flux de travail natifs :** exécutez des flux de travail JavaScript réutilisables dans QuickJS avec relecture SQLite durable, réutilisation des workers entre emplacements, historique et reprise persistants, verdicts et résultats bruts, progression en direct dans la Barre latérale droite et la chronologie, ainsi que la compétence intégrée `ren-workflow`.
- **Essaims natifs :** coordonnez des fils pairs dans un même worktree sur un tableau SQLite par hôte avec commits Git sérialisés, boîte de dialogue du tableau adaptative, inspection des pairs en arrière-plan et remontée des blocages du coordinateur dans les barres latérales gauche et droite.
- **Hôtes gérés et mises à jour de flotte :** distribuez des environnements d’exécution hôtes signés et notarisés pour Apple silicon et Linux avec retour arrière automatique, configuration Mac intégrée (Utiliser ce Mac) et migration npm dans `ren.app`, mises à jour déclenchées par l’utilisateur à l’inactivité et gestion des mises à jour multi-hôtes dans Réglages › Hôtes.
- **Listes de contrôle en direct et saut vers la réponse :** consultez la liste de contrôle en direct d’un tour actif depuis un panneau repliable sur la ligne d’état et sautez directement au début de la dernière réponse dans les longs fils.
- **Changement d’hôte principal sur Mac et Barre latérale droite séparée :** choisissez et mémorisez un hôte principal distant dans Réglages › Hôtes de `ren.app`, et consultez Lancé par séparément de Sous-agents dans la Barre latérale droite.
- **Fils singleton et réutilisation d’espaces locaux :** évitez les créations concurrentes en double avec `singletonKey` sur `create_agent` et réutilisez les répertoires locaux existants via `reuseExisting` sur `create_workspace`.

### Modifications

- **Migration vers Solid 2 et réactivité renforcée :** migration du frontend vers Solid 2.0.6 avec dérivation d’état dès le premier rendu, réconciliation stable des listes, mesures du texte et des onglets avant le premier affichage et réduction du trafic réactif dans la chronologie, le composeur et les lignes d’activité.
- **Daemon synchronisé sur Paseo `v0.23.3` :** pagination de la découverte et de l’historique des fils via des requêtes SQLite indexées, réduction de l’amplification d’écriture SQLite lors des mises à jour de fils, ouverture paresseuse des connexions d’appel de plugins, partage de liens d’invitation directs même lorsqu’un écouteur loopback arrive en premier et création d’espaces sans projet par les plugins.
- **En-tête dépoli de la scène et cartes de lecture unifiées :** refonte de l’en-tête en verre dépoli de la scène avec flou de bord affiné et indicateur de contexte en anneau uniquement, harmonisation des espacements et des boutons de copie sur les cartes de flux, de messages et de barre latérale, repli par défaut des cartes de flux dans la barre latérale et mode statique par défaut pour `render_visual`.
- **Vol du clavier iOS et acheminement des réveils de service :** amélioration du vol natif du clavier iOS avec fermeture interactive au défilement et reprise asynchrone du focus du composeur, orientation des réveils de flux et de services dans les tours actifs sans balayer les messages humains en file d’attente, et gestion persistante de `Enter` dans le composeur.

### Corrections

- **Défilement de la chronologie, streaming et stabilité du focus :** le suivi automatique et le défilement fluide cèdent immédiatement aux gestes tactiles et à la molette natifs, les glissements interrompus et réductions de taille se stabilisent sans sauts, les lignes d’outils en direct, listes de contrôle et focus survivent aux mises à jour et changements de fil, et les champs composites sont protégés contre les doubles anneaux de focus.
- **Retours hors ligne des hôtes, aperçus et fiabilité du composeur :** unification des avis de déconnexion d’hôte avec conservation de l’activité et des chronologies en cache à la reconnexion, rétablissement du bouton Envoyer et du sélecteur d’emplacement lors d’un nouveau fil sur iOS, maintien de la stabilité du composeur à l’arrêt de la dictée et ouverture fiable des liens symboliques inter-répertoires, vidéos distantes et liens relatifs de la chronologie.
- **Harnesses, remise des messages et robustesse du daemon :** enregistrement des envois directs avant le chargement de l’historique tout en préservant les reçus réessayables et l’ordre des changements de harness retenus par Arrêter, maintien du débit des messages en file sur les harnesses sans modes, rembobinage des fils après collecte d’exécution inactive, rafraîchissement automatique de l’authentification d’utilisation Codex sur HTTP 401 avec séparation des postes Codex Business, et correction du rechargement/désarchivage/reprise de fournisseur personnalisé Codex, des échecs de préparation Claude, du pilotage des tours autonomes OMP, des niveaux d’effort CodeBuddy ACP et des arguments surchargés ACP.
- **Flux de travail, essaims et empaquetage :** réinitialisation propre des phases en boucle avec titres de workers synchronisés et lectures inter-fils, ancrage des commits d’essaims sur la branche Git active, suppression des métadonnées AppleDouble des archives hôtes macOS et prise en charge de `pnpm run deploy` depuis les worktrees liés du checkout propriétaire.

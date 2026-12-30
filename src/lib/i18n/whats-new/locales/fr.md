---
version: 0.6.0
locale: fr
sourceDigest: 6aff3428dcd534c5c7cf2ab3e7c66a14c3fb5658d6cf15bfdb0df63f13020118
---

### Ajouts

- **Comptes de harness alternatifs :** ajoutez, configurez et connectez des comptes de harness alternatifs avec répertoires gérés, environnements personnalisés, formulaires à enregistrement explicite et suivi d’utilisation par compte dans Réglages.
- **Onglets de terminal instantanés :** ouvrez immédiatement de nouveaux onglets de terminal et mettez votre saisie en file d’attente pendant l’attachement, avec Réessayer intégré en cas d’échec.
- **Fils archivés et worktrees multi-hôtes dans le Sélecteur rapide :** parcourez et recherchez les fils archivés et worktrees fusionnés sur l’ensemble des hôtes connectés.
- **Renommage de l’hôte principal :** renommez l’hôte principal depuis Réglages et synchronisez son nom d’affichage sur tous les clients.
- **Routage bidirectionnel des outils d’hôte :** routez les outils d’agent en retour sur les liaisons d’hôte authentifiées avec un contexte d’hôte bidirectionnel entre machines connectées.
- **Restauration des fils en veille et modèles cibles :** restaurez les réglages enregistrés de l’éditeur sur les fils en veille avec préchargement des compétences et affichez les modèles cibles sur les étapes `create_agent`.
- **Découverte dynamique des harnesses et suivi des quotas :** détectez les modèles et options de raisonnement Claude Code directement depuis la CLI active, vérifiez et mettez à jour la CLI Antigravity, lisez le quota Antigravity via `agy usage` et signalez l’épuisement du quota premium GitHub Copilot.

### Modifications

- **Daemon synchronisé sur Paseo `v0.23.0` :** passez l’émulation de terminal sur Ghostty VT, déplacez espaces de travail, fils, accusés de réception et secrets de comptes gérés vers SQLite, paginez les chronologies par ancres de lignes bornées au lieu de relire tout l’historique, diffusez les collections de battements en direct et appliquez l’enrôlement, l’expiration et la révocation des appareils en accès direct.
- **Mises à jour d’hôte et compatibilité iOS séparées :** dissociez les avis de version d’hôte des vérifications natives de compatibilité iOS (`minNativeApi`) et retirez les builds TestFlight des publications déclenchées par tag.
- **Audit complet des textes et de la configuration :** harmonisez la terminologie et la formulation dans les neuf langues, regroupez les actions de récupération lors de la configuration et affinez l’accueil, les fils d’Ariane des dialogues, les formulaires de Réglages et les diagnostics en volets étroits.
- **Streaming, clavier iOS et fluidité des animations :** regroupez les fondus de mots pendant le streaming, libérez les animations interrompues ou hors écran, mettez en cache la géométrie de la visionneuse et des tiroirs, regroupez les transitions du clavier iOS depuis sa position au repos et allégez le fil principal sur les longues sessions.

### Corrections

- **Vues d’image Codex et médias locaux :** repliez les éléments `imageView` de Codex dans des étapes de lecture avec instantanés en direct hachés par contenu, respectez les chemins `worktrees.root` personnalisés, servez `paseo-attachments` via les médias locaux et récupérez les réponses finales manquantes de Codex au rechargement.
- **Stabilité du clavier iOS et de l’éditeur :** gardez l’éditeur stable lorsque les suggestions de collage récent apparaissent ou disparaissent, publiez l’état du clavier avant le redimensionnement et gardez les barres extensibles alignées.
- **Résilience multi-hôte et coupures de pairs :** maintenez proprement les sous-agents en attente lors des coupures d’hôtes distants, préservez les indicateurs d’attention imbriqués, isolez les clients routés et téléversements et garantissez la provenance d’hôte et la durée de vie des routes après reconnexion.
- **Fiabilité des harnesses, de la dictée et de l’interface :** préservez les répertoires de compte lors du repli de connexion, rétablissez les téléchargements locaux Parakeet v3 avec chiens de garde sérialisés, gardez le dernier message fixe lors d’avis en haut d’écran ou de redimensionnements de superposition, calez net les lignes sélectionnées et sécurisez les mesures de défilement et de feuilles par fuzzing.

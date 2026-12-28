---
version: 0.5.0
locale: fr
sourceDigest: 7eb7a470a684ef447a82b9968e84c3afad79c102aa39cf97055f5e3aa1b8e8df
---

### Ajouts

- **Contexte multi-hôte et exploration des emplacements inter-hôtes :** affichez le contexte de l’hôte dans les fils, Réglages, Git, terminaux et aperçus de fichiers, distinguez les hôtes des comptes dans un éditeur simplifié et parcourez et recherchez des emplacements sur les hôtes connectés avant de choisir.
- **Valeurs par défaut des projets et checkouts :** définissez par hôte des réglages par défaut pour les nouveaux fils sur les projets et checkouts (limités aux profils enregistrés) et résolvez un seul projet favori global par brouillon.
- **État de liaison et gestion de la délégation de la barre latérale :** consultez l’état de liaison des hôtes distants avec des diagnostics assainis, gérez la délégation de la barre latérale indépendamment du routage d’hôte et rejouez les modifications de dossiers hors ligne avec alias séquencés et frontières de lot.
- **Surlignage des jetons modifiés et filtre d’espaces Git :** mettez en évidence les jetons modifiés dans les lignes de diff Édition et Git, et affichez les changements d’espaces par défaut avec un filtre persistant.
- **Contrôles des battements dans la Barre latérale droite :** inspectez et lancez les battements d’un fil directement depuis Arrière-plan dans la Barre latérale droite.
- **Rappel des saisies précédentes et mise en avant des messages entrants :** rappelez d’anciennes saisies dans l’éditeur sans paginer la chronologie et mettez en avant les messages entrants d’un fil dès leur arrivée.
- **Pièces jointes MCP distantes et routage d’outils par hôte :** joignez les fichiers de l’appelant aux requêtes MCP locales et distantes et routez les outils `archive` et `cancel` vers les hôtes distants connectés.

### Modifications

- **Démarrage plus rapide, chronologie virtualisée et paquets allégés :** différez les panneaux secondaires, résultats du sélecteur et visuels, découpez la Barre latérale droite, bornez les caches de session, gardez les lignes virtuelles de chronologie stables lors des mises à jour, mettez en veille les tiroirs mobiles fermés sur iOS, diffusez les rapports d’utilisation distants en flux et allégez la préparation du paquet daemon (en excluant la galerie de design en production).
- **Frontières de plantage renforcées et autorisation native des commandes :** durcissez les frontières d’erreur des analyseurs, visuels, serveur et shell grâce au fuzzing, vérifiez l’autorisation native des commandes avec un visiteur AST `syn` et proposez des diagnostics copiables à côté de Recharger en cas d’échec au démarrage.
- **Finitions du glisser-déposer et arbres de sous-agents épurés :** alignez les fils déposés sur le retrait de ligne avec surlignage du groupe source et badges d’état visibles, retirez les fils archivés de l’arbre des sous-agents et harmonisez hauteurs d’en-tête de dialogue, marges d’angle, alignement des indicateurs et espacements mobiles des étapes.

### Corrections

- **Reprise multi-hôte, routage et relecture hors ligne :** maintenez stables les fils distants, avis, contrôles de l’éditeur, destinations, terminaux et catalogues de brouillons lors des reconnexions après veille, reprises de route et redémarrages d’hôte ; traduisez mentions distantes, historique de saisie et liens de message dans le référentiel de l’hôte principal ; et préservez l’identité des dossiers et les modifications hors ligne en cas de relecture interrompue.
- **Focus clavier et accessibilité :** préservez le focus lors des changements de fil, suppressions de lignes, superpositions empilées, menus et fermetures tactiles, respectez la perte volontaire de focus quand les éléments navigables changent, reliez les contrôles à leurs panneaux et gardez les actions et états traduits lisibles sur écrans étroits.
- **Fiabilité de l’éditeur, Git, chronologie, voix et Réglages :** isolez brouillons, rappels de saisie, actions de file d’attente et chargements de checkout Git entre les changements ; gardez les messages rembobinés hors de l’historique en direct et paginé ; libérez la dictée interrompue et renforcez la récupération de la Visionneuse multimédia ; désarmez les confirmations de compétences masquées et préservez les horaires de planifications et brouillons de comptes.
- **Résilience du daemon, du serveur et de la couche native :** préservez les ancrages serveur valides et les médias enregistrés lors d’échecs natifs, fermez les tunnels bloqués et nettoyez les commandes serveur expirées, annulez les surveillances et travaux de fil retirés, vérifiez les envois de fichiers MCP avec détection MIME raster et isolez les résultats de nettoyage local ainsi que les recherches de parent lors du détachement.

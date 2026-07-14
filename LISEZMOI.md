# EDGE v1.1 — Mise en route pas à pas (15 minutes, zéro code)

Tu as déjà fait ce processus : c'est **exactement** comme la mise en ligne de ton app des tournées Denner. Mêmes clics, nouveau dossier.

Important : **pour tester, tu n'as PAS besoin d'APK.** L'installation depuis Chrome (étape C) te donne une vraie app plein écran avec icône sur ton téléphone. L'APK ne servira que le jour où on soumet au Play Store.

---

## A — La clé API (3 min, gratuit, à faire une seule fois)

1. Sur ton PC ou ton téléphone, va sur **the-odds-api.com**
2. Clique le bouton **« Get API Key »**
3. Choisis le plan **Free** (500 crédits/mois), entre ton email
4. Ouvre l'email reçu → copie la clé (une longue suite de lettres et chiffres)
5. Garde-la sous la main pour l'étape C

## B — Mettre l'app en ligne (7 min)

1. Va sur **github.com** et connecte-toi (ton compte existant, celui des tournées Denner)
2. En haut à droite, clique le **+** → **« New repository »**
3. Repository name : tape `edge` — coche **Public** — clique le bouton vert **« Create repository »**
4. Sur la page qui s'ouvre, clique le lien bleu **« uploading an existing file »** (au milieu de la page)
5. Ouvre le zip EDGE-v1.zip sur ton PC (clic droit → Extraire tout)
6. **Glisse les 8 fichiers** du dossier extrait dans la zone GitHub (pas le dossier — les fichiers dedans)
7. Attends que les 8 lignes apparaissent, puis clique le bouton vert **« Commit changes »**
8. En haut, clique l'onglet **« Settings »** → dans le menu de gauche, clique **« Pages »**
9. Sous « Branch » : choisis **main**, laisse **/ (root)**, clique **« Save »**
10. Attends 2 minutes, recharge la page : un cadre affiche **« Your site is live at https://TONPSEUDO.github.io/edge/ »** — c'est l'adresse de ton app

## C — Installer sur ton téléphone (3 min)

1. Sur ton téléphone, ouvre **Chrome** et va sur l'adresse de l'étape B-10
2. L'écran d'accueil EDGE s'affiche : colle ta **clé API**, mets le nom et le capital de ta bankroll, appuie sur **« Ouvrir le terminal »**
3. Menu Chrome (les 3 points en haut à droite) → **« Ajouter à l'écran d'accueil »** → **« Installer »**
4. Ferme Chrome. L'icône EDGE (ticket doré) est sur ton écran d'accueil. Ouvre-la : app plein écran, comme n'importe quelle app du Play Store.

C'est tout. Tu peux parier.

---

## Comment utiliser EDGE

- **Chips du haut** : tes compétitions. Le bouton **« + Toutes les compétitions »** ouvre la liste complète mondiale (Super League suisse, Brésil, Japon… tout ce que l'API couvre) — active celles que tu veux suivre.
- **Tape une cote** → le ticket s'ouvre, avec la mise Kelly suggérée (tape dessus pour la pré-remplir).
- **Tape ailleurs sur un match** → comparatif 1X2 complet book par book, avec la ligne « Réf. marché (Pinnacle) » et ses probabilités.
- **« Charger tous les marchés »** dans un match ouvert → Plus/Moins par ligne de buts, double chance, BTTS, remboursé si nul, handicaps — avec la value dorée sur chaque sélection quand elle existe. Le coût en crédits est affiché sur le bouton.
- **Réglages → Mes bookmakers** : coche uniquement tes books réels. Bonus : à 9 books ou moins, le coût du chargement des marchés est divisé par deux.
- **⚡ sur un match** : la meilleure cote a bougé de plus de 8 % depuis ta plus ancienne actualisation des dernières 24 h.

## Budget crédits (plan gratuit : 500/mois)

- Actualiser une compétition (1X2) : **2 crédits**
- Charger tous les marchés d'un match : **12 crédits** (ou **6** si ≤ 9 books cochés)
- Le compteur de crédits restants s'affiche en haut à droite de l'app.

Assez pour un usage perso quotidien raisonnable. Si tu le vides, le plan à 20 $/mois donne 20 000 crédits.

## Mettre à jour l'app plus tard

Quand je te livre une nouvelle version : GitHub → ton dépôt `edge` → glisse les nouveaux fichiers → « Commit changes ». Ton téléphone se met à jour tout seul à la prochaine ouverture. Jamais besoin de réinstaller.

## Limites assumées de cette version (pour la v2)

- Alertes ⚡ basées sur TES actualisations (surveillance continue 24h/24 = Cloudflare Worker en v2)
- Règlement des paris manuel (automatisation via API-Football en v2)
- Clé API sur ton appareil : parfait seul, à sécuriser derrière un Worker avant distribution publique
- Couverture des marchés secondaires variable selon les books — c'est l'API, pas un bug

## Tes données

Tout reste sur ton téléphone. Exporte régulièrement (Réglages → Exporter). Rien ne transite par un serveur tiers, hormis les appels de cotes vers The Odds API.

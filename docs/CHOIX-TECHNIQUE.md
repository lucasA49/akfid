# Choix technique : application web ou application mobile ?

> Décision du 18 décembre 2026. À relire si la question revient.

## La réponse courte

**Pour le moment : une application web installable (PWA) pour les commerçants, et les cartes Apple Wallet / Google Wallet pour les clients.**
**Pas d'application mobile** tant que les commerçants ne la réclament pas. Quand elle viendra, ce sera en **React Native avec Expo**, dans le même langage que le reste (TypeScript).

## Pourquoi pas d'application pour les clients ?

Personne ne télécharge une application pour sa boulangerie. Les cartes **Apple Wallet** et **Google Wallet** sont déjà dans tous les téléphones :
- le client n'installe rien : il scanne l'affiche et ajoute sa carte en 10 secondes ;
- la carte se met à jour toute seule et peut afficher une notification ;
- c'est ce que font les leaders du marché (Loopy Loyalty, Boomerangme…).

## Pourquoi une application web pour les commerçants ?

| Critère | Application web installable (choisie) | Application mobile (Expo) |
|---|---|---|
| Coût pour démarrer | **0 €** | 99 €/an (Apple) + 25 € une fois (Google) |
| Temps de développement | **1 seul code** pour iPhone, Android, ordinateur, tablette | 2ᵉ code à écrire et maintenir |
| Mises à jour | **immédiates**, pour tout le monde | validation Apple/Google à chaque version (1 à 3 jours) |
| Risque de refus Apple | aucun | réel : Apple refuse les apps qui ne font qu'afficher un site (règle 4.2) |
| Commission Apple/Google | aucune | 15 à 30 % si on vend l'abonnement dans l'app |
| Scanner le QR code | ✅ caméra du navigateur (en https) | ✅ un peu plus rapide |
| Icône sur l'écran d'accueil | ✅ « Ajouter à l'écran d'accueil » | ✅ |
| Fonctionner sans réseau | ❌ | ✅ |
| Notifications pour le commerçant | limitées sur iPhone | ✅ |

**Conclusion :** pour un fondateur seul, avec un budget serré et zéro client payant, l'application web gagne sur tout ce qui compte maintenant (coût, vitesse, risque). Les avantages de l'app mobile (hors-ligne, notifications, scan un peu plus rapide) ne deviennent importants qu'avec des commerçants qui l'utilisent tous les jours.

## Quand faire l'application mobile ?

Quand **plusieurs commerçants payants** la demandent, par exemple pour :
- scanner plus vite aux heures de pointe ;
- continuer à travailler quand le Wi-Fi du commerce coupe ;
- recevoir des alertes (récompense utilisée, client inactif…).

Elle sera faite en **React Native + Expo** et réutilisera le même serveur. L'abonnement restera vendu sur le site, jamais dans l'app : l'app servira seulement à se connecter (pas de commission Apple).

## Le langage : TypeScript partout

| Partie | Technologie |
|---|---|
| Serveur | **TypeScript** sur Node.js 22, Express |
| Pages du site | HTML généré par le serveur, CSS, un peu de JavaScript |
| Base de données | **PostgreSQL**, avec un verrou par commerce (Row-Level Security) |
| Développement sur l'ordinateur | PostgreSQL embarqué (PGlite) : **rien à installer** |
| Future app mobile | **TypeScript** avec React Native + Expo |

**Pourquoi TypeScript ?** C'est du JavaScript qui vérifie les erreurs avant même de lancer le programme. Un seul langage pour le serveur, le site et la future app : moins de choses à apprendre, et du code réutilisable. Les bibliothèques pour Apple Wallet existent dans ce langage.

**Pourquoi PostgreSQL ?** C'est la base de données gratuite la plus solide. Surtout, elle sait **enfermer chaque commerce dans ses données** : même si le code oubliait un filtre, la base refuserait de montrer les clients d'un autre commerce. C'est vérifié par des tests automatiques.

**Alternatives écartées :**
- *PHP / Laravel* ou *Python / Django* : bons outils, mais aucun code partagé avec une future app mobile.
- *Next.js* : plus lourd et plus complexe pour un fondateur seul ; inutile tant qu'il n'y a pas d'écrans très interactifs.
- *Flutter* (pour le mobile plus tard) : autre langage (Dart), aucun code partagé avec le serveur.

## Coûts de cette architecture

| Étape | Coût |
|---|---|
| Développement sur l'ordinateur | 0 € |
| Mise en ligne (hébergeur français + PostgreSQL + Cloudflare) | ~30–75 €/mois |
| Google Wallet | gratuit |
| Apple Wallet | 99 €/an, au premier commerçant payant |
| App mobile (plus tard) | 99 €/an (même compte Apple) + 25 € une fois (Google) |

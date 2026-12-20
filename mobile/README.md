# AKFID Caisse : l'application mobile des commerçants

Application iPhone et Android (React Native + Expo) pour les gérants et les vendeurs :

- **scan rapide** des cartes de fidélité avec la caméra ;
- **fonctionne sans réseau** : un ajout de points fait hors ligne est gardé sur le téléphone, puis envoyé
  dès que le réseau revient (chaque opération ne compte qu'une fois ; au-delà de 72 heures, elle est refusée) ;
- **notifications** pour le gérant (un vendeur a atteint son plafond de points du jour) ;
- **ticket de caisse** : si une caisse SumUp, Zettle ou Square est reliée, les points se calculent sur le montant payé.

L'abonnement ne se vend **jamais** dans l'application (Apple prendrait 15 à 30 %) : il se prend sur le site.

## Essayer sur votre téléphone (gratuit)

1. Installez **Expo Go** sur votre téléphone (App Store ou Google Play).
2. Dans ce dossier : `npm install`, puis `npx expo start`.
3. Scannez le QR code affiché avec l'appareil photo (iPhone) ou avec Expo Go (Android).

Par défaut, l'application parle au serveur de test (adresse dans `app.json`, `extra.serverUrl`).
Pour tester avec le site lancé sur votre ordinateur : écran de connexion → « Réglages avancés » →
adresse `http://<adresse IP de l'ordinateur>:3010` (téléphone et ordinateur sur le même Wi-Fi).

Les notifications ne marchent pas dans Expo Go : il faut une version installée (étape suivante).

## Publier sur l'App Store et Google Play

| Étape | Coût |
|---|---|
| Compte Expo (construction des applications dans le cloud) | gratuit (constructions limitées par mois) |
| Compte Apple Developer | 99 €/an (le même que pour Apple Wallet) |
| Compte Google Play Console | 25 $, une seule fois |

1. `npx eas-cli@latest login`, puis `npx eas-cli@latest init` (crée le projet sur expo.dev et ajoute son
   identifiant `extra.eas.projectId` dans `app.json` : indispensable pour les notifications).
2. Changez `extra.serverUrl` dans `app.json` pour l'adresse définitive du site.
3. `npx eas-cli@latest build --platform all`, puis `npx eas-cli@latest submit`.

## Vérifier le code

`npx tsc --noEmit` (types) et `npx expo-doctor` (configuration).

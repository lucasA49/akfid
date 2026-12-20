# AKFID — carte de fidélité Apple Wallet / Google Wallet

> 📘 Vision, décisions, prix, architecture et feuille de route : **[docs/SYNTHESE-PROJET.md](docs/SYNTHESE-PROJET.md)**.
> Pourquoi une application web et pas (encore) une application mobile : **[docs/CHOIX-TECHNIQUE.md](docs/CHOIX-TECHNIQUE.md)**.

- **Le client** scanne l'affiche en caisse, entre son prénom et son téléphone (ou e-mail), puis ajoute sa carte à Apple Wallet ou Google Wallet. Il n'installe aucune application.
- **Le commerçant** (ou son vendeur) retrouve le client (scan du QR, code à 6 caractères ou recherche) et **ajoute les points à la main**.
- **La carte du client se met à jour toute seule** : Apple Wallet (avec notification), Google Wallet et la page web de la carte.

```
Commerçant clique « +5 »
        │
        ▼
Serveur : points enregistrés + historique (dans le commerce du commerçant, verrou PostgreSQL)
        ├──► Apple : push APNs ─► l'iPhone télécharge la carte à jour ─► notification
        ├──► Google : API Wallet ─► la carte Android est modifiée
        └──► Page web de la carte : mise à jour en direct
```

## 1. Lancer sur l'ordinateur

Il faut **Node.js 22** ou plus récent. Rien d'autre : la base PostgreSQL est embarquée dans le projet.

```bash
npm install
```

```bash
npm run demo
```

Crée le commerce « Café Démo » (4 clients, un gérant, un vendeur) et **affiche les identifiants de connexion**. Les mots de passe sont tirés au hasard à chaque lancement : relancez la commande pour en obtenir de nouveaux.

```bash
npm run dev
```

Puis ouvrez http://localhost:3010. Le serveur redémarre tout seul quand vous modifiez le code.

Pour voir la mise à jour en direct : ouvrez la carte d'un client dans un onglet, et ajoutez-lui des points dans un autre.

### Autres commandes

| Commande | Rôle |
|---|---|
| `npm test` | lance les 114 tests automatiques (isolation entre commerces, parcours complet, Wallet, sécurité des comptes, super-admin, chiffrement, RGPD, offres, abonnements Stripe, application mobile, caisses) |
| `npm run admin -- vous@exemple.fr` | crée votre compte **super-admin** (ou le réinitialise) ; le mot de passe est tiré au hasard et affiché une seule fois. Arrêtez le site avant (base locale) |
| `npm run typecheck` | vérifie le code TypeScript sans le lancer |
| `npm run build` puis `npm start` | version de production (compilée dans `dist/`) |

Les données locales sont dans `data/pgdata`. Pour repartir de zéro, arrêtez le serveur et supprimez ce dossier.

## 2. Pages principales

| Adresse | Pour qui | Rôle |
|---|---|---|
| `/inscription`, `/connexion` | commerçant | créer son espace / se connecter |
| `/espace` | gérant, vendeur | liste des clients, recherche, statistiques |
| `/espace/client/:id` | gérant, vendeur | **ajouter des points**, utiliser la récompense, historique |
| `/espace/scanner` | gérant, vendeur | scanner la carte du client avec la caméra |
| `/espace/affiche` | gérant | affiche QR à imprimer pour la caisse |
| `/espace/equipe` | gérant | créer / désactiver les comptes vendeurs |
| `/espace/reglages` | gérant | nom, couleurs, logo, récompense, **plafond de points par vendeur et par jour** |
| `/espace/securite` | gérant, vendeur | mon compte : double vérification, confirmation de l'e-mail |
| `/espace/offres` | gérant | envoyer une offre aux clients qui l'acceptent (tous, ou ceux qui ne viennent plus) |
| `/espace/statistiques` | gérant | passages par jour, clients absents, équipe, meilleurs clients |
| `/espace/export/clients.csv` | gérant | export Excel de tous les clients |
| `/espace/abonnement` | gérant | essai gratuit, choix de la formule (Starter / Pro), espace de paiement Stripe |
| `/espace/caisse` | gérant | relier SumUp, Zettle ou Square, et choisir le calcul des points du ticket |
| `/api/v1/...` | application mobile | connexion par jeton, scan, points (y compris hors ligne), ticket de caisse, notifications |
| `/stripe/webhook`, `/caisse/webhook/...` | Stripe, Zettle, Square | messages signés (paiement de l'abonnement, paiement en caisse) |
| `/carte/:lien-secret/mes-donnees` | client | télécharger ses données ; la carte permet aussi de refuser les offres et de se supprimer |
| `/mot-de-passe-oublie` | commerçant | recevoir un lien pour changer son mot de passe |
| `/admin` | super-admin | commerces (activer, suspendre), chiffres, état des services, journal |
| `/sante` | surveillance | répond `{"ok":true}` si le site et la base fonctionnent |
| `/c/:commerce` | client | inscription (ouverte par l'affiche) |
| `/carte/:lien-secret` | client | sa carte + boutons Apple/Google Wallet |
| `/apple/v1/...` | iPhone | service de mise à jour Apple Wallet (automatique) |

## 3. Sécurité : chaque commerce est enfermé dans ses données

- Toutes les tables ont un **verrou PostgreSQL (Row-Level Security)**. Le code passe toujours par `withTenant(idDuCommerce, …)` : la base ne montre alors que les lignes de ce commerce, et refuse d'en créer pour un autre.
- L'application travaille avec un rôle limité, `akfid_app`, qui ne peut pas contourner le verrou, ni modifier l'historique des points ou le journal d'audit.
- Les rares recherches qui traversent les commerces (connexion, carte ouverte par son lien, iPhone qui demande ses mises à jour) passent par des fonctions dédiées, dans `db/migrations/001_init.sql`, qui ne renvoient que le strict nécessaire.
- Le test `test/isolation.test.ts` essaie de lire, modifier et créer des données chez un autre commerce : tout doit échouer. Il vérifie aussi que **toute nouvelle table** a le verrou.

## 4. Activer Apple Wallet

Coût : Apple Developer Program, 99 €/an.

1. Inscrivez-vous au [Apple Developer Program](https://developer.apple.com/programs/). Notez votre **Team ID** (dans « Membership details »).
2. Dans *Certificates, Identifiers & Profiles* → *Identifiers* → **+** → **Pass Type IDs**, créez un identifiant, par exemple `pass.fr.mondomaine.fidelite`.
3. Créez la clé privée et la demande de certificat :
   ```bash
   mkdir -p certs && openssl genrsa -out certs/pass.key 2048 && openssl req -new -key certs/pass.key -out certs/pass.csr -subj "/CN=AKFID/C=FR"
   ```
4. Dans votre Pass Type ID → **Create Certificate**, envoyez `certs/pass.csr`, téléchargez `pass.cer`, puis :
   ```bash
   openssl x509 -inform DER -in ~/Downloads/pass.cer -out certs/pass.pem
   ```
5. Téléchargez le certificat intermédiaire **Worldwide Developer Relations - G4** sur [apple.com/certificateauthority](https://www.apple.com/certificateauthority/), puis :
   ```bash
   openssl x509 -inform DER -in ~/Downloads/AppleWWDRCAG4.cer -out certs/wwdr.pem
   ```
6. Copiez `.env.example` en `.env` et remplissez `APPLE_PASS_TYPE_ID`, `APPLE_TEAM_ID` et les chemins des certificats.

⚠️ Les mises à jour automatiques ne marchent qu'avec une adresse **https** (`BASE_URL`). Le certificat expire (date visible sur le portail Apple) : renouvelez-le avant, sinon les cartes ne se mettent plus à jour. Le dossier `certs/` n'est jamais enregistré dans git.

## 5. Activer Google Wallet

Coût : gratuit.

1. Dans la [Google Pay & Wallet Console](https://pay.google.com/business/console), ouvrez **Google Wallet API** et notez votre **Issuer ID**.
2. Dans la [Google Cloud Console](https://console.cloud.google.com/), créez un projet et activez **Google Wallet API**.
3. *IAM* → *Comptes de service* → créez-en un → *Clés* → **Ajouter une clé JSON**. Enregistrez le fichier sous `certs/google-service-account.json`.
4. Dans la Wallet Console → *Utilisateurs*, invitez l'e-mail du compte de service (rôle Développeur).
5. Remplissez `GOOGLE_ISSUER_ID` et `GOOGLE_SERVICE_ACCOUNT_FILE` dans `.env`. Chez un hébergeur où l'on ne dépose pas de fichier (Hostinger), mettez plutôt le fichier encodé en base64 dans `GOOGLE_SERVICE_ACCOUNT_JSON` (sur Mac : `base64 -i certs/google-service-account.json | pbcopy`).
6. Vérifiez : `npm run google` dit si Google accepte la clé, l'Issuer ID et l'invitation du compte de service.
7. Au début, seuls les comptes de test peuvent ajouter la carte. Demandez l'**accès production** dans la Wallet Console dès que possible : la validation prend du temps.

Limite Google : 3 notifications maximum par carte et par 24 h. Les mises à jour de points, elles, ne sont pas limitées.

## 6. Mettre en ligne

Il faut un hébergeur avec Node.js 22+, une base **PostgreSQL** gérée et une adresse **https**. Recommandé : un hébergeur en France (Clever Cloud, Scaleway ou OVH) derrière Cloudflare, ~30–75 €/mois au total (détail dans la synthèse, partie 6).

Côté base, deux comptes séparés (mots de passe forts, gardés dans le coffre à secrets de l'hébergeur, jamais dans le code) :

1. un **compte propriétaire**, qui crée les tables : son adresse va dans `MIGRATION_DATABASE_URL` ;
2. un **compte pour l'application**, qui ne possède rien : son adresse va dans `DATABASE_URL`.

Au premier démarrage, les migrations créent le rôle limité `akfid_app`. Il faut ensuite, une fois, l'attribuer au compte de l'application avec le compte propriétaire : `grant akfid_app to <compte_application>;`. Vérifiez auprès de l'hébergeur que le compte propriétaire a le droit de créer des rôles.

⚠️ Le fonctionnement avec un vrai serveur PostgreSQL hébergé n'a pas encore été testé (seulement avec la base embarquée) : à vérifier lors de la mise en ligne.

### Services à brancher à la mise en ligne (variables dans `.env`, voir `.env.example`)

| Service | Pour quoi | Coût | Variables |
|---|---|---|---|
| **Clé de chiffrement** | chiffrer le téléphone et l'e-mail des clients (une clé par commerce en est dérivée) | 0 € | `DATA_KEY` (voir `.env.example` pour la créer) |
| **Brevo** | e-mails (mot de passe oublié, confirmation d'adresse) | gratuit jusqu'à 300 e-mails/jour | `BREVO_API_KEY`, `MAIL_FROM`, `MAIL_FROM_NAME` |
| **Cloudflare Turnstile** | bloquer les robots sur l'inscription, la connexion et l'inscription des clients | gratuit | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` |
| **Cloudflare Access** | protéger `/admin` : il faut prouver son identité avant même de voir la page | gratuit jusqu'à 50 personnes | se règle dans Cloudflare (règle sur le chemin `/admin*`), rien dans le code |
| **Stripe** | abonnements payés par carte ou prélèvement SEPA, factures, relances | pas d'abonnement ; une commission par paiement (tarifs sur stripe.com/fr/pricing) | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_PRO`, `TRIAL_DAYS` |
| **SumUp / Zettle / Square** | points calculés sur le montant payé en caisse | comptes développeur gratuits | voir `.env.example` |
| Notifications de l'application | alertes du gérant (service Expo) | gratuit | `EXPO_ACCESS_TOKEN` (facultatif) |
| Surveillance (ex. UptimeRobot) | être prévenu si le site tombe : surveiller `/sante` | gratuit | — |

Sans Brevo, les e-mails ne partent pas : en local, le lien s'affiche dans le terminal. La double vérification devient obligatoire pour les gérants dès que l'adresse est en https (`GERANT_2FA=facultatif` pour la désactiver, déconseillé).

Tant que Stripe n'est pas configuré, rien ne change : pas d'essai limité, le super-admin active les commerces à la main (facture et virement). Les cartes des clients continuent toujours de fonctionner, même quand l'abonnement d'un commerce est arrêté.

Pour tester sur un vrai téléphone sans hébergeur, `cloudflared tunnel --url http://localhost:3010` donne une adresse https temporaire à mettre dans `BASE_URL`. Les cartes installées avec une adresse temporaire ne se mettront plus à jour quand elle change.

## 7. Structure du code

```
db/migrations/001_init.sql   tables, verrous par commerce (RLS), droits, fonctions de recherche
db/migrations/002…004        phase 1 (comptes, admin), phase 2 (chiffrement, offres), phase 3 (abonnements, appli, caisses)
src/
  server.ts                  démarrage
  app.ts                     assemblage du site
  config.ts                  configuration (.env)
  db/index.ts                connexion à la base, withTenant / withoutTenant
  db/migrate.ts              applique les migrations
  repo/                      lecture / écriture en base (commerces, clients, équipe, sessions, audit)
  services/points.ts         ajout de points + propagation vers Apple, Google et la carte web
  services/cards.ts          retrouver une carte par son lien secret
  services/billing.ts        abonnements Stripe (paiement, messages signés, essai, formule Pro)
  services/pos.ts            caisses SumUp, Zettle, Square (connexion, paiements, association au client)
  web/routes/api.ts          API de l'application mobile (jeton, hors ligne)
  web/routes/webhooks.ts     messages signés de Stripe et des caisses
  wallet/apple.ts            carte Apple, service web Apple, push APNs
  wallet/google.ts           carte Google, mise à jour via l'API
  web/                       pages, formulaires, connexion, en-têtes de sécurité
  lib/                       icône PNG, mise à jour en direct, limites anti-robots
public/                      style et petits scripts du navigateur
scripts/seed.ts              données de démonstration
test/                        tests automatiques
mobile/                      application mobile des commerçants (Expo) : voir mobile/README.md
```

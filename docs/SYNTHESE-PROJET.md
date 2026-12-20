# Synthèse du projet — AKFID, carte de fidélité Wallet (SaaS)

> Document de référence du projet. À mettre à jour à chaque décision importante.
> Dernière mise à jour : 18 décembre 2026 (phase 3 : abonnements Stripe, application mobile Expo, connexion aux caisses SumUp, Zettle et Square).

---

## 1. Le projet en bref

**Le produit :** une carte de fidélité dématérialisée pour les commerces de proximité (cafés, boulangeries, coiffeurs, restaurants…), vendue sous forme d'**abonnement mensuel (SaaS)**.

**Comment ça marche :**
1. Le client scanne une affiche QR en caisse, entre son prénom et son téléphone (ou e-mail).
2. Il ajoute sa carte à **Apple Wallet** (iPhone) ou **Google Wallet** (Android). Il n'a **aucune application à télécharger**.
3. À chaque passage, **le commerçant ajoute les points à la main** depuis son téléphone (scan du QR de la carte ou recherche du client).
4. **La carte se met à jour toute seule** dans le téléphone du client, avec une notification.
5. Quand il atteint le seuil, le client obtient sa récompense (par exemple, un café offert).

**Qui paie :** uniquement **les commerçants** (l'abonnement). Le client final ne paie jamais.

**Arguments de vente :**
- « Vos clients n'installent rien. »
- « Fini les cartes papier perdues. »
- « Une offre sur l'écran verrouillé de vos clients en un clic. »
- « Données hébergées en France et isolées par commerce. »

---

## 2. Décisions prises

| Date | Décision | Pourquoi |
|---|---|---|
| 18/12/2026 | Cartes **Apple Wallet + Google Wallet**, pas d'application pour les clients | c'est le moins cher et le plus simple pour le client ; c'est le modèle des leaders du marché |
| 18/12/2026 | **Le commerçant ajoute les points à la main**, la carte se met à jour automatiquement | demande du fondateur, simple pour les commerçants |
| 18/12/2026 | **Pas de Stripe pour l'instant** : facture + virement, comptes activés à la main | pas encore de commerçants payants ; on automatisera plus tard |
| 18/12/2026 | **Pas de compte Apple (99 €/an) pour l'instant** | on commence avec Google Wallet (gratuit) + la carte web sur l'écran d'accueil de l'iPhone ; on prend le compte Apple dès le premier commerçant payant |
| 18/12/2026 | **Application web installable (PWA) pour les commerçants, pas d'application mobile pour le moment** | 0 €, un seul code pour tous les appareils, mises à jour immédiates, aucun risque de refus Apple ; l'app viendra en phase 3, en **React Native avec Expo**. Détail : [CHOIX-TECHNIQUE.md](CHOIX-TECHNIQUE.md) |
| 18/12/2026 | **TypeScript partout** (serveur Node.js 22 + future app Expo) | un seul langage, erreurs détectées avant le lancement, code partagé avec la future app |
| 18/12/2026 | **PostgreSQL avec verrou par commerce (RLS)** ; en local, PostgreSQL embarqué (PGlite) | la base elle-même refuse les données d'un autre commerce ; rien à installer pour développer |
| 18/12/2026 | Projet rangé dans le dossier **`akfid`** de l'ordinateur ; « AKFID » est le nom de travail | nom de marque définitif encore à choisir |
| 18/12/2026 | **Rôles gérant / vendeur** : le vendeur ajoute des points et valide les récompenses ; seul le gérant corrige un solde, change les réglages et gère l'équipe | savoir qui a donné chaque point, limiter la fraude interne |
| 18/12/2026 | Site local sur le **port 3010** | le port 3000 est déjà utilisé par un autre projet sur l'ordinateur |
| 18/12/2026 | **Sécurité prioritaire** : chaque commerçant isolé dans ses données, super-admin séparé | données personnelles (RGPD), et les points ont une valeur |
| 18/12/2026 | Hébergement **en France** (Clever Cloud, Scaleway ou OVH) | argument de vente + conformité RGPD |
| 18/12/2026 | **Nouvelle interface pensée pour le téléphone** : barre d'onglets en bas, bouton Scanner central, carte à tampons, icônes dessinées (plus d'emojis), mode sombre automatique, police du téléphone (aucune police Google) | usage au comptoir d'une main ; 0 €, rien de chargé chez un tiers (RGPD) |
| 18/12/2026 | **Plafond de points réglé par chaque gérant** (par vendeur et par jour ; vide = pas de limite, valeur par défaut) ; le gérant n'est jamais limité ; alerte sur l'écran Clients du gérant quand un vendeur bute sur le plafond | chaque commerce a son propre rythme : un café et un coiffeur ne donnent pas autant de points |
| 18/12/2026 | **Double vérification par code à 6 chiffres** (application d'authentification gratuite), au lieu des passkeys prévues | marche sur tous les téléphones, rien à payer, code simple ; les passkeys pourront s'ajouter plus tard |
| 18/12/2026 | Double vérification **obligatoire pour les gérants en ligne** (https), facultative en local ; **toujours obligatoire pour le super-admin** ; facultative pour les vendeurs | protéger les données des clients sans gêner le développement |
| 18/12/2026 | Comptes super-admin créés **uniquement en ligne de commande** (`npm run admin`) ; le super-admin peut réinitialiser la double vérification d'un gérant qui a perdu son téléphone | aucun formulaire web ne permet de devenir admin |
| 18/12/2026 | E-mails par **Brevo** (gratuit jusqu'à 300 e-mails/jour) ; **résumé quotidien au gérant reporté** | l'alerte à l'écran suffit pour commencer |
| 18/12/2026 | **Téléphone et e-mail des clients chiffrés**, une clé par commerce dérivée d'une clé maître (`DATA_KEY`) gardée hors de la base ; le prénom reste en clair | une copie volée de la base ne montre aucune coordonnée ; le prénom sert à chercher et à afficher. Contrepartie : on ne cherche plus un téléphone ou un e-mail que **complet** |
| 18/12/2026 | **Offres envoyées seulement aux clients qui l'ont accepté** (case à l'inscription), **une par 24 h au plus**, notification Wallet + e-mail (250 e-mails max par offre) | consentement obligatoire (RGPD) ; ne pas lasser les clients ; rester dans le gratuit de Brevo (300/jour) |
| 18/12/2026 | **Conservation : carte supprimée après 3 ans sans passage**, durée fixée dans la base | recommandation de la CNIL pour les données clients |
| 18/12/2026 | Le client exporte ses données, refuse les offres ou **supprime sa carte lui-même** depuis sa carte ; le gérant peut aussi supprimer un client et exporter la liste (Excel) | droits d'accès, d'opposition et d'effacement sans intervention du fondateur |
| 18/12/2026 | Onglet **Affiche remplacé par Offres** dans la barre du bas (l'affiche reste dans Réglages et sur l'accueil) | l'affiche ne s'imprime qu'une fois, les offres servent souvent |
| 18/12/2026 | **Abonnements payés par Stripe** (carte ou prélèvement SEPA, factures, relances et espace client gérés par Stripe) ; **inactif tant que les clés Stripe ne sont pas ajoutées** : en attendant, facture + virement et activation à la main comme avant | remplace « pas de Stripe pour l'instant » : le code est prêt, on l'allume au bon moment ; rien à coder pour les factures et les relances |
| 18/12/2026 | **Revolut Business : pas à la place de Stripe ni comme caisse pour l'instant** ; il peut servir de compte bancaire pour recevoir les virements de Stripe | son API demande de coder soi-même prélèvements, relances et espace client ; pas de moyen trouvé d'être prévenu des paiements faits sur le terminal Revolut |
| 18/12/2026 | **Essai gratuit de 30 jours** (réglable : `TRIAL_DAYS`), puis le gérant choisit sa formule ; un commerce activé à la main par l'admin n'est jamais bloqué | essai sans carte bancaire, plus facile à proposer |
| 18/12/2026 | **Deux formules en ligne : Starter 29 €/mois et Pro 49 €/mois** (offres, statistiques, caisse) ; Multi-sites (89 €) attend d'exister vraiment | ne pas vendre une fonction qui n'existe pas encore |
| 18/12/2026 | **Abonnement arrêté ou essai terminé : l'espace du commerce est bloqué (sauf la page Abonnement), mais les cartes des clients continuent de fonctionner** | ne jamais pénaliser le client final ; les données restent conservées |
| 18/12/2026 | **Application mobile des commerçants « AKFID Caisse » en React Native + Expo** : scan, **ajout de points hors ligne** (envoyé au retour du réseau, compté une seule fois, refusé après 72 h), notifications au gérant (plafond atteint) | usage au comptoir même quand le réseau coupe ; l'application web reste disponible |
| 18/12/2026 | **Caisses SumUp, Zettle et Square** : le vendeur scanne la carte, le client paie, **les points se calculent sur le montant réellement payé** (1 point tous les X €, ou N points par passage) ; association dans une fenêtre de 10 minutes (3 minutes pour un paiement arrivé avant le scan) | ces caisses ne savent pas qui paie : le scan reste nécessaire ; anti-fraude : chaque point correspond à un vrai paiement. Points de caisse **sans plafond vendeur**. Réservé à la formule Pro |
| 18/12/2026 | Tables du super-admin **sans `merchant_id`** : verrou activé sans aucune règle, donc invisibles pour l'application ; on n'y accède que par des fonctions dédiées qui exigent une session admin vérifiée | elles n'appartiennent à aucun commerce |

---

## 3. Le marché et les prix

**Concurrents** (prix relevés en décembre 2026, à revérifier) :

| Concurrent | Prix | Remarque |
|---|---|---|
| Loopy Loyalty | 25 $ / 69 $ / 95 $ par mois | cartes à tampons dans Apple et Google Wallet |
| Boomerangme | ~69 $ à ~199 $ par mois | les sources se contredisent |
| Pushwoosh | formule gratuite annoncée | demande quand même le compte Apple à 99 € |

**Grille de prix envisagée :**

| Formule | Prix | Contenu |
|---|---|---|
| Starter | 29 €/mois | 1 point de vente, carte à points |
| Pro | 49 €/mois | + campagnes de notifications, statistiques, relance des inactifs |
| Multi-sites | 89 €/mois | plusieurs points de vente et plusieurs cartes |

**Exemple :** 50 commerçants à 39 € de moyenne = **~1 950 €/mois**, pour environ 60 à 120 € de coûts. La marge brute est d'environ 90 %.

**Coûts fixes :**

| Poste | Coût |
|---|---|
| Compte Apple Developer | 99 €/an (à prendre au premier commerçant payant) |
| Google Wallet | gratuit |
| Nom de domaine | ~10–15 €/an |
| Hébergement sécurisé en France | ~30–75 €/mois (détail en partie 6) |

---

## 4. Ce qui existe aujourd'hui : la version 2 (TypeScript + PostgreSQL)

Code dans le dossier `akfid`. Pour le lancer, voir le [README](../README.md).

**Fonctionnalités :**
- Espace commerçant : inscription, connexion, liste et recherche des clients, statistiques. Installable sur l'écran d'accueil du téléphone.
- **Interface mobile moderne** : barre d'onglets en bas (Clients, Affiche, Scanner, Équipe, Réglages), gros boutons +1/+2/+5/+10, carte à tampons (jusqu'à 12 points), messages qui glissent depuis le haut, aperçu en direct des réglages (couleurs en un tap), affichage du mot de passe, copie du lien d'inscription, mode sombre automatique.
- **Ajout de points à la main** : +1, +2, +5, +10 ou un nombre libre (1 000 max) avec une note.
- Utilisation de la récompense, correction du solde (gérant seulement), historique qui indique **qui** a donné les points.
- **Équipe** : le gérant crée des comptes vendeurs et peut les désactiver (déconnexion immédiate).
- Scanner de cartes par la caméra du téléphone (bibliothèque hébergée sur notre serveur, pas chez un tiers).
- Réglages : nom, couleurs, logo, récompense. Affiche QR à imprimer.
- Page d'inscription du client aux couleurs du commerce ; carte web du client mise à jour en direct.
- Carte Apple Wallet + service de mise à jour Apple, avec notification « Vous avez maintenant X points ».
- Carte Google Wallet + mise à jour des points via l'API Google.

**Sécurité déjà en place :**
- **Verrou PostgreSQL par commerce (RLS)** sur toutes les tables : sans commerce indiqué, la base ne renvoie rien.
- L'application utilise un rôle limité (`akfid_app`) qui ne peut ni contourner le verrou, ni modifier l'historique des points, ni modifier le journal d'audit, ni supprimer un commerce.
- Identifiants aléatoires (UUID), sessions enregistrées en base (révocables), jeton anti-falsification (CSRF) sur chaque formulaire.
- En-têtes de sécurité : CSP stricte (aucun script injecté ne peut s'exécuter), HSTS en https, anti-iframe, pas de fuite du lien secret de la carte.
- Limites anti-robots sur la connexion, l'inscription des commerces et l'inscription des clients.
- Journal d'audit : création du commerce, connexions, réglages, équipe.
- Mots de passe de démonstration tirés au hasard : aucun mot de passe dans le code.

**Technique :** TypeScript, Node.js 22, Express 5, PostgreSQL (PGlite en local), zod (contrôle des formulaires), passkit-generator (Apple), qrcode.

**Testé automatiquement (114 tests, `npm test`) :**
- ✅ Isolation entre commerces au niveau de la base : lecture, modification, suppression, création au nom d'un autre, déplacement d'un client, identifiant inventé.
- ✅ Toutes les tables ont le verrou (un test bloque toute nouvelle table qui l'oublierait).
- ✅ Isolation à travers le site : B ne voit pas et ne modifie pas les clients de A.
- ✅ Droits du vendeur, CSRF, limites de connexion, XSS, en-têtes de sécurité.
- ✅ Carte Apple (contenu, signature) et service web Apple, avec de faux certificats.
- ✅ Lien Google signé et mise à jour des points, avec une fausse API Google.
- ✅ Vérifié dans le navigateur, format téléphone.
- ✅ Abonnements Stripe (signature des messages, rejeu, ordre, blocage après l'essai), avec un faux Stripe.
- ✅ API de l'application mobile (connexion avec code, hors ligne, doublons, plafond, notifications, isolation entre commerces).
- ✅ Caisses SumUp, Zettle et Square (connexion, signatures, association scan/paiement), avec de fausses caisses.
- ❌ Application mobile pas encore lancée sur un vrai téléphone ; caisses et Stripe pas encore essayés avec de vrais comptes.
- ❌ Pas encore testé sur un vrai iPhone ou Android (il faut les comptes Apple et Google).
- ❌ Pas encore testé avec un vrai serveur PostgreSQL hébergé (le code est prêt ; à vérifier à la mise en ligne).

**⚠️ Pas encore prêt pour de vrais clients.** Ce qui manque est dans la partie 7 (phase 1).

---

## 5. Les comptes et les rôles

| Rôle | Qui | Peut faire | Ne peut jamais |
|---|---|---|---|
| **Super-admin** | le fondateur | activer ou suspendre un commerçant, statistiques globales, journal d'audit | ajouter des points, modifier les données d'un commerce sans trace |
| **Gérant** | le patron du commerce | réglages, employés, export, corrections | voir un autre commerce |
| **Vendeur** | l'employé en caisse | ajouter des points (avec un plafond), valider une récompense | exporter, changer les réglages, effacer l'historique |
| **Client final** | le porteur de la carte | consulter sa carte, l'ajouter à Wallet | rien d'autre (pas de compte, juste un lien secret) |

**Règle clé :** un compte par vendeur, pour savoir qui a donné chaque point. C'est le principal outil contre la fraude interne.

---

## 6. Architecture cible et sécurité

### 6.1 Enfermer chaque commerçant dans ses données

| Niveau | Principe | Statut |
|---|---|---|
| 1. Filtre dans le code | chaque requête filtre par commerce | ancien prototype (abandonné) : un seul oubli exposait les données d'un autre commerce |
| **2. Verrou dans la base** (Row-Level Security de PostgreSQL) | la base elle-même refuse les lignes d'un autre commerce | ✅ **en place et testé** (version 2) |
| 3. Une base par commerce | isolation physique | seulement pour une grosse chaîne qui l'exige |

**Couches en plus :**
- Identifiants aléatoires (UUID) au lieu de `/client/1`, `/client/2`…
- Test automatique d'isolation : le commerçant A essaie d'accéder à tout ce qui appartient à B, et doit tout échouer. Si ce test échoue, la mise en ligne est bloquée.
- Chiffrement des téléphones et e-mails avec une clé par commerçant. Quand un commerçant résilie, on détruit sa clé et ses données deviennent illisibles (utile pour le RGPD).

### 6.2 Le panel super-admin

- Adresse séparée (`admin.domaine.fr`), protégée par **Cloudflare Access** : il faut prouver son identité avant même de voir la page.
- Connexion par mot de passe + **code à 6 chiffres** obligatoire (passkeys possibles plus tard). Fait le 18/12/2026.
- Sessions courtes (1 h), déconnexion à distance.
- Pas d'accès libre aux données clients. L'accès support est temporaire (30 min), journalisé, et le commerçant est prévenu par e-mail.
- **Journal d'audit** de toutes les actions, que personne ne peut modifier ni effacer.
- Fonctions :
  - liste des commerçants et activation / suspension (facturation à la main) ;
  - statistiques globales ;
  - consultation du journal ;
  - état des certificats Apple et Google (alerte 30 jours avant l'expiration).

### 6.3 Infrastructure

```
              Cloudflare (gratuit) : https, pare-feu, anti-robots
                               │
  domaine.fr        app.domaine.fr      api.domaine.fr       admin.domaine.fr
  cartes clients,   espace commerçant   future app mobile    + Cloudflare Access
  inscription                                                + passkey
                               │
                 Serveur applicatif (hébergé en France)
                               │
  PostgreSQL gérée       Coffre à secrets          Service de signature
  + verrou par commerce  (clés Apple / Google)     Wallet isolé
  + sauvegardes chiffrées
```

| Brique | Choix | Coût |
|---|---|---|
| Protection | Cloudflare (https, pare-feu, Turnstile, Access) | 0 € |
| Application | Clever Cloud ou Scaleway | 15–40 €/mois |
| Base de données | PostgreSQL gérée, sauvegardes automatiques | 10–25 €/mois |
| Secrets | coffre de l'hébergeur ou Infisical | 0–5 €/mois |
| Sauvegarde hors site | copie chiffrée chaque nuit chez un autre fournisseur | ~1–3 €/mois |
| Surveillance | Sentry (UE), Better Stack ou UptimeRobot | 0 € au début |
| E-mails | Brevo | 0 € au début |
| **Total** | | **~30–75 €/mois** |

**Les clés Apple et Google sont les éléments les plus sensibles.**
- Elles vont dans un coffre à secrets, jamais dans le code.
- Idéalement, un petit service séparé est le seul à y avoir accès.
- En cas de fuite : on révoque la clé et on la remplace.

### 6.4 Anti-fraude sur les points

- Un plafond de points par ajout (1 000) et, si le gérant le souhaite, par vendeur et par jour (fait le 18/12/2026).
- Une alerte quand un vendeur atteint son plafond, sur l'écran Clients du gérant, et les points donnés aujourd'hui par chacun dans l'Équipe (fait).
- Un résumé quotidien envoyé au gérant (reporté).
- L'historique ne s'efface jamais : une correction s'ajoute comme une nouvelle ligne.

### 6.5 RGPD

Le fondateur est **sous-traitant** des commerçants. Il faut donc :
- un contrat de sous-traitance (DPA) dans les CGV ;
- un registre des traitements ;
- une durée de conservation : cartes supprimées après 3 ans sans passage (fait le 18/12/2026) ;
- l'export et la suppression des données d'un client (fait le 18/12/2026 : en libre-service sur la carte, et par le gérant) ;
- une procédure en cas de fuite : notification à la CNIL sous 72 h.

---

## 7. Feuille de route

### Phase 1 : avant le premier commerçant payant (~3–4 semaines)
- [x] Passer le code en TypeScript, avec PostgreSQL et le verrou par commerce (RLS) — 18/12/2026
- [x] Tests automatiques d'isolation entre commerçants — 18/12/2026
- [x] Comptes gérant et vendeurs, avec leurs droits — 18/12/2026
- [x] Double vérification (code à 6 chiffres) obligatoire pour les gérants — 18/12/2026
- [x] Sessions enregistrées en base et révocables — 18/12/2026
- [x] Mot de passe oublié et vérification de l'e-mail — 18/12/2026 (le compte Brevo reste à créer pour que les e-mails partent vraiment)
- [x] Journal d'audit non modifiable — 18/12/2026 (à enrichir)
- [x] Plafonds de points par jour et alertes anti-fraude — 18/12/2026 (plafond réglé par chaque gérant ; résumé quotidien par e-mail reporté)
- [x] Panel super-admin séparé (activer / suspendre, journal, état des certificats) — 18/12/2026 (Cloudflare Access à ajouter à la mise en ligne)
- [x] Jetons anti-falsification (CSRF), en-têtes de sécurité (CSP, HSTS) — 18/12/2026
- [x] Cloudflare Turnstile sur les formulaires publics — 18/12/2026 (prêt : s'active dès que les clés Cloudflare sont ajoutées)
- [x] Identifiants aléatoires (UUID) — 18/12/2026
- [ ] Mise en ligne chez un hébergeur français, avec sauvegardes et surveillance
- [ ] Google Wallet activé (gratuit)
- [x] Espace commerçant installable sur l'écran d'accueil (PWA) — 18/12/2026
- [x] Carte web du client améliorée pour iPhone : icône et guide « Ajouter à l'écran d'accueil » — 18/12/2026

### Phase 2 : de 10 à 30 commerçants
- [ ] Compte Apple Developer (99 €/an) et cartes Apple Wallet en production
- [x] Chiffrement des données par commerce — 18/12/2026 (téléphone et e-mail des clients)
- [x] Export et suppression RGPD en libre-service — 18/12/2026 (+ suppression automatique après 3 ans sans passage)
- [x] Campagnes de notifications (offres envoyées à tous les clients) — 18/12/2026 (à vérifier sur de vrais téléphones quand Apple et Google seront activés)
- [x] Statistiques avancées et relance des clients inactifs — 18/12/2026

### Phase 3 : quand les commerçants la demandent
- [x] App commerçant en **React Native + Expo** : scan rapide, fonctionnement sans réseau, notifications — 18/12/2026 (dossier `mobile/` ; à publier sur l'App Store et Google Play)
- [x] Prélèvement automatique des abonnements (Stripe) — 18/12/2026 (s'active dès que les clés Stripe sont ajoutées)
- [x] Connexion aux caisses (SumUp, Zettle, Square) pour ajouter les points automatiquement — 18/12/2026 (à vérifier avec de vrais comptes développeur ; le scan de la carte reste nécessaire)

**Règle pour l'app mobile :** ne jamais vendre l'abonnement dans l'app (Apple prendrait 15 à 30 %). La vente se fait sur le site, l'app sert seulement à se connecter.

---

## 8. Comptes à créer

| Compte | Coût | Quand | Statut |
|---|---|---|---|
| Google Pay & Wallet Console + Google Cloud | gratuit | phase 1 | à faire |
| Nom de domaine | ~10–15 €/an | phase 1 | à faire |
| Cloudflare | gratuit | phase 1 | à faire |
| Hébergeur (Clever Cloud, Scaleway ou OVH) | ~30–75 €/mois | phase 1 | à choisir |
| Brevo (e-mails) | gratuit au début | phase 1 | à faire |
| Apple Developer Program | 99 €/an | premier commerçant payant | plus tard |
| Stripe (abonnements) | gratuit, commission par paiement | quand on arrête la facture à la main | à faire |
| Expo (construction de l'application) | gratuit au début | publication de l'app | à faire |
| Google Play Console | 25 $ une fois | publication de l'app Android | plus tard |
| Développeur SumUp / Zettle / Square | gratuit | quand un commerçant le demande | à faire |

Les étapes détaillées pour Apple et Google sont dans le [README](../README.md), parties 3 et 4.

**Ne jamais écrire de mot de passe, de clé ou de certificat dans ce document ni dans le code.**

---

## 9. Questions encore ouvertes

- [ ] Nom de la marque du SaaS et nom de domaine (nom de travail : AKFID)
- [ ] Statut juridique pour facturer (micro-entreprise, SASU…)
- [ ] Compte Apple en individuel ou en entreprise (l'entreprise demande un numéro D-U-N-S)
- [ ] Choix final de l'hébergeur
- [ ] Prix définitifs et durée de l'essai gratuit (pour l'instant : 29 € / 49 €, essai de 30 jours, modifiables)
- [ ] Commerçants pilotes (3 à 5, à prix réduit, en échange de retours)

---

## 10. Petit glossaire

| Terme | Signification |
|---|---|
| **Wallet** | l'application de cartes intégrée au téléphone : Cartes (Wallet) sur iPhone, Google Wallet sur Android |
| **.pkpass** | le fichier d'une carte Apple Wallet |
| **APNs** | le service d'Apple qui prévient l'iPhone qu'une carte a changé |
| **PWA / web app installable** | un site qu'on ajoute à l'écran d'accueil et qui s'ouvre comme une application |
| **SaaS** | logiciel vendu par abonnement et utilisé en ligne |
| **Multi-tenant** | un même logiciel pour plusieurs clients (ici, les commerçants), chacun isolé dans ses données |
| **RLS** (Row-Level Security) | verrou dans la base de données qui empêche de lire les données d'un autre commerce |
| **Passkey** | connexion par Face ID, Touch ID ou clé physique, sans mot de passe |
| **CSRF** | attaque qui fait exécuter une action à un utilisateur connecté à son insu |
| **Expo / React Native** | outils pour créer une app iPhone + Android avec un seul code |
| **TypeScript** | JavaScript avec vérification des erreurs avant le lancement |
| **PGlite** | PostgreSQL complet qui tourne dans le projet, sans rien installer (développement et tests) |
| **CSP** | règle envoyée au navigateur qui interdit d'exécuter un script injecté |

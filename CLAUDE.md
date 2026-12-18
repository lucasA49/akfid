# Projet AKFID : SaaS de carte de fidélité Apple Wallet / Google Wallet

## À lire en premier
- **`docs/SYNTHESE-PROJET.md`** : le document de référence (concept, décisions, prix, architecture cible, sécurité, feuille de route, questions ouvertes). Lis-le avant de proposer ou de modifier quoi que ce soit.
- `docs/CHOIX-TECHNIQUE.md` : pourquoi une application web (PWA) et pas encore d'application mobile, et pourquoi TypeScript + PostgreSQL.
- `README.md` : lancer le projet, activer Apple Wallet et Google Wallet, mettre en ligne.

## Tenir la synthèse à jour
Quand une décision est prise ou qu'une étape est terminée :
- ajoute une ligne datée dans la partie « 2. Décisions prises » ;
- coche la case correspondante dans « 7. Feuille de route » ;
- mets à jour « Dernière mise à jour ».

## Façon de travailler
- Réponds et écris en **français**, avec des explications simples : le fondateur n'est pas développeur de métier.
- Le budget est serré : privilégie les solutions gratuites ou peu chères, et donne toujours les coûts.
- Ne mets jamais de mot de passe, de clé, de certificat ni de fichier `.env` dans le code ou dans la documentation (`certs/`, `data/` et `.env` sont ignorés). Les mots de passe de démonstration sont tirés au hasard par `npm run demo`.

## Technique
- TypeScript, Node.js 22, Express 5, PostgreSQL (PGlite embarqué en local et dans les tests, `pg` en production), zod, passkit-generator, qrcode.
- `npm install`, `npm run demo` (données de démonstration), `npm run dev` (http://localhost:3010 ; le port 3000 est pris par un autre projet).
- **Avant de dire qu'un changement est fini : `npm run typecheck` et `npm test` doivent passer.**
- Le cœur du système est `src/services/points.ts` : il enregistre les points, puis met à jour Apple Wallet, Google Wallet et la carte web.

## Règles de sécurité (obligatoires)
- **Chaque commerce est enfermé dans ses données par le verrou PostgreSQL (RLS).** Tout accès aux données d'un commerce passe par `withTenant(merchantId, …)` (`src/db/index.ts`). N'utilise `withoutTenant` que pour appeler les fonctions de recherche dédiées.
- Ne contourne jamais le verrou : pas de connexion en superutilisateur dans l'application, pas de `reset role`, pas de `bypassrls`.
- **Nouvelle table** : nouvelle migration dans `db/migrations/` (ne modifie jamais une migration déjà appliquée), avec `merchant_id`, `enable row level security`, une politique `merchant_isolation` et les droits minimaux pour `akfid_app`. Le test d'isolation échoue sinon.
- Requêtes SQL toujours paramétrées (`$1`, `$2`…), jamais de texte concaténé.
- Tout formulaire de l'espace commerçant contient `csrfField(viewer)` ; tout ce qui vient du navigateur est vérifié avec zod (`src/web/forms.ts`).
- Aucun script dans le HTML : les scripts vont dans `public/js/` (la CSP interdit les scripts en ligne).
- Ce qui est réservé au gérant utilise `requireRole('gerant')`.

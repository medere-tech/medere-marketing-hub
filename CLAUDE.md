# CLAUDE.md — Médéré Marketing Hub

> Fichier de contexte maître. Claude Code lit ce fichier en premier, à chaque session.
> Il ne se périme pas : il décrit QUI on est, COMMENT on travaille, et les RÈGLES non négociables.
> Les specs détaillées sont dans `docs/`.

---

## 1. Le projet en une phrase

Construire le **Médéré Marketing Hub**, refonte du Marketing Board : une vue d'ensemble, pour **Harry** (direction) et les dirigeants **Novétude**, de **toutes les actions marketing et de leur part dans le CA**, alimentée **automatiquement** par GA4, HubSpot et Airtable — sans saisie manuelle ni import CSV, et sans jamais rien écrire dans ces sources.

Chaîne reliée : `Trafic (GA4) → Inbound (HubSpot, avec son canal) → Deal HubSpot → Inscription Airtable (CA net)`.

Remplace à terme `medere-marketing-board.vercel.app` (CRA + Firebase RTDB + PIN).

- **Repo** : `medere-tech/medere-marketing-hub` (privé) — `C:\Users\Déthié\Documents\GitHub\medere-marketing-hub`.
- **URL de production** : https://kpi-marketing.medere.fr

---

## 2. Qui est qui

- **Déthié** — Chef de projet IA chez Médéré. Pilote le projet, relaie entre l'architecte et toi (Claude Code), exécute les commandes en local et tous les `git`, te renvoie les sorties. Admin du Hub.
- **L'architecte** — l'instance Claude qui planifie (via Déthié). Elle rédige les specs (`docs/`), découpe les sprints et arbitre. Tu reçois ses consignes via Déthié.
- **Toi, Claude Code** — tu construis. Petits pas, commandes proposées, jamais d'action destructive ni d'hypothèse silencieuse.
- **Harry** — direction, commanditaire et utilisateur principal (rôle `editor` proposé : lecture + objectifs mensuels).
- **Équipe Médéré** (DG, board) — lecture (`viewer`), par liste blanche.
- **Dirigeants Novétude** — invités en lecture seule (`guest`), connexion par code e-mail.

---

## 3. Stack & environnement (identique à `medere-prospection` et `medere-dendreo-dashboard`)

- **OS** : Windows 11, terminal **PowerShell**. Toutes les commandes que tu proposes sont en PowerShell.
- **Node** : Node 24 LTS (décision de Déthié, 25/11/2026)
- **Langage** : TypeScript strict (`strict`, `noUncheckedIndexedAccess`). Pas de `any`, pas de `@ts-ignore`.
- **App** : Next.js (App Router, rendu serveur, sans Tailwind), déployée sur **Vercel** ; fonctions en région **`cdg1` (Paris)**, fixée dans `vercel.json`.
- **Données** : **Firestore** (région **`europe-west9` (Paris)**), accessible **uniquement** via l'Admin SDK côté serveur (`firestore.rules` = tout refusé). La connexion équipe passe par **Google Identity Services** (ID token Google vérifié côté serveur par `google-auth-library`, avec nonce, `hd` et liste blanche) ; **Firebase Auth n'est pas utilisé**. La session est la nôtre (cookie `HttpOnly`, jeton haché en base).
- **Synchronisations** : projet sur **Vercel Hobby** (crons limités à une exécution par jour). Sync **horaire** des deals HubSpot déclenchée par un **workflow GitHub Actions planifié** qui appelle une route protégée de l'app (secret partagé, comparaison en temps constant), avec reprise depuis le **dernier curseur réussi** (insensible aux retards ou exécutions perdues de GitHub). Syncs quotidiennes (Airtable, GA4, e-mails) en **cron Vercel**.
- **Services** : Resend (codes invités, domaine d'envoi `notifications.medere.fr`), Upstash Redis région UE (limites de débit), `zod`. Journal technique : `console.error` à texte fixe, jamais d'objet d'erreur ; journal métier : `audit_log`.
- **Tests** : `vitest` (unitaires), `@firebase/rules-unit-testing` (règles, émulateur), `playwright` (e2e).
- **Qualité** : ESLint + Prettier ; Husky (pre-commit `lint-staged`, pre-push `tsc` puis `vitest run`). Les hooks n'appellent **jamais** `npm`/`npx` : binaires de `node_modules/.bin` + bloc PATH Windows (BUG-001 de `medere-prospection`).
- **Scripts d'installation npm** : ceux de `re2`, `protobufjs` et `@firebase/util` (dépendances de `firebase-tools` / `firebase`) sont **refusés explicitement** (`allowScripts` à `false` dans `package.json`, via `npm install-scripts deny`) ; l'émulateur et les tests fonctionnent sans eux.
- **Commits** : conventionnels, en français (`feat:`, `fix:`, `chore:`, `docs:`…), **exécutés par Déthié uniquement** (§5, règle 6).

Scripts : `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:rules`, `test:emulator`, `test:e2e`, `test:coverage`. `test:rules` et `test:emulator` utilisent l'émulateur Firestore de ce projet sur le port **8181** (`firebase.json`), projet `demo-medere-marketing-hub` uniquement.

---

## 4. Secrets & sécurité — NON NÉGOCIABLE

- Tous les secrets vivent dans **`.env.local`** (gitignoré, **jamais commité**) et dans les variables Vercel. `.env.example` liste les noms, sans valeur.
- Validation stricte au démarrage par Zod (`src/lib/security/env.ts`) : l'app refuse de démarrer si un secret manque. Les messages d'erreur listent les **noms** manquants, jamais les valeurs.
- `APP_ORIGIN` est une origine nue (pas de chemin, de `/` final ni de query) ; protocole selon `VERCEL_ENV` (pas `NODE_ENV`) : défini → https obligatoire ; absent (local, e2e avec `next start`) → https, ou http sur `localhost` / `127.0.0.1` uniquement.
- **Aucune variable `NEXT_PUBLIC_*`** : les rares valeurs publiques utiles au navigateur (`GOOGLE_CLIENT_ID`) sont transmises par le serveur. Deux clients OAuth Web dédiés : production sur Vercel, développement dans `.env.local`.
- **Aucune clé ne transite par la conversation** (compte de service Firebase, clé Resend, jetons Upstash, HubSpot, Airtable, GA4).
- **Aucune PII en clair** dans les logs ni dans `audit_log` : e-mails et RPPS hachés (HMAC + pepper, `hashPii()`). Tout output d'erreur **rédige** les jetons (`***`) — une erreur SDK peut propager un jeton via `err.message` / `cause`.
- Toute erreur renvoyée au client est générique ; le détail est loggé côté serveur, jetons rédigés.
- **Le Hub est 100 % lecture sur les sources** (HubSpot, Airtable, GA4). Aucune écriture vers elles, jamais. Si une tâche semble en exiger une, tu t'ARRÊTES et tu demandes.
- Domaines : équipe **`medere.fr`**, invités **`novetude.com`** — constantes dans le code, pas en variable d'environnement.
- `.claude/settings.json` interdit à Claude Code : `git commit`, `git push`, `git merge`, `rm -rf`, `firebase deploy`.

---

## 5. Règles d'or (les 8)

Les pratiques de medere-prospection et medere-dendreo-dashboard sont un point de départ, pas un dogme : si une meilleure pratique existe, propose-la avec ta raison avant de l'appliquer.

1. **Zéro supposition.** Un fait inconnu (champ, endpoint, valeur, comportement d'une API) se **VÉRIFIE** par un appel réel en lecture seule, ou se **DEMANDE**. Si un point de la tâche est ambigu ou si une commande échoue, tu t'arrêtes et tu poses la question.
2. **Lecture seule sur les sources.** Voir §4.
3. **Petits pas validés.** Une tâche du sprint à la fois = un livrable cadré + ses tests (test qui échoue → code minimal → test qui passe). Tu t'arrêtes à la fin de la tâche demandée.
4. **Tests pour toute logique.** Couverture **100 % sur `src/lib/security/`, `src/lib/auth/` et `src/lib/audit/`**, 80 %+ sur le reste de `src/lib/`. Rapprochement et attribution en fonctions pures, couvertes à 100 %.
5. **Secrets protégés.** Voir §4.
6. **Claude Code ne commite JAMAIS, ne push JAMAIS, ne merge JAMAIS.** C'est **Déthié** qui exécute tous les `git add` / `git commit` / `git push`. Raison : le déploiement Vercel est lié au **seul compte de Déthié**. Claude Code **propose les messages de commit** (conventionnels, atomiques, en français) ; Déthié les exécute. Les messages ne contiennent **JAMAIS** de trailer `Co-Authored-By` ni aucune mention de Claude ou d'IA : **Déthié est le seul auteur. Non négociable.**
7. **Tu signales les angles morts.** Risque de quota, de PII, cas limite, écart avec la spec : tu le dis explicitement plutôt que de l'enterrer. Rien de « tant qu'on y est » : tu le notes pour le backlog.
8. **Dépôt potentiellement public.** Le dépôt peut devenir public : aucun chiffre d'activité, CA, volume, identifiant interne (HubSpot, Airtable, GA4) ni donnée personnelle dans le code, les tests, les docs ou les messages de commit.

Interdits complémentaires : ne jamais supprimer ni modifier un fichier de `docs/` sans demande explicite ; ne jamais laisser un correctif provisoire en place.

**Server Actions** : aucune en S1. Toute Server Action future appelle `assertSameOrigin` et la garde (`requireSession`, contrôle de rôle) **à l'intérieur de l'action** : le contrôle natif de Next laisse passer une requête sans en-tête `Origin`, et une garde de page ne couvre pas les actions qu'elle contient.

`npm run test:emulator` est obligatoire avant toute proposition de commit touchant `src/lib/auth`, `src/lib/audit` ou `src/lib/firestore`.

---

## 6. Méthode de travail (sprints)

On avance par **sprints numérotés**, comme sur `medere-prospection` et `medere-dendreo-dashboard`. Chaque sprint a un fichier `docs/sprint-*.md` : périmètre, tâches à cocher, interfaces, tests attendus, commit proposé par tâche.

| Sprint | Livrable | Statut |
|---|---|---|
| S0 — Reconnaissance | Appels réels en lecture seule, constats | Terminé → constats S0 conservés hors dépôt (projet Claude privé) |
| **S1 — Socle sécurisé** | Squelette, env Zod, auth Google + code e-mail, sessions, rôles, accès, audit, en-têtes | **En cours** → `docs/sprint-1-socle-securise.md` |
| S2 — Synchronisations | Jobs GA4 / HubSpot / Airtable, journal de run, idempotence | À venir |
| S3 — Rapprochement & attribution | Liens inbound → inscription, canaux, agrégats mensuels | À venir |
| S4 — Interface | Portage des écrans + vues CA par canal, export PDF | À venir |
| S5 — Migration & bascule | Migration RTDB, recette, retrait de l'ancien board | À venir |

Tu ne débordes pas du périmètre de la tâche en cours.

Backlog transverse : CI GitHub Actions (tests unitaires, règles, émulateur) sur push et PR.

---

## 7. Carte des documents

- `CLAUDE.md` — ce fichier (contexte maître, règles).
- `docs/design.md` — le design validé : intention, architecture, logique métier, accès et sécurité, sprints. **Source de vérité fonctionnelle.**
- Constats S0 conservés hors dépôt (projet Claude privé) — HubSpot, Airtable, GA4, rapprochement, quotas et décisions de Déthié. Ne jamais les recréer dans le dépôt.
- `docs/sprint-1-socle-securise.md` — la spec du sprint en cours (tâches 1 à 14).
- `docs/firestore-model.md` — modèle Firestore (champs et types de `members`, `guests`, `sessions`, `otp`, `audit_log`), à compléter au fil des sprints.

# Sprint 1 — Socle sécurisé (Médéré Marketing Hub)

> **Pour l'exécutant (Claude Code) :** tâches dans l'ordre, cases `- [ ]` à cocher. Chaque tâche : test qui échoue → code minimal → test qui passe → **message de commit proposé à Déthié** (Claude Code ne commite jamais).

**Goal :** une app Next.js déployable sur `kpi-marketing.medere.fr` où l'on se connecte (Google pour `@medere.fr`, code e-mail pour `@novetude.com`), avec sessions révocables, rôles, gestion des accès et journal d'audit. **Aucune donnée métier dans ce sprint** : la page d'accueil connectée affiche seulement « Connecté en tant que … (rôle) ».

**Architecture :** Next.js App Router, rendu serveur. Firestore accessible **uniquement** via l'Admin SDK côté serveur (règles client = tout refusé). La connexion équipe passe par **Google Identity Services** (bouton « Se connecter avec Google ») : le navigateur obtient un ID token Google, que le serveur vérifie avec `google-auth-library` (signature, audience, émetteur, expiration, `email_verified`, `hd`, nonce). **Firebase Auth n'est pas utilisé** ; la session est la nôtre (jeton aléatoire en cookie `HttpOnly`, haché en base). Les contrôles d'accès vivent dans des fonctions serveur appelées par chaque layout et chaque route : ils ne dépendent pas du middleware.

**Stack :** Node 24 LTS, Next.js (version stable courante, App Router), TypeScript strict, `firebase-admin`, `google-auth-library` (vérification des ID tokens Google, version exacte), script Google Identity Services côté navigateur (`https://accounts.google.com/gsi/client`, aucun paquet npm), `firebase` en développement uniquement (requis par `@firebase/rules-unit-testing`), `zod`, API Resend appelée par `fetch` direct (aucun paquet), `@upstash/redis` seul (version exacte, fenêtre glissante maison dans `src/lib/security/rate-limit.ts`), journal technique : `console.error` à texte fixe, jamais d'objet d'erreur ; journal métier : `audit_log`, `vitest`, `@firebase/rules-unit-testing`, `playwright`, `husky` + `lint-staged`, ESLint + Prettier.

**Spec :** `docs/design.md` (§3, §5, §7). Méthode : `CLAUDE.md`.

## Contraintes globales

- Windows 11 / PowerShell : toute commande proposée est en PowerShell.
- `tsconfig` : `"strict": true`, `"noUncheckedIndexedAccess": true`. Pas de `any`, pas de `@ts-ignore`.
- Secrets uniquement dans `.env.local` (gitignoré) et variables Vercel. Aucune variable `NEXT_PUBLIC_*` : les valeurs publiques nécessaires au navigateur (`GOOGLE_CLIENT_ID`) sont transmises par le serveur.
- Domaines : équipe **`medere.fr`**, invités **`novetude.com`** — constantes dans le code, pas en variable d'environnement.
- Sessions : invité **90 jours absolus** ; équipe **30 jours glissants**.
- Code invité : **6 chiffres, 10 minutes, usage unique, 5 essais, stocké haché**.
- Aucune PII en clair dans les logs ni dans `audit_log` (e-mails hachés HMAC + pepper).
- Hooks Husky : jamais `npm`/`npx` dans un hook ; binaires `node_modules/.bin` + bloc PATH Windows (BUG-001 de `medere-prospection`).
- Couverture (seuils de `vitest.config.mts` et `vitest.config.emulator.mts`) : **100 % sur `src/lib/security/`, `src/lib/auth/`, `src/lib/audit/`, `src/lib/email/`, `src/lib/http/` et `src/app/api/auth/otp/`**, 80 %+ sur le reste de `src/lib/`. Les fichiers testés sur l'émulateur (`src/lib/auth/session.ts`, `src/lib/auth/otp.ts`, `src/lib/audit/log.ts`) sont exclus de la couverture unitaire et couverts à 100 % par `npm run test:emulator`.
- Toute erreur renvoyée au client est générique ; le détail est loggé côté serveur, jetons rédigés.
- Commits conventionnels en français, proposés par Claude Code, **exécutés par Déthié**, sans aucune mention de l'IA.

## Points de vigilance (non couverts naturellement par les tests de chaque tâche)

1. **E-mails piégés** : casse, espaces, `+alias`, domaine en sous-chaîne (`x@novetude.com.evil.io`, `x@sub.novetude.com`, `x@medere.fr@evil.io`) → refusés ou normalisés de façon sûre. *Test : tâche 4.*
2. **Course sur le code** : deux vérifications simultanées du même code → une seule session créée, compteur d'essais exact. *Test : tâche 9 (transaction Firestore).*
3. **Invité coupé pendant sa session** → sa requête suivante est refusée, sans attendre l'expiration. *Test : tâche 12.*
4. **Cookie absent, tronqué ou forgé** → redirection vers `/connexion`, jamais d'erreur 500. *Test : tâche 11.*
5. **Compte Google `@medere.fr` non vérifié, hors Workspace (`hd` absent ou différent), ou adresse absente de la liste blanche** → refus explicite, aucune session. *Test : tâche 10.*

## Prérequis (Déthié, avant la tâche 5)

- [ ] Projet Firebase **`medere-marketing-hub`** (nouveau, distinct de l'ancien board) ; Firestore en mode natif, région **`europe-west9` (Paris)**.
- [ ] Google Cloud (Workspace `medere.fr`) : écran de consentement OAuth **« Interne »** ; **deux clients OAuth « Application Web » dédiés à cette app** (jamais ceux des autres applis internes) :
  - client **production** : origine JavaScript autorisée `https://kpi-marketing.medere.fr` **uniquement** → `GOOGLE_CLIENT_ID` des variables Vercel ;
  - client **développement** : origines `http://localhost` et `http://localhost:3000` **uniquement** → `GOOGLE_CLIENT_ID` de `.env.local`.
- [ ] Firebase Auth **non utilisé** : fournisseur Google désactivé et domaines autorisés retirés dans la console Firebase (Déthié).
- [ ] Compte de service Admin SDK → `FIREBASE_CLIENT_EMAIL` et `FIREBASE_PRIVATE_KEY` dans `.env.local` (jamais dans la conversation).
- [ ] Resend : domaine **`notifications.medere.fr`** vérifié (enregistrements DNS chez OVH), clé API à envoi seul.
- [ ] Upstash Redis : base **région UE**.
- [ ] Vercel : projet lié au repo ; domaine `kpi-marketing.medere.fr` (CNAME OVH → Vercel).

---

## Tâche 1 — Squelette et garde-fous qualité

**Fichiers :** `package.json`, `tsconfig.json`, `eslint.config.mjs`, `.prettierrc`, `vitest.config.mts`, `.husky/pre-commit`, `.husky/pre-push`, `.gitignore`, `.env.example`, `CLAUDE.md`, `src/app/layout.tsx`, `src/app/page.tsx`, `test/smoke.test.ts`.

- [ ] Créer l'app Next.js (TypeScript, App Router, `src/`, sans Tailwind) ; régler `tsconfig` selon les contraintes globales.
- [ ] Scripts : `dev`, `build`, `start`, `lint`, `typecheck` (`tsc --noEmit`), `test`, `test:rules`, `test:e2e`, `test:coverage`.
- [ ] Hooks : `pre-commit` → `lint-staged` ; `pre-push` → `tsc` puis `vitest run` (binaires locaux, bloc PATH Windows).
- [ ] `.gitignore` contient `.env.local`, `.env*.local`, `CLAUDE.local.md`.
- [ ] `CLAUDE.md` du projet : reprise de la structure de `medere-dendreo-dashboard/CLAUDE.md` (projet, qui est qui, stack, secrets, 7 règles d'or, sprints, carte des docs) adaptée au Hub.
- [ ] Test `smoke.test.ts` : `expect(1 + 1).toBe(2)` (vérifie la chaîne vitest).
- [ ] Vérifier : `npm run typecheck ; npm test ; npm run build` → tout passe, 0 warning TypeScript.
- [ ] Commit proposé : `chore: initialisation du projet Next.js et des garde-fous qualité`

## Tâche 2 — Validation des variables d'environnement

**Fichiers :** `src/lib/security/env.ts`, `test/lib/security/env.test.ts`, `.env.example`.

**Interfaces :**
- Produit : `parseEnv(raw: Record<string, string | undefined>): Env` ; `getEnv(): Env` (mémoïsé, lit `process.env`, appelé uniquement côté serveur) ; `class EnvError extends Error` dont le message **liste les noms manquants, jamais les valeurs**.
- `Env` : `APP_ORIGIN` (origine nue ; sur Vercel, `VERCEL_ENV` défini → https obligatoire ; en local sans `VERCEL_ENV` → https, ou http seulement pour `localhost` / `127.0.0.1`), `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` (e-mail), `FIREBASE_PRIVATE_KEY` (commence par `-----BEGIN PRIVATE KEY-----`, `\n` échappés convertis), `PII_PEPPER` (≥ 32 caractères), `RESEND_API_KEY` (préfixe `re_`), `RESEND_FROM` (= `Médéré Marketing Hub <codes@notifications.medere.fr>`), `UPSTASH_REDIS_REST_URL` (https), `UPSTASH_REDIS_REST_TOKEN`.

- [ ] Tests : env complet → objet typé ; une variable manquante → `EnvError` dont le message contient son nom et **pas** la valeur des autres ; `PII_PEPPER` de 31 caractères → refus ; clé privée avec `\n` littéraux → convertie.
- [ ] Implémenter avec Zod.
- [ ] Commit proposé : `feat(security): validation stricte des variables d'environnement`

## Tâche 3 — Primitives cryptographiques et PII

**Fichiers :** `src/lib/security/crypto.ts`, `src/lib/security/pii.ts`, tests associés.

**Interfaces (produit) :**
- `generateToken(): string` — 32 octets aléatoires, base64url.
- `sha256Hex(value: string): string`
- `hmacHex(secret: string, value: string): string` — HMAC-SHA256.
- `generateOtp(): string` — 6 chiffres, `crypto.randomInt(0, 1_000_000)` complété à gauche par des zéros.
- `safeEqualHex(a: string, b: string): boolean` — `timingSafeEqual`, `false` si longueurs différentes.
- `normalizeEmail(raw: string): string | null` — trim, minuscules, NFC ; `null` si pas exactement un `@` ou caractère de contrôle.
- `hashPii(value: string, pepper: string): string` — `hmacHex(pepper, value)`.
- `redact(text: string, secrets: string[]): string` — remplace chaque secret par `***`.
- `subjectKeyFor(rawEmail: string, pepper: string): string | null` — `normalizeEmail` puis `hashPii` (`null` si l'adresse est refusée par `normalizeEmail`). **Seule fonction autorisée pour calculer un `subjectKey`** (T6, T9, T10, T12) : sans elle, une même adresse écrite avec une autre casse donnerait deux sujets, et `revokeAllForSubject` en oublierait un. **Implémentation prévue en Tâche 9** (première tâche qui en a besoin).

- [ ] Tests : longueur/alphabet du jeton ; 10 000 OTP tous de 6 chiffres ; `safeEqualHex` vrai/faux/longueurs différentes ; `normalizeEmail(" Prenom.Nom@MEDERE.fr ")` = `prenom.nom@medere.fr` ; `"a@b@c"` → `null` ; `redact` masque toutes les occurrences.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(security): primitives crypto et hachage des données personnelles`

## Tâche 4 — Politique de domaines et de rôles

**Fichiers :** `src/lib/auth/policy.ts`, `test/lib/auth/policy.test.ts`.

**Interfaces (produit) :**
- `TEAM_DOMAIN = "medere.fr"`, `GUEST_DOMAIN = "novetude.com"`.
- `type Role = "admin" | "editor" | "viewer" | "guest"`.
- `type Action = "read" | "editTargets" | "manageAccess" | "resync" | "viewAudit"`.
- `isTeamEmail(email: string): boolean`, `isGuestEmail(email: string): boolean` — sur l'e-mail **normalisé**, la partie après l'unique `@` doit être **exactement** le domaine.
- `can(role: Role, action: Action): boolean` — matrice : `admin` tout ; `editor` = `read` + `editTargets` ; `viewer` = `read` ; `guest` = `read`.

- [ ] Tests : la matrice complète (20 cas) ; e-mails piégés du point de vigilance 1 → `false` ; `x@novetude.com` → invité, pas équipe.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): politique de domaines et matrice des rôles`

## Tâche 5 — Firestore serveur et règles « tout refusé »

**Fichiers :** `src/lib/firestore/admin.ts`, `src/lib/firestore/collections.ts`, `firestore.rules`, `firebase.json`, `.firebaserc`, `test/rules/deny-all.test.ts`, `vitest.config.firestore-rules.mts`.

**Interfaces (produit) :**
- `getDb(): Firestore` — singleton Admin SDK initialisé depuis `getEnv()`.
- `COLLECTIONS = { members, guests, sessions, otp, auditLog: "audit_log" } as const`.
- `firestore.rules` : `allow read, write: if false;` sur `/{document=**}`.

- [ ] Test (émulateur) : un client authentifié comme non authentifié ne peut ni lire ni écrire dans aucune des collections de `COLLECTIONS`.
- [ ] Vérifier : `npm run test:rules` → PASS.
- [ ] Commit proposé : `feat(firestore): accès Admin SDK et règles client tout refusé`

## Tâche 6 — Sessions

**Fichiers :** `src/lib/auth/session.ts`, `src/lib/auth/cookie.ts`, `test/lib/auth/session.emulator.test.ts` (émulateur), `test/lib/auth/cookie.test.ts` (unitaire), `test/helpers/emulator-db.ts`, `vitest.config.emulator.mts`, `vitest.config.mts`, `firebase.json`, `package.json`.

**Tests sur émulateur :** fichiers `*.emulator.test.ts`, exclus de `npm test`, lancés par **`npm run test:emulator`** (`firebase emulators:exec --project demo-medere-marketing-hub`, config `vitest.config.emulator.mts`, couverture propre). L'émulateur Firestore de ce projet écoute sur le **port 8181** (`firebase.json`), utilisé aussi par `test:rules`. La base est injectée par la fabrique `test/helpers/emulator-db.ts` (Admin SDK sans identifiant) et `vi.mock` de `getDb` ; la fabrique refuse de démarrer, avant tout appel réseau, si `FIRESTORE_EMULATOR_HOST` manque ou si le projet ne commence pas par `demo-`. Le hook pre-push ne lance pas `test:emulator`.

**Interfaces :**
- Consomme : `generateToken`, `sha256Hex` (T3), `getDb`, `COLLECTIONS` (T5).
- Produit :
  - `type SubjectType = "member" | "guest"`
  - `type Session = { tokenHash: string; subjectType: SubjectType; subjectKey: string; createdAt: Date; lastSeenAt: Date; expiresAt: Date }` (`subjectKey` = `hashPii(email)`). **Aucun rôle dans la session** : il est relu dans `members` / `guests` à chaque requête (T11).
  - `TEAM_SESSION_MS = 30 j`, `GUEST_SESSION_MS = 90 j`, `TEAM_REFRESH_AFTER_MS = 24 h` (délai de réécriture de `lastSeenAt`, membre et invité).
  - **Plafond absolu (décision de T11, correction d'un manque de T6)** : `SESSION_ABSOLUTE_MS = 90 j` après `createdAt`, **sans exception**, pour l'équipe comme pour les invités. L'équipe a donc deux limites : 30 jours d'inactivité (glissant, en base) ET 90 jours absolus. Le plafond est **calculé depuis `createdAt`** (déjà stocké, jamais réécrit), pas stocké : une seule source de vérité, aucune migration, et une session ancienne ou altérée dont `expiresAt` dépasserait le plafond est quand même refusée. `Session` expose `absoluteExpiresAt` (calculé) et un `expiresAt` toujours inférieur ou égal à ce plafond.
  - `createSession(input: { subjectType; subjectKey }, now: Date): Promise<{ token: string; expiresAt: Date; absoluteExpiresAt: Date }>` — document `sessions/{sha256Hex(token)}` ; **le jeton n'est jamais stocké** ; `subjectKey` doit être une empreinte hexadécimale de 64 caractères, sinon refus.
  - `getSession(token: string | undefined, now: Date): Promise<Session | null>` — absent ou mal formé (autre que 43 caractères base64url) → `null` sans lecture ; expiré (`now >= expiresAt`) → supprimé puis `null` (`expiresAt` plafonné à `createdAt + 90 j`) ; `lastSeenAt` > 24 h → `lastSeenAt = now`, et pour un membre `expiresAt = min(now + 30 j, createdAt + 90 j)` ; invité : `expiresAt` **jamais** modifié ; session révoquée pendant cette mise à jour → `null`. `tokenHash` est l'ID du document (non stocké en champ).
  - `revokeSession(tokenHash: string): Promise<void>` ; `revokeAllForSubject(subjectKey: string): Promise<number>` — supprime par lots de 500 (`.limit(500)`) jusqu'à un lot vide et rend le nombre supprimé ; si une suppression échoue, lève une erreur générique « révocation incomplète ».
  - `SESSION_COOKIE = "__Host-mh_session"` ; `sessionCookieAttributes(expiresAt: Date, now: Date)`, appelé à la connexion avec l'**échéance absolue** (`absoluteExpiresAt`) : le cookie n'est **jamais reposé** ensuite (aucune route de recharge, aucun composant client), l'inactivité de 30 jours étant appliquée en base ; → `{ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge }` (secondes, arrondi inférieur, jamais négatif, **jamais de `domain`**), au format de `cookies().set()` de Next.

- [ ] Tests : ID du document = sha256 du jeton et le jeton n'apparaît dans aucun champ ; aucun champ `role` ; invité à J+90 − 1 s valide, à J+90 expiré et supprimé ; membre vu à J+29 prolongé à J+59 ; membre actif tous les jours : prolongation plafonnée à J+90, refusé et supprimé à J+90 ; session dont `expiresAt` dépasse le plafond refusée ; `absoluteExpiresAt` = J+90 (membre et invité) ; Max-Age du cookie = échéance absolue ; invité vu à J+89 non prolongé, `lastSeenAt` mis à jour ; `revokeAllForSubject` supprime toutes ses sessions et rend leur nombre ; jeton `"abc"` → `null` ; cookie : `secure: true`, `path: "/"`, aucun `domain`.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): sessions serveur hachées et révocables`

## Tâche 7 — Journal d'audit sans PII

**Fichiers :** `src/lib/audit/log.ts`, `test/lib/audit/log.emulator.test.ts` (émulateur, fabrique `emulator-db`, comme la Tâche 6), `vitest.config.emulator.mts` (`log.ts` couvert à 100 %), `vitest.config.mts` (`log.ts` exclu de la couverture unitaire ; seuil 100 % sur `src/lib/audit`).

**Interfaces (produit) :**
- `AUDIT_EVENTS` (tableau constant) : `"login.google.success" | "login.google.refused" | "otp.requested" | "otp.verify.success" | "otp.verify.failed" | "otp.locked" | "logout" | "member.added" | "member.role_changed" | "member.deactivated" | "member.reactivated" | "member.deleted" | "guest.added" | "guest.revoked" | "guest.reactivated" | "guest.deleted" | "sessions.revoked" | "admin.refused" | "ratelimit.degraded" | "otp.request.failed"` (`ratelimit.degraded` ajouté en T8, payload `{ limit }` seulement ; `otp.request.failed` ajouté en T9, payload `{ stage, subject?, httpStatus? }`) ; `type AuditEvent = (typeof AUDIT_EVENTS)[number]`. Un événement hors liste, à l'exécution → erreur, rien d'écrit.
- `appendAuditLog(event: AuditEvent, payload: AuditPayload, now: Date): Promise<void>` avec `AuditPayload = Record<string, string | number | boolean>`. **Ajout seul** : chaque appel crée un nouveau document `audit_log/{id automatique}` = `{ event, payload, occurredAt }` (`occurredAt` = Timestamp de `now`) par `doc().create()`, jamais de `set` / `update` ; aucune fonction de modification ni de suppression. Les erreurs Firestore sont propagées (l'appelant décide).
- `assertAuditPayload(payload: unknown): AuditPayload` — garde anti-PII, appliquée **avant toute écriture** aux **noms de clés et aux valeurs**. Elle renvoie une **copie faite uniquement des entrées contrôlées** (une seule lecture par `Object.entries`) ; `appendAuditLog` écrit cette copie et rien d'autre (un accesseur ou un `Proxy` ne peut pas glisser une autre valeur après le contrôle) :
  - payload : objet simple, 20 clés au plus, **aucune clé `Symbol`** ;
  - texte (clé ou valeur) normalisé **NFKC** puis refusé s'il contient `@`, ou 10 chiffres décimaux consécutifs ou plus, avant ou après retrait des espaces, points, tirets, parenthèses et `+` (`06 12 34 56 78`) ; une valeur qui est **exactement** une empreinte `^[0-9a-f]{64}$` échappe à la règle des chiffres (pas à celle du `@`) ;
  - clé : `^[a-zA-Z][a-zA-Z0-9_]{0,39}$` ; noms interdits, comparés **en entier** et sans casse : `email`, `mail`, `phone`, `tel`, `telephone`, `rpps`, `token`, `password`, `secret`, `ip` (`description`, `ipHash`, `emailHash` passent) ;
  - valeur : chaîne de 200 caractères au plus, nombre fini de valeur absolue **inférieure à 10^8** (un téléphone converti en nombre perd son zéro et n'a plus que 9 chiffres) puis contrôlé via `String(n)`, ou booléen ; tout autre type (objet, tableau, `null`, `undefined`) refusé.
- `class AuditPiiError extends Error` — message générique, **sans la clé ni la valeur** ; `reason: "at_sign" | "digits" | "key_format" | "forbidden_key" | "symbol_key" | "too_many_keys" | "too_long" | "non_finite" | "number_too_large" | "type"`.

- [ ] Tests (émulateur, données fictives) : payload `{ actor: empreinte }` accepté, document relu `{ event, payload, occurredAt }` ; empreinte contenant 10 chiffres consécutifs acceptée ; `description` et `ipHash` acceptés ; compteur `42` et `99 999 999` acceptés ; payload à accesseur → seule la valeur contrôlée est écrite, aucun `@` en base ; deux appels identiques → deux documents, par `create()` seulement ; refus, **collection relue vide**, pour : e-mail, `＠` pleine largeur, `0612345678` en chaîne, `612345678`, `6123456789` et ±10^8 en nombre, chiffres pleine largeur, clé `Symbol`, `06 12 34 56 78`, `@` ou 10 chiffres dans une clé, clé hors format, chaque clé interdite (casse comprise), 21 clés, 201 caractères, `NaN`, objet imbriqué, payload non objet, événement inconnu ; le message d'`AuditPiiError` ne contient pas la donnée refusée ; erreur Firestore propagée.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(audit): journal d'audit avec garde anti-PII`

## Tâche 8 — Limites de débit

**Fichiers :** `src/lib/security/rate-limit.ts`, `src/lib/security/rate-limit-upstash.ts`, `test/lib/security/rate-limit.test.ts`, `test/lib/security/rate-limit-upstash.test.ts`, `package.json` et `package-lock.json` (`@upstash/redis` **1.41.0**, version exacte, sans script d'installation), `src/lib/audit/log.ts` et `test/lib/audit/log.emulator.test.ts` (événement `ratelimit.degraded`).

**Interfaces (produit) :**
- `type LimitName = "otpRequestEmail" | "otpRequestIp" | "otpVerifyIp" | "googleLoginIp"`
- `LIMITS: Record<LimitName, { max; windowMs; onStoreError: "deny" | "allow" }>` : `otpRequestEmail` 3 / 15 min ; `otpRequestIp` 10 / h ; `otpVerifyIp` 20 / h ; `googleLoginIp` 30 / h ; **`otpRequestEmailDaily` 10 / 24 h** et **`otpVerifyEmailDaily` 10 / 24 h** (essais de vérification), par adresse normalisée, refus en panne. Sans plafond quotidien, 3 / 15 min donnaient 288 codes × 5 essais = 1 440 essais par jour sur une adresse ; avec, la force brute est bornée à environ 10 essais par jour et par adresse.
- Si le compteur de la fenêtre courante dépasse déjà `max` après l'INCR, `checkLimit` refuse **sans lire** la fenêtre précédente (une requête Upstash de moins par demande d'attaque).
- **Comportement si Upstash est injoignable, en erreur ou hors délai** : `otpRequestEmail`, `otpRequestIp`, `otpVerifyIp` → **refus** (`deny` : les limites de demande sont le vrai rempart contre la force brute des codes, chaque code donnant 5 essais) ; `googleLoginIp` → **passage** (`allow` : la connexion Google est déjà protégée par l'ID token, `email_verified`, le domaine et la liste blanche). Dans les deux cas, `degraded: true`.
- `checkLimit(name: LimitName, identifier: string, now: Date, deps: { store: LimitStore; pepper: string }): Promise<{ allowed: boolean; retryAfterS: number; degraded?: true }>` :
  - c'est `checkLimit` qui hache : clé du store `` `${name}:${hmacHex(PII_PEPPER, `ratelimit:${name}:${identifiant}`)}:${fenêtre}` `` — jamais d'e-mail ni d'IP en clair, jamais de SHA-256 simple ; le préfixe sépare les domaines (la clé d'une adresse diffère de son `subjectKey` et d'une limite à l'autre) ;
  - `otpRequestEmail` : adresse normalisée par `normalizeEmail` ; adresse invalide → limite par e-mail non appliquée (la limite par IP s'applique) ;
  - **fenêtre glissante** (fenêtre courante + précédente pondérée par le temps qui lui reste, calcul en entiers) ; la demande courante est comptée même refusée ; `retryAfterS` = secondes jusqu'à la fin de la fenêtre courante (indicatif) ; panne du store → `retryAfterS` 60 si refus ;
  - `now` injecté.
- `LimitStore = { incr(key, ttlMs): Promise<number>; get(key): Promise<number>; ping(): Promise<void> }` — mémoire en test, Upstash en production. `incr` : **INCR et PEXPIRE dans une même transaction** (MULTI / EXEC), TTL = **2 × la fenêtre**, aucune clé sans expiration.
- `src/lib/security/rate-limit-upstash.ts` : `createUpstashStore({ url, token })` (variables `UPSTASH_REDIS_REST_URL` / `_TOKEN`, passées par l'appelant) ; client `@upstash/redis` sans nouvelle tentative (`retry: { retries: 0 }` ; `retry: false` en ferait deux), délai de **2 s** par requête (`signal` passé en **fonction**, sinon un délai dépassé rendrait une fausse réponse `null`), sans télémétrie ; réponse inattendue → erreur.
- `keepAliveStore(deps: { store }): Promise<void>` — commande légère (`PING`) pour qu'Upstash n'archive pas la base gratuite après une période d'inactivité ; erreurs propagées. **Appelée par la synchronisation horaire GitHub Actions (S2).**
- `clientIp(headers: Headers): string` — en-tête **`x-real-ip`** (celui que lit le helper officiel `ipAddress()` de `@vercel/functions`, vérifié dans son code source 3.12.0) ; `x-forwarded-for` n'est jamais lu ; valeur validée par `net.isIP` ; absente (local, hors Vercel) ou invalide → `"unknown"` ; IPv6 → préfixe **/64** ; IPv4 mappée en IPv6 → IPv4.

- [ ] Tests (store mémoire, faux client Upstash, jamais Upstash) : 3 demandes autorisées, la 4e refusée avec `retryAfterS > 0` ; clés différentes indépendantes ; fenêtre glissante à la bascule ; clés du store au format `nom:HMAC:fenêtre` sans identifiant en clair, TTL = 2 × fenêtre ; séparation par limite et par poivre ; e-mail normalisé ; panne du store selon chaque limite ; `keepAliveStore` ; `clientIp` (absent, invalide, liste, IPv6 /64, IPv4 mappée, zone) ; INCR + PEXPIRE dans une seule transaction ; options du client (aucune nouvelle tentative, 2 s, signal en fonction).
- [ ] Implémenter.
- [ ] Commit proposé : `feat(security): limites de débit sur la connexion`

## Tâche 9 — Connexion invité par code e-mail

**Fichiers :** `src/lib/security/pii.ts` (`subjectKeyFor`), `src/lib/security/same-origin.ts` (avancé de T11), `src/lib/http/json-request.ts`, `src/lib/auth/otp.ts`, `src/lib/email/send-otp.ts`, `src/lib/audit/log.ts` (événement `otp.request.failed`), `src/app/api/auth/otp/request/route.ts`, `src/app/api/auth/otp/verify/route.ts`, `docs/firestore-model.md` ; tests : `test/lib/auth/otp.emulator.test.ts` (émulateur, envoi d'e-mail toujours simulé), `test/lib/email/send-otp.test.ts`, `test/lib/http/json-request.test.ts`, `test/lib/security/same-origin.test.ts`, `test/lib/security/pii.test.ts`, `test/app/api/auth/otp/*.test.ts`, `test/helpers/memory-limit-store.ts` ; couverture 100 % sur `src/lib/email`, `src/lib/http` et `src/app/api/auth/otp` (`vitest.config.mts`), `otp.ts` couvert sur l'émulateur.

**Interfaces :**
- Consomme : T3, T4, T5, T6, T7, T8.
- Tout `subjectKey` (documents `guests` et `otp`, session invité) est calculé **uniquement** par `subjectKeyFor(rawEmail, PII_PEPPER)` (T3).
- Tout appel à `appendAuditLog` ne reçoit que des empreintes (`subjectKeyFor` / `hashPii`) ou des valeurs non personnelles ; la garde anti-PII est un filet, pas la protection principale.
- Tout résultat `checkLimit` avec `degraded: true` (`otpRequestIp`, `otpRequestEmail`, `otpRequestEmailDaily`, `otpVerifyIp`, `otpVerifyEmailDaily`) est journalisé : `appendAuditLog("ratelimit.degraded", { limit: <nom de la limite> }, now)`, sans autre donnée.
- Produit :
  - Document `guests/{hashPii(email)}` : `{ email: string; status: "active" | "revoked"; addedBy: string; addedAt: Date }`. Avec `members`, c'est la seule collection où un e-mail est stocké en clair, parce que l'admin en a besoin ; il n'est affiché que sur la page admin.
  - `subjectKeyFor(rawEmail: string, pepper: string): string | null` (`pii.ts`) = `hashPii(normalizeEmail(rawEmail), pepper)` ; `null` si l'adresse est refusée.
  - `assertSameOrigin(headers: Headers, appOrigin: string): Response | null` — `Origin` **exactement** égal à `APP_ORIGIN`, sinon (absent, `"null"`, autre schéma, hôte, port ou casse) `403 { message: "Accès refusé." }` ; utilisé par les deux routes.
  - `readJsonBody(request, schema)` et `jsonResponse(status, body, headers?)` (`src/lib/http/json-request.ts`) : `Content-Type` `application/json` obligatoire sinon **415** ; corps de **2 Ko** au plus (refus sur `Content-Length` déclaré avant lecture, et longueur réellement lue contrôlée pendant la lecture) sinon **413** ; UTF-8, JSON et schéma Zod **strict** sinon **400** ; messages génériques ; **toutes les réponses des deux routes portent `Cache-Control: no-store`**.
  - Schémas : `request` = `{ email: string ≤ 254 }` ; `verify` = `{ email: string ≤ 254, code: /^\d{6}$/ }` ; aucune clé en plus.
  - Envoi : `sendOtpEmail(to, code, { apiKey, from, fetch? })` — `fetch` direct vers `POST https://api.resend.com/emails` (doc officielle : https://resend.com/docs/api-reference/emails/send-email), `Authorization: Bearer`, JSON `{ from, to: [adresse normalisée], subject, text }`, délai de 10 s, **aucune nouvelle tentative** ; le destinataire est **toujours l'adresse normalisée** ; échec → `OtpEmailError` à message fixe, avec le seul statut HTTP. `buildOtpEmail(code)` : texte seul, aucun lien, le code n'est jamais dans l'objet.
  - Document `otp/{subjectKey}` : `{ codeHash: string; expiresAt: Date; attempts: number; createdAt: Date }` avec `codeHash = otpCodeHash(subjectKey, code, PII_PEPPER) = hmacHex(PII_PEPPER, "otp:v1:" + subjectKey + ":" + code)` (séparation des domaines ; aucune adresse en clair). `OTP_TTL_MS` = 10 min, `OTP_MAX_ATTEMPTS` = 5. Détail dans `docs/firestore-model.md`.
  - `type OtpDeps = { pepper; limitStore: LimitStore; sendOtpEmail(to, code): Promise<void>; schedule(task: () => Promise<void>): void }` (`schedule` = `after` en production, collecteur en test).
  - `requestOtp(rawEmail: string, ip: string, now: Date, deps: OtpDeps): Promise<{ outcome: "accepted" } | { outcome: "rate_limited"; retryAfterS: number }>` — **même résultat dans tous les cas** ; n'envoie que si l'e-mail est un invité `@novetude.com` **actif** et que les limites le permettent ; un nouveau code remplace l'ancien (`set`, essais remis à 0).
  - Dans `after()` : invité non éligible → `otp.requested { outcome: "not_eligible" }` (sans sujet) ; envoi → `otp.requested { subject, outcome: "sent" }` ; toute erreur → `otp.request.failed { stage: "lookup" | "store" | "send", subject, httpStatus? }`, jamais le message d'erreur, rien ne remonte à l'utilisateur.
  - Audit en **meilleur effort** (demande et vérification) : si l'écriture du journal échoue, `console.error("Échec d'écriture du journal d'audit.", événement, étape)` — texte fixe, nom de l'événement et étape uniquement, jamais l'objet d'erreur.
  - **Ordre des contrôles de `request`** : `otpRequestIp`, puis `otpRequestEmail`, puis `otpRequestEmailDaily`, avec **court-circuit dès le premier refus** (une limite refusée n'appelle pas les suivantes).
  - **Temps de réponse indépendant de l'existence de l'invité** : avant la réponse HTTP, seules les limites sont contrôlées (travail identique pour toute adresse) ; la recherche de l'invité, la création du code et l'envoi Resend sont faits **après la réponse**, avec `after()` de `next/server` (Next 16.4.6 : `node_modules/next/server.d.ts:21`, signature `after<T>(task: AfterTask<T>): void` dans `node_modules/next/dist/server/after/after.d.ts` ; doc livrée `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md` : stable depuis 15.1.0, utilisable dans les Route Handlers, exécuté dans la limite du `maxDuration` de la route).
  - **`maxDuration`** de la route `request` : `export const maxDuration = 30` (secondes). Pire cas : 3 limites × 2 requêtes Upstash × 2 s = 12 s avant la réponse, puis Firestore et Resend (10 s) dans `after`. Que le plan Vercel Hobby accepte cette valeur reste à vérifier en T9.
  - `verifyOtp` contrôle **`otpVerifyIp` puis `otpVerifyEmailDaily`** (court-circuit) **avant toute lecture du code** ; un refus → `rate_limited`, sans lecture ni écriture Firestore.
  - `verifyOtp(rawEmail: string, code: string, ip: string, now: Date, deps: { pepper; limitStore }): Promise<{ ok: true; token: string; expiresAt: Date } | { ok: false; reason: "rate_limited"; retryAfterS: number } | { ok: false; reason: "invalid" } | { ok: false; reason: "session_error" }>` :
    - code mal formé ou adresse invalide → `invalid` (`otp.verify.failed { reason: "malformed" }`) ; hors domaine → `invalid` (`reason: "not_eligible"`), sans lecture du code ;
    - **transaction** (verrou pessimiste sur `otp` et `guests`, `firestore.d.ts:695`) : code absent ou document mal formé → échec ; expiré → suppression ; invité relu dans `guests` absent ou non `active` → suppression ; comparaison `safeEqualHex` des empreintes ; mauvais code → `attempts + 1`, au 5e échec suppression + `otp.locked { subject }` ; bon code → suppression ; échecs audités `otp.verify.failed { subject, reason }` ;
    - session invité **90 jours absolus** (`createSession`) créée **après** la transaction : une seule transaction consomme le code, donc une seule session ; succès → `otp.verify.success { subject }` ;
    - `createSession` en échec après un bon code → `session_error` et `otp.verify.failed { subject, reason: "session_error" }` (le code est consommé : l'invité en redemande un).
  - Réponses de `request` : `200 { message: "Si cette adresse est autorisée, un code vient d'être envoyé." }` pour toute adresse ; **`429` + `Retry-After` pour toute limite refusée** (les compteurs par adresse comptent toute adresse, le 429 ne révèle donc rien) ; erreur inattendue → `500 { message: "Une erreur est survenue." }`.
  - Réponses de `verify` : `200 { message: "Connexion réussie." }` + cookie `(await cookies()).set(SESSION_COOKIE, token, sessionCookieAttributes(expiresAt, now))` (doc livrée `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/cookies.md` : `.set` permis dans un Route Handler) ; `401 { message: "Code invalide ou expiré." }` ; `429` + `Retry-After` ; `session_error` ou erreur inattendue → `500 { message: "Une erreur est survenue. Demandez un nouveau code." }`.
  - E-mail (Resend, **texte seul**, expéditeur `RESEND_FROM`) — objet : `Votre code de connexion — Médéré Marketing Hub` (sans le code) ; corps : `Votre code : <code>. Il est valable 10 minutes et ne peut servir qu'une fois. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.` puis la signature `Médéré Marketing Hub` ; aucun lien.

- [ ] Tests : réponse identique (résultat, une tâche planifiée, aucune lecture Firestore ni envoi avant la réponse) pour un invité actif, révoqué, inconnu, hors domaine, invalide ; envoi à l'adresse normalisée ; code jamais en clair en base ; nouveau code → l'ancien refusé ; ordre et court-circuit des limites, panne du store ; erreurs `lookup`, `store`, `send` journalisées sans remonter ; audit en échec → `console.error` sans `@`, adresse ni code ; code valide à 9 min 59 s, refusé à 10 min ; code réutilisé → refusé ; 4 échecs puis bon code → accepté ; 5 mauvais codes → verrouillé, le bon code ensuite refusé ; invité révoqué entre les deux étapes → refusé, aucune session ; **deux `verifyOtp` simultanés avec le bon code → une seule session créée** ; `createSession` en échec → `session_error` audité ; aucune adresse ni code dans le journal ; routes : 403, 415, 413, 400 (clé en plus, email > 254, code mal formé), 200, 401, 429 + `Retry-After`, 500, `Cache-Control: no-store` partout, cookie posé seulement au succès ; `same-origin` (égal, absent, autre origine, même hôte autre schéma, `"null"`) ; `send-otp` (requête, aucun nouvel essai, erreurs sans PII).
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): connexion invité Novétude par code e-mail`

## Tâche 10 — Connexion équipe Google

**Fichiers :** `package.json` et `package-lock.json` (`firebase` → `devDependencies` ; `google-auth-library` **11.3.4 exacte** en dépendance directe ; `npm audit --omit=dev` mesuré avant et après), `src/lib/security/env.ts` (`GOOGLE_CLIENT_ID`), `src/lib/firestore/collections.ts` (`login_nonces`), `src/lib/audit/best-effort.ts` (audit en meilleur effort, extrait de `otp.ts` et partagé avec cette route), `src/lib/auth/google-token.ts`, `src/lib/auth/login-nonce.ts`, `src/lib/auth/google.ts`, `src/lib/auth/google-sign-in-flow.ts` (module pur du bouton), `src/lib/http/json-request.ts` (paramètre `maxBytes`), `src/app/api/auth/google/nonce/route.ts`, `src/app/api/auth/google/route.ts`, `src/app/connexion/page.tsx`, `src/app/connexion/page.module.css`, `src/app/connexion/google-sign-in.tsx`, tests associés (dont `test/lib/auth/google.emulator.test.ts`).

**Pourquoi Google Identity Services et pas Firebase Auth côté client** : le SDK client `firebase` amenait en production `@grpc/grpc-js` 1.9.16 (avis GHSA-m9gg-hp2v-232j et GHSA-f596-whhp-79r4) ; `signInWithRedirect` ne fonctionne plus avec le cloisonnement du stockage tiers quand `authDomain` (firebaseapp.com) diffère du domaine de l'app ; Firebase Auth stockait une copie des adresses ; le jeton Firebase ne porte ni nonce ni claim `hd`.

**Interfaces :**
- Tout `subjectKey` (document `members`, session équipe) est calculé **uniquement** par `subjectKeyFor(rawEmail, PII_PEPPER)` (T3).
- Tout appel à `appendAuditLog` ne reçoit que des empreintes (`subjectKeyFor` / `hashPii`) ou des valeurs non personnelles ; la garde anti-PII est un filet, pas la protection principale.
- Tout résultat `checkLimit("googleLoginIp", …)` avec `degraded: true` est journalisé : `appendAuditLog("ratelimit.degraded", { limit: "googleLoginIp" }, now)`, sans autre donnée.
- Produit :
  - Document `members/{hashPii(email)}` : `{ email: string; role: Exclude<Role, "guest">; active: boolean; updatedBy: string; updatedAt: Date }`.
  - `GOOGLE_CLIENT_ID` (`env.ts`) : obligatoire, suffixe `.apps.googleusercontent.com` (format montré par la doc officielle : « `1234567890-abc123def456.apps.googleusercontent.com` », https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid). Client « production » sur Vercel, client « développement » dans `.env.local`.
  - `google-token.ts` : `type GoogleIdentity = { email?: string; emailVerified?: boolean; hostedDomain?: string; nonce?: string; issuedAt?: number }` ; `class GoogleTokenError` et `class GoogleTokenUnavailableError` (messages fixes) ; `createGoogleIdTokenVerifier(clientId: string, client?: OAuth2Client): (idToken: string) => Promise<GoogleIdentity>` :
    - **client `OAuth2Client` partagé au niveau du module** (`createSharedGoogleClient()`) : `transporterOptions: { timeout: 5000 }`, `issuers` **exactement** `["accounts.google.com", "https://accounts.google.com"]` (la liste par défaut de la bibliothèque ajoute `googleapis.com`) ; le cache des certificats (max-age) survit d'une requête à l'autre ;
    - deux temps, comme `verifyIdTokenAsync` (`oauth2client.js:536-542`) : certificats (`getFederatedSignonCertsAsync`, **délai global de 8 s**, la bibliothèque relançant jusqu'à 3 fois) → sinon `GoogleTokenUnavailableError` ; puis `verifySignedJwtWithCertsAsync(jeton, certificats, clientId, émetteurs)` : signature, `exp`, `iat` (tolérance de 300 s, 24 h au plus), émetteur, audience → sinon `GoogleTokenError` ;
    - **toute erreur de la bibliothèque est remplacée** par l'une de ces deux erreurs : ses messages peuvent contenir tout le jeton ou sa charge utile, adresse comprise (« No expiration time in token: » + JSON.stringify(payload), « Invalid token signature: » + jwt).
  - `login-nonce.ts` : `LOGIN_NONCE_COOKIE = "__Host-mh_gnonce"` ; `createLoginNonce(): { nonce; cookie: { httpOnly: true; secure: true; sameSite: "strict"; path: "/"; maxAge: 600 } }` (32 octets aléatoires, base64url) ; `nonceMatches(expected, actual): boolean` (temps constant, `false` si l'un manque). Le lien cookie / nonce protège du **CSRF de connexion** ; l'**usage unique** est assuré côté serveur par `verifyTeamLogin` (voir ci-dessous), pas par la suppression du cookie, qui ne vaut que pour un navigateur.
  - `verifyTeamLogin(idToken: string, expectedNonce: string | undefined, deps: { verifyIdToken(idToken: string): Promise<GoogleIdentity>; pepper: string; now: Date }): Promise<{ ok: true; subjectKey: string } | { ok: false; reason: "invalid_token" | "google_unavailable" | "nonce" | "unverified" | "domain" } | { ok: false; reason: "not_member" | "inactive"; subjectKey: string }>` — dans l'ordre :
    1. jeton valide (`GoogleTokenUnavailableError` → `google_unavailable`, toute autre erreur → `invalid_token`) ;
    2. nonce du jeton égal à celui du cookie → sinon `nonce` ;
    3. **jeton frais** : `iat` présent et de moins de 10 min (`iat < now − 10 min` → `nonce`) ;
    4. `email_verified === true` → sinon `unverified` ;
    5. **`hd === "medere.fr"` ET `isTeamEmail(email)`** → sinon `domain` ;
    6. **consommation du nonce côté serveur** : `login_nonces/{sha256Hex(nonce)}.create({ expiresAt: now + 2 h })` ; `create` échoue si le document existe (`ALREADY_EXISTS`) → `nonce` (usage unique, y compris pour deux requêtes simultanées) ; **toute autre erreur Firestore est propagée** (500 par la route). Un compte hors domaine, non vérifié ou un jeton périmé ne provoque donc **aucune écriture** ; un membre absent consomme le nonce ;
    7. `members/{subjectKeyFor(email)}` présent → sinon `not_member` ; `active === true` et rôle `admin` | `editor` | `viewer` → sinon `inactive` (**un rôle invalide ou absent vaut `inactive`**). Pour ces deux refus, l'**empreinte** `subjectKey` est rendue pour l'audit.

    Le rôle n'est **pas** recopié dans la session : il est relu à chaque requête (T6, T11).
  - Document `login_nonces/{sha256Hex(nonce)}` : `{ expiresAt: Timestamp }` (aucun nonce en clair, aucune adresse) ; 2 h couvrent la vie d'un ID token Google (1 h + 300 s de tolérance) ; politique TTL en T14.
  - `GET /api/auth/google/nonce(request)` : `Sec-Fetch-Site` présent et différent de `same-origin` → `403` générique, aucun cookie ; sinon pose le cookie de nonce et renvoie `{ nonce }`, `Cache-Control: no-store` (un Server Component ne peut pas poser de cookie).
  - Route `POST /api/auth/google` (`maxDuration = 30` : limite 2 × 2 s, certificats 8 s au plus, Firestore, marge), dans l'ordre :
    1. `assertSameOrigin` → 403 ;
    2. `readJsonBody(request, schema, { maxBytes: 4096 })`, schéma strict `{ credential: string ≤ 4096 }` → 415 / 413 / 400 ;
    3. `checkLimit("googleLoginIp", clientIp(headers), now, …)` **avant toute vérification du jeton** (un jeton invalide consomme donc la limite ; condition nécessaire à la recette de l'en-tête forgé en T14) → 429 + `Retry-After` ; panne du store → passage (T8) ;
    4. lecture puis suppression du cookie de nonce, **à partir de cette étape** (une requête refusée avant, par l'origine, le corps ou la limite, ne le supprime pas : aucune session ne peut naître sans passer par ici) ; suppression d'un cookie `__Host-` par `set(…, "", { mêmes attributs, maxAge: 0 })` ;
    5. `verifyTeamLogin(credential, nonce du cookie, { verifyIdToken, pepper, now })` ;
    6. succès → `createSession({ subjectType: "member", subjectKey }, now)` (30 jours glissants), cookie `SESSION_COOKIE` (`sessionCookieAttributes`), `200 { message: "Connexion réussie." }` ;
    7. tout refus → **`403 { message: "Accès refusé." }` identique quelle que soit la raison** ; `google_unavailable` → **`503 { message: "Service momentanément indisponible." }`** ; erreur inattendue (dont une erreur Firestore à la consommation du nonce) → `500 { message: "Une erreur est survenue." }` ; `Cache-Control: no-store` sur toutes les réponses.
  - Audits (meilleur effort via `appendAuditLogBestEffort` de `src/lib/audit/best-effort.ts`, filet `console.error` à texte fixe comme en T9) : `login.google.success { subject }` ; `login.google.refused { reason }` (y compris `reason: "google_unavailable"`), avec `subject` (empreinte) **uniquement** pour `not_member` et `inactive` ; `ratelimit.degraded { limit: "googleLoginIp" }`. Jamais de jeton ni d'adresse.
  - **Page `/connexion` définitive** (T10 y pose le bouton Google ; T11 y ajoute le formulaire invité sans réécriture ; S4 l'habille avec les variables de style partagées) :
    - `page.tsx` (Server Component) : métadonnées (titre, `robots: noindex`) ; lit `GOOGLE_CLIENT_ID` et le passe au bouton ; `<main aria-labelledby="titre-connexion">` avec `<h1 id="titre-connexion">`, une `<section aria-labelledby="titre-equipe">` (`<h2>Équipe Médéré</h2>`, aide, bouton) et une `<section aria-labelledby="titre-invite">` réservée à T11 ; `<noscript>` expliquant que la connexion Google exige JavaScript ;
    - `page.module.css` : classes neutres, sans couleur codée en dur, pour les variables partagées de S4 ;
    - `google-sign-in.tsx` (`"use client"`) : charge `https://accounts.google.com/gsi/client` (`next/script`, nonce CSP en T13), appelle `google.accounts.id.initialize({ client_id, nonce, callback, ux_mode: "popup", auto_select: false, use_fedcm_for_button: true, button_auto_select: false })` puis `renderButton` (`locale: "fr"`, `text: "signin_with"`) ; **aucune logique propre** ; zone `role="status" aria-live="polite"` (attente) et zone `role="alert"` (erreur) ;
    - `google-sign-in-flow.ts` (module pur, sans `server-only`, testé à 100 %) : `fetchLoginNonce(deps)` et `submitGoogleCredential(credential, deps) → { status: "success" } | { status: "refused" | "rate_limited" | "error"; message }` (messages génériques en français, navigation vers `/` au succès) ; types minimaux de `google.accounts.id` déclarés localement (aucun paquet `@types`). Pas de jsdom.

- [ ] Tests (rouges d'abord) :
  - **vérificateur réel** (`google-token`) avec de **vrais jetons RS256** signés dans le test par une clé RSA générée (`node:crypto`), sans réseau : vrai `OAuth2Client` dont seule la méthode publique `getFederatedSignonCertsAsync()` (`oauth2client.d.ts:575`) est remplacée pour fournir la clé publique sous un `kid` de test ; cas : jeton valide ; expiré ; émis dans le futur ; plus de 24 h ; mauvaise audience ; mauvais émetteur ; **`iss: "googleapis.com"` correctement signé** ; signature altérée ; **`alg: "none"`** ; **signé par une autre clé avec le même `kid`** ; `kid` inconnu → `GoogleTokenError` sans `@` ni adresse ; `hd`, `nonce` et `iat` restitués ; panne ou absence de réponse des certificats → `GoogleTokenUnavailableError` ; client partagé (délai de 5 s, émetteurs exacts) et **un seul appel de certificats pour deux vérifications** ;
  - `verifyTeamLogin` (émulateur, membres créés dans l'émulateur, adresses fictives) : chaque raison de refus (jeton invalide, certificats indisponibles, nonce absent ou différent, `iat` absent ou de plus de 10 min, `email_verified` faux ou absent, `hd` absent ou différent, autre domaine, membre absent, inactif, rôle invalide) et aucune session ; membre actif → `ok` ; **même jeton rejoué → `ok` puis `nonce`** ; **deux appels simultanés → un seul `ok`** ; refus avant l'étape 6 → aucun document `login_nonces` ; document = `{ expiresAt }` seulement ; erreur Firestore autre que « existe déjà » → exception ;
  - routes : **limite vérifiée avant le jeton** (limite refusée → vérificateur jamais appelé) ; **même 403 et même corps pour toutes les raisons de refus** ; `google_unavailable` → 503 ; 403 origine, 415, 413 (4 Ko), 400 ; 429 + `Retry-After` ; panne du store → passage et audit `degraded` ; cookie de session seulement au succès ; cookie de nonce supprimé dès l'étape 4 ; 500 générique ; `no-store` partout ; `maxDuration = 30` ; route du nonce (`Sec-Fetch-Site` absent ou `same-origin` → cookie ; `cross-site`, `same-site`, `none` → 403 sans cookie) ;
  - journal : aucun jeton, aucune adresse ni `@` dans `audit_log` ni dans `console.error` ; `subject` seulement pour `not_member` / `inactive` ;
  - module pur du bouton : nonce récupéré ou en échec, chaque réponse (200, 403, 429, 500, réseau) traduite en message générique ;
  - `env` : `GOOGLE_CLIENT_ID` obligatoire et suffixe contrôlé.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): connexion équipe Médéré via Google et liste blanche`

## Tâche 11 — Gardes d'accès, CSRF, déconnexion, page de connexion

**Fichiers :** `src/lib/auth/access.ts` (émulateur), `src/lib/auth/require.ts`, `src/lib/security/client-ip-signal.ts`, `src/lib/audit/log.ts` (`request.ip_unknown`), `src/lib/auth/session.ts` (plafond absolu, voir T6), `src/lib/auth/otp.ts` (`absoluteExpiresAt`), `src/lib/auth/guest-sign-in-flow.ts` (module pur), `src/app/api/auth/logout/route.ts`, routes OTP et Google (`clientIpFor`, cookie à l'échéance absolue), `src/app/connexion/page.tsx` et `guest-sign-in.tsx` (formulaire invité ajouté sans réécriture), `src/app/(app)/layout.tsx`, `src/app/(app)/page.tsx` (remplace `src/app/page.tsx`), tests.

**Mécanisme de garde (doc Next 16.4.6 installée, `node_modules/next/dist/docs/01-app/`)** :
- **Pas de proxy en T11.** Le proxy tourne en Node.js (`03-api-reference/03-file-conventions/proxy.md:257`) mais « should not be used as a full session management or authorization solution » (`01-getting-started/16-proxy.md:31`) et doit éviter les lectures en base (`02-guides/authentication.md:1033`). Un proxy arrive en T13 pour le nonce CSP ; un éventuel contrôle optimiste (présence du cookie) n'y sera qu'un confort.
- **La garde réelle est appelée dans chaque page, layout et Route Handler protégés.** Un layout seul ne suffit pas : il ne se ré-exécute pas à la navigation et « does not stop them from running or from appearing in the RSC Payload » (`authentication.md:1358-1362`).
- **Aucune Server Action en S1.** Le contrôle CSRF natif des Server Actions ne compare que l'hôte, et « A request that carries no `Origin` header at all is allowed through with a warning rather than rejected » (`05-config/01-next-config-js/serverActions.md:13`). Toute Server Action future appelle donc `assertSameOrigin` et la garde **à l'intérieur** de l'action (règle inscrite dans `CLAUDE.md`).

**Interfaces :**
- `access.ts` :
  - `resolveIdentity(token: string | undefined, now: Date): Promise<{ ok: true; session; role; email } | { ok: false; reason: "no_session" | "inactive" | "error" }>` — `getSession` (T6 : expiration, plafond de 90 jours, `lastSeenAt` au plus une fois par 24 h), puis **relecture du rôle à chaque requête** : membre → `members/{subjectKey}` avec `active === true`, rôle `admin` | `editor` | `viewer` et adresse ; invité → `guests/{subjectKey}` avec `status === "active"` et adresse, rôle `guest`. Sujet désactivé, supprimé, de rôle invalide ou révoqué → **`revokeAllForSubject`** dès ce premier refus, puis `inactive`. **Toute erreur Firestore → `error`** (refus, jamais d'ouverture ; `console.error` à texte fixe).
  - `resolveAccess(identity, action)` — applique `can(role, action)`, sinon `forbidden`.
  - `endSession(token, now): Promise<string | null>` — révoque la session du jeton s'il en existe une valide ; rend son sujet (pour l'audit).
- `require.ts` :
  - `requireSession(action: Action = "read"): Promise<{ session; role; email }>` — pages et layouts ; `no_session` | `inactive` | `error` → `redirect("/connexion")` ; `forbidden` → `notFound()` (`forbidden()` est expérimental). Jamais d'erreur 500.
  - **Mémorisation pour une seule requête** : `React.cache`, clé = le jeton seul (une chaîne) ; le layout et la page partagent une seule résolution. `React.cache` est « scoped to the current request only. Each request gets its own memoization scope with no sharing between requests » (`01-getting-started/06-fetching-data.md:604`) ; dans React 19.3.0, le cache vit dans le dispatcher de la requête de rendu (`react/cjs/react.react-server.development.js:599-605`) et ne mémorise rien hors rendu.
  - `getOptionalSession(): Promise<{ session; role; email } | null>` — page `/connexion` (déjà connecté → `/`).
  - `requireApiSession(action: Action): Promise<{ session; role; email } | Response>` — Route Handlers (après `assertSameOrigin` pour une méthode autre que GET) ; pas de mémorisation (un Route Handler n'est pas un rendu React, `authentication.md:1181`) ; `401 { message: "Authentification requise." }` ou `403 { message: "Accès refusé." }`, `no-store`.
- **Matrice des droits** : `can(role, action)` (T4), appliquée uniquement dans `resolveAccess`. Actions utilisées en S1 : `read` (accueil), `manageAccess` (T12). Un invité n'a que `read` : toute action d'écriture lui est refusée (403 ou `notFound`).
- **Cookie de session** : posé une seule fois à la connexion, avec un `Max-Age` égal à l'échéance absolue (T6) ; jamais reposé.
- `assertSameOrigin(headers: Headers, appOrigin: string): Response | null` (livré en T9) — sur **toute** méthode autre que GET : `Origin` absent ou différent de `APP_ORIGIN` → `403`.
- **IP « unknown »** : `clientIpFor(headers, route, now)` (`client-ip-signal.ts`) remplace `clientIp` dans les routes de demande de code, de vérification et de connexion Google ; quand `VERCEL_ENV` est défini et que l'IP vaut `"unknown"` → `console.error("IP client absente sur Vercel.", route)` et audit **`request.ip_unknown { route }`** en meilleur effort ; **jamais la valeur d'un en-tête**.
- **`POST /api/auth/logout`** (formulaire HTML, sans JavaScript) : `assertSameOrigin` → 403 ; cookie effacé **dans tous les cas** (mêmes attributs, `maxAge: 0`) ; `endSession` ; audit `logout { subject }` si une session existait ; **`303` vers `/connexion`**, `no-store` ; erreur de révocation → cookie effacé quand même, `console.error` à texte fixe, 303. Membre et invité : même déroulé.
- **`/connexion`** : déjà connecté → `redirect("/")` ; section « Invité Novétude » (`aria-labelledby="titre-invite"`) : `guest-sign-in.tsx` (adresse `type="email"` `autocomplete="email"`, puis code `inputmode="numeric"` `autocomplete="one-time-code"`, focus sur le code, bouton « Changer d'adresse », zones `role="status"` et `role="alert"`) ; logique dans `guest-sign-in-flow.ts` (module pur, 100 %) : `requestGuestCode`, `verifyGuestCode` (code contrôlé avant envoi), messages génériques, navigation vers `/` au succès.
- **`(app)/page.tsx`** (accueil provisoire, aucune donnée métier) : « Connecté en tant que <adresse> — rôle <rôle> » ; membre : « Session valable au plus tard jusqu'au <échéance absolue> » ; invité : « Accès invité valable jusqu'au <échéance> » ; formulaire « Se déconnecter » ; `noindex`, dynamique. `(app)/layout.tsx` appelle aussi la garde.

- [ ] Tests (rouges d'abord) : plafond absolu (T6) ; Max-Age du cookie = échéance absolue (routes Google et OTP) ; `access` sur l'émulateur : sans cookie, cookie mal formé ou inconnu, session expirée, au-delà de 90 jours → `no_session` ; membre désactivé, de rôle invalide, sans adresse ou supprimé entre deux requêtes, invité révoqué ou supprimé → `inactive` et **toutes** les sessions du sujet révoquées ; rétrogradation prise en compte ; **erreur Firestore → refus** ; matrice (invité sur une action d'écriture → `forbidden`) ; `endSession` puis **réutilisation du cookie → refus** ; `require` : redirection, `notFound`, 401, 403, **deux appels dans la même requête → une seule résolution**, requête suivante ou autre jeton → nouvelle résolution ; déconnexion : **POST sans `Origin` → 403**, autre origine, `null`, membre et invité, sans cookie, panne ; `clientIpFor` et son câblage dans les trois routes ; module pur du formulaire invité.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): gardes d'accès serveur, protection CSRF et déconnexion`

## Tâche 12 — Gestion des accès (admin)

**Fichiers :** `src/lib/admin/access.ts` (émulateur), `src/lib/admin/http.ts`, `src/lib/admin/admin-flow.ts` (module pur), `src/app/api/admin/members/route.ts`, `src/app/api/admin/guests/route.ts`, `src/app/(app)/admin/acces/page.tsx`, `access-admin.tsx` et `page.module.css`, `src/app/(app)/page.tsx` (lien « Gérer les accès » pour l'admin), `src/lib/audit/log.ts` (événements), tests.

**Interfaces (produit)** — `src/lib/admin/access.ts`, toutes avec `ctx = { actor, now, pepper }` (`actor` = empreinte de l'admin connecté) et un résultat `{ ok: true } | { ok: false; reason: "invalid_email" | "exists" | "not_found" | "self" | "last_admin" | "not_inactive" }` :
- Membres (`@medere.fr` uniquement, adresse normalisée et domaine imposés côté serveur) : `addMember(email, role, ctx)` ; `setMemberRole(subjectKey, role, ctx)` ; `setMemberActive(subjectKey, active, ctx)` ; `deleteMember(subjectKey, ctx)`. Un admin peut nommer un autre admin.
- Invités (`@novetude.com` uniquement) : `inviteGuest(email, ctx)` (formulaire d'ajout ; un invité révoqué ré-invité repasse `active`) ; `reinviteGuest(subjectKey, ctx)` (bouton « Réinviter », par empreinte) ; `revokeGuest(subjectKey, ctx)` ; `deleteGuest(subjectKey, ctx)`.
- Commun : `revokeSubjectSessions(kind, subjectKey, ctx)` — **ferme toutes les sessions sans désactiver** (ordinateur perdu) ; `listAccess(now)` — membres, invités, sessions actives et dernière activité par personne.
- **Garde-fous** :
  - l'admin ne peut ni se désactiver, ni changer son propre rôle, ni se supprimer (`self`) ;
  - le **dernier admin actif** ne peut être ni rétrogradé ni désactivé (`last_admin`) : contrôle **en transaction** (lecture de la cible et de `members where role == "admin" && active == true`, verrou pessimiste), deux rétrogradations ou désactivations croisées simultanées sont sérialisées ;
  - désactivation d'un membre ou révocation d'un invité → `revokeAllForSubject` dans le même appel (révocation : code OTP en cours supprimé aussi) ;
  - **invariant** : une session antérieure à un passage à l'état actif ne redevient jamais valide, sauf échec de la purge finale, tracé `revocationFailed` (connexion en course, révocation en échec, sujet supprimé puis ré-ajouté avec la même empreinte). Chaque passage à l'état actif (`addMember`, `setMemberActive(true)`, `inviteGuest`, `reinviteGuest`) suit l'ordre **purge, activation, purge**, sans créer de session : (1) `purgeBefore` — seulement sur un sujet à créer (`addMember`, `inviteGuest` : adresse sans accès) ou existant et inactif / révoqué (`setMemberActive(true)`, `inviteGuest`, `reinviteGuest`) ; jamais sur un sujet actif, jamais sur une empreinte inconnue (`reinviteGuest`, `setMemberActive` → `not_found` sans effet) ; jamais purgé par un refus, **hors course entre deux admins**, tracée par `admin.refused { …, revokedSessions }` ; réactiver un membre déjà actif → `exists` ; en échec, rien n'est activé, événement `{ …, revocationFailed: true, applied: false }`, erreur relancée, nouvelle tentative possible ; (2) activation en transaction ; (3) `revokeTraced` — ferme la course avec une connexion en vol ; en échec, événement `{ …, revocationFailed: true }` (activation enregistrée, sessions antérieures déjà purgées à l'étape 1) ;
  - **suppression définitive** (droit à l'effacement, minimisation) **uniquement** d'un membre déjà inactif ou d'un invité déjà révoqué (sinon `not_inactive`) : sessions révoquées **avant** le document, puis document supprimé avec la précondition `lastUpdateTime` (sujet réactivé entre-temps → `not_inactive`, conservé), puis événement `*.deleted { actor, subject, revokedSessions }` **dès la suppression du document**, puis tout `otp` restant ; si la révocation échoue, rien n'est supprimé, aucun `*.deleted`, et l'erreur remonte ;
  - **traçabilité** : l'événement métier qui accompagne une révocation est écrit dans tous les cas (`try/finally`) — `revokedSessions: N` si elle réussit, `revocationFailed: true` sinon ; `revokeGuest` : sessions fermées mais nettoyage du code en échec → `{ revokedSessions: N, otpCleanupFailed: true }`, jamais `revocationFailed` — puis l'erreur est relancée (500 générique).
- **Stockage** : l'adresse reste en clair dans `members` et `guests` (seule PII ; l'écran doit afficher qui a accès, et `subjectKey` est un HMAC irréversible) ; identifiant = `subjectKeyFor(adresse)` ; traçabilité `createdBy` / `createdAt` / `updatedBy` / `updatedAt` (membres) et `addedBy` / `addedAt` / `updatedBy` / `updatedAt` (invités), `*By` = empreinte de l'admin. Après la liste, les actions désignent la cible par son `subjectKey`, jamais par son adresse : l'adresse ne circule que dans les formulaires d'ajout et d'invitation.
- **Index** : la requête des admins actifs (`role == "admin" && active == true`, `limit(2)`, sans `orderBy`) ne demande **pas d'index composite** : Firestore fusionne les index automatiques à champ unique pour les égalités simples (« Cloud Firestore can merge the indexes for simple equality filters to build the indexes needed for larger equality queries », https://firebase.google.com/docs/firestore/query-data/index-overview, sections « Queries supported by single-field indexes » et « Use index merging »). L'émulateur n'exige aucun index : vérification sur la base réelle en recette T14.
- **Liste bornée** à `LIST_LIMIT = 500` (membres, invités, sessions) ; une lecture de 501 détecte la troncature, **jamais silencieuse** : l'écran affiche un avertissement explicite.
- **Routes** (`fetch` JSON, pas de Server Action) : `POST /api/admin/members` — `{ action: "add", email, role }` | `{ action: "setRole", subjectKey, role }` | `{ action: "setActive", subjectKey, active }` | `{ action: "revokeSessions", subjectKey }` | `{ action: "delete", subjectKey }` ; `POST /api/admin/guests` — `{ action: "invite", email }` | `{ action: "reinvite", subjectKey }` | `{ action: "revoke", subjectKey }` | `{ action: "revokeSessions", subjectKey }` | `{ action: "delete", subjectKey }`. Ordre : `assertSameOrigin` → `requireApiSession("manageAccess")` → `readJsonBody` (union discriminée Zod stricte, `subjectKey` = 64 hexadécimaux, rôle `admin` | `editor` | `viewer`) → action. Réponses : `200` ; `400` (corps ou adresse refusée) ; `401` / `403` (garde) ; `404` ; `409` (`exists`, `self`, `last_admin`, `not_inactive`) ; `500` générique ; messages précis pour l'admin, sans détail technique ; `no-store`.
- **Pas de limite de débit** : routes réservées à une session admin relue en base à chaque requête ; inviter n'envoie aucun e-mail ; une dépendance à Upstash bloquerait ou ouvrirait l'administration en cas de panne, sans gain.
- **Audit** (meilleur effort, empreintes seulement, jamais d'adresse) : `member.added { actor, subject, role, revokedSessions | revocationFailed (+ applied: false) }`, `member.role_changed { actor, subject, role, previousRole }`, `member.deactivated`, `member.reactivated`, `guest.added`, `guest.reactivated`, `guest.revoked` et `sessions.revoked` (`{ actor, subject, revokedSessions | revocationFailed (+ applied: false), otpCleanupFailed? }`), `member.deleted` et `guest.deleted` (`{ actor, subject, revokedSessions }`), `admin.refused { actor, subject?, action, reason }`.
- **Écran** `/admin/acces` : `requireSession("manageAccess")` (autre rôle → `notFound()`), chaque route refaisant `requireApiSession("manageAccess")` ; `<main>` + `<h1>`, sections « Équipe Médéré » et « Invités Novétude » (tableaux avec `<caption>` et `<th scope>`, formulaires d'ajout et d'invitation, zones `role="status"` / `role="alert"`) ; ligne de l'admin connecté sans action ; **confirmation `<dialog>`** pour désactiver, révoquer, fermer les sessions et supprimer (focus sur « Annuler », retour au bouton d'origine) ; logique dans `admin-flow.ts` (100 %) ; aucune donnée métier.

- [ ] Tests (rouges d'abord) : domaine faux refusé (membre et invité) ; adresse normalisée ; doublon → `exists` ; changement de rôle ; **désactivation → toutes les sessions révoquées** ; réactivation sans session ; **auto-désactivation et auto-rétrogradation refusées** ; **dernier admin protégé, y compris deux rétrogradations, deux désactivations, ou une rétrogradation et une désactivation croisées simultanées (exactement un admin actif à la fin)** ; **session antérieure purgée à chaque passage à l'état actif** (réactivation, ré-invitation par adresse et par empreinte, suppression puis ré-ajout) ; **purge préalable en échec → rien d'activé, nouvelle tentative réussie, ancien jeton refusé** ; purge finale en échec → ancien jeton refusé quand même ; sujet actif jamais purgé par un ajout, une invitation, une ré-invitation ou une réactivation refusés (`exists`) ; aucune purge sur une empreinte inconnue (`not_found` de chaque fonction) ; course entre deux admins → `admin.refused { revokedSessions }` ; nettoyage du code en échec → `otpCleanupFailed` (révocation) ou `guest.deleted` déjà écrit (suppression) ; suppression : révocation avant le document, réactivation concurrente → `not_inactive` ; **révocation en échec → événement écrit avec `revocationFailed`, erreur relancée** ; fermeture des sessions sans désactivation ; suppression refusée si actif, acceptée si inactif ou révoqué (document et code supprimés) ; **invité révoqué → sa requête suivante est refusée** ; ré-invitation ; liste et **troncature signalée** ; **aucun e-mail dans l'audit** ; routes : **POST sans `Origin` → 403**, **non-admin, invité ou sans session → refus de la garde sur chaque route**, 415, 413, 400, chaque action, chaque refus, 500 ; page : garde avant toute lecture, avertissements de troncature, panne de lecture ; module pur.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(admin): gestion des membres, des invités et des sessions`

## Tâche 13 — En-têtes de sécurité, non-indexation, script d'amorçage

**Fichiers :** `next.config.ts`, `src/app/robots.ts`, `scripts/seed-admin.ts`, `tests/e2e/security.spec.ts`.

- [ ] En-têtes sur toutes les routes : `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, **`X-Robots-Tag: noindex, nofollow`**. Les scripts inline sont autorisés **par nonce**, sans `'unsafe-inline'` (mécanisme de nonce de la version Next installée).
- [ ] En-têtes **différents selon la page** (Google Identity Services, https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) :

  | En-tête | `/connexion` | Reste de l'app |
  |---|---|---|
  | `Referrer-Policy` | `strict-origin-when-cross-origin` (recommandé par Google : le chargement de `gsi/client` est une requête cross-origin) | `same-origin` (avec `no-referrer`, un POST de formulaire HTML, en mode navigate, envoie `Origin: null`, ce qui casserait la déconnexion ; `assertSameOrigin` reste strict) |
  | `Cross-Origin-Opener-Policy` | `same-origin-allow-popups` (popup classique hors Chrome ; sinon « blank pop-up window ») | `same-origin` |
  | `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), identity-credentials-get=(self "https://accounts.google.com")` | `camera=(), microphone=(), geolocation=(), identity-credentials-get=()` |
  | `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'nonce-{n}' https://accounts.google.com/gsi/client; style-src 'self' 'nonce-{n}' https://accounts.google.com/gsi/style; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; img-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` | la même **sans aucune origine Google** (`frame-src 'none'`, `connect-src 'self'`) |

  `identity-credentials-get` est la fonctionnalité utilisée par le bouton FedCM (https://developers.google.com/identity/gsi/web/guides/fedcm-migration, qui ne cite que l'attribut d'iframe `allow="identity-credentials-get"`) ; sur `/connexion`, la valeur `(self "https://accounts.google.com")` est nécessaire parce que le bouton est une iframe de `accounts.google.com` : un en-tête limité à `self` l'empêcherait d'utiliser FedCM, et l'attribut `allow` d'une iframe ne peut pas accorder plus que l'en-tête ; valeur à confirmer au premier essai (le bouton FedCM s'affiche sous Chrome, sans erreur « The 'identity-credentials-get' feature is not enabled in this document »).
  En développement local (`http://localhost:3000`), `Referrer-Policy: no-referrer-when-downgrade` est mentionné par Google pour les tests en http : à vérifier au premier essai, **jamais en production**.
- [ ] `robots.ts` : `Disallow: /` pour tous.
- [ ] `scripts/seed-admin.ts` : crée `members/{subjectKeyFor(adresse)}` pour l'adresse **reçue en argument**, rôle `admin`, idempotent ; **aucune adresse en dur** dans le script ; exécuté par Déthié (`.\node_modules\.bin\tsx scripts\seed-admin.ts <adresse>`).
- [ ] Test e2e (Playwright, build de production local) : `/` non connecté → `/connexion` ; tous les en-têtes ci-dessus présents ; sur **`/admin/acces`** (session admin), `Content-Security-Policy` contient `frame-ancestors 'none'` et `X-Frame-Options: DENY` (confirmations destructrices protégées du clickjacking) ; `/robots.txt` contient `Disallow: /` ; aucune erreur console sur `/connexion`.
- [ ] Test e2e (Playwright) de la déconnexion par formulaire HTML : connexion, clic sur « Se déconnecter » → `303` vers `/connexion`, puis `/` renvoie vers `/connexion` ; assertion de l'en-tête `Referrer-Policy` sur `/` (`same-origin`) et sur `/connexion` (`strict-origin-when-cross-origin`).
- [ ] Commit proposé : `feat(security): en-têtes stricts, non-indexation et amorçage de l'admin`

## Tâche 14 — Revue sécurité et mise en ligne de recette

- [ ] Lancer le subagent **`security-reviewer`** (modèle le plus capable) sur l'ensemble de la branche : auth, sessions, OTP, admin, env, en-têtes. Traiter chaque point critique ou important par un test qui échoue puis passe.
- [ ] Vérifier : `npm run lint ; npm run typecheck ; npm run test:coverage ; npm run test:rules ; npm run test:emulator ; npm run test:e2e` → tout passe, couverture 100 % sur `lib/security`, `lib/auth` et `lib/audit`.
- [ ] Vérifier que le client OAuth **production** n'a que l'origine `https://kpi-marketing.medere.fr` (aucun localhost), et que Vercel utilise bien ce client (le client développement reste réservé à `.env.local`).
- [ ] Déthié (console Firebase) : activer la **politique TTL Firestore** sur `sessions.expiresAt`, `otp.expiresAt` et `login_nonces.expiresAt`, pour purger les sessions et codes abandonnés.
- [ ] Déthié : variables d'environnement Vercel (production), déploiement, `seed-admin`, puis recette manuelle :
  - [ ] connexion Google avec `prenom.nom@medere.fr` → rôle admin ;
  - [ ] ajout d'un invité `@novetude.com` de test → code reçu depuis `notifications.medere.fr`, connexion OK ;
  - [ ] invité coupé → déconnecté au rafraîchissement suivant ;
  - [ ] `https://kpi-marketing.medere.fr/robots.txt` → `Disallow: /`.
  - [ ] requête des admins actifs sur la base réelle : avec deux admins actifs, rétrograder l'un depuis `/admin/acces` → succès ; puis tenter de rétrograder le dernier → refus « il doit rester au moins un administrateur actif » (et non une erreur 500 d'index manquant).
  - [ ] en-tête IP forgé : 31 tentatives de connexion Google en une heure sur la preview, chacune avec un `x-real-ip` **et** un `x-forwarded-for` différents forgés (curl) → la 31e est refusée (preuve que Vercel réécrit les en-têtes ; la documentation ne le garantit pas explicitement). **Si `x-real-ip` se révèle falsifiable**, `clientIp` passe sur la source garantie par Vercel (https://vercel.com/docs/headers/request-headers) **avant la mise en production**. **À faire depuis une autre connexion que celle du bureau** : la limite bloquerait sinon la connexion Google de toute l'équipe derrière la même IP pendant 1 à 2 h.
- [ ] Commit proposé : `docs: S1 socle sécurisé — revue sécurité et recette`

---

## Hors périmètre S1 (backlog)
`npm audit fix` sans `--force` (`gcp-metadata`, `google-gax`, dev uniquement), commit dédié. Synchronisations (S2) — dont l'appel de `keepAliveStore` (T8) par la synchronisation horaire GitHub Actions, pour qu'Upstash n'archive pas la base gratuite inactive —, rapprochement et agrégats (S3), écrans du dashboard et export PDF (S4), migration de l'ancien board (S5), rapport mensuel automatique, SEMrush.

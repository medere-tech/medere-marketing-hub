# Sprint 1 — Socle sécurisé (Médéré Marketing Hub)

> **Pour l'exécutant (Claude Code) :** tâches dans l'ordre, cases `- [ ]` à cocher. Chaque tâche : test qui échoue → code minimal → test qui passe → **message de commit proposé à Déthié** (Claude Code ne commite jamais).

**Goal :** une app Next.js déployable sur `kpi-marketing.medere.fr` où l'on se connecte (Google pour `@medere.fr`, code e-mail pour `@novetude.com`), avec sessions révocables, rôles, gestion des accès et journal d'audit. **Aucune donnée métier dans ce sprint** : la page d'accueil connectée affiche seulement « Connecté en tant que … (rôle) ».

**Architecture :** Next.js App Router, rendu serveur. Firestore accessible **uniquement** via l'Admin SDK côté serveur (règles client = tout refusé). Firebase Auth côté client sert **seulement** à prouver l'identité Google ; la session est la nôtre (jeton aléatoire en cookie `HttpOnly`, haché en base). Les contrôles d'accès vivent dans des fonctions serveur appelées par chaque layout et chaque route : ils ne dépendent pas du middleware.

**Stack :** Node 24 LTS, Next.js (version stable courante, App Router), TypeScript strict, `firebase` (client, Auth uniquement), `firebase-admin`, `zod`, `resend`, `@upstash/ratelimit` + `@upstash/redis`, `pino`, `vitest`, `@firebase/rules-unit-testing`, `playwright`, `husky` + `lint-staged`, ESLint + Prettier.

**Spec :** `docs/design.md` (§3, §5, §7). Méthode : `CLAUDE.md`.

## Contraintes globales

- Windows 11 / PowerShell : toute commande proposée est en PowerShell.
- `tsconfig` : `"strict": true`, `"noUncheckedIndexedAccess": true`. Pas de `any`, pas de `@ts-ignore`.
- Secrets uniquement dans `.env.local` (gitignoré) et variables Vercel. Aucun secret en `NEXT_PUBLIC_*` (seule la config publique Firebase Web l'est).
- Domaines : équipe **`medere.fr`**, invités **`novetude.com`** — constantes dans le code, pas en variable d'environnement.
- Sessions : invité **90 jours absolus** ; équipe **30 jours glissants**.
- Code invité : **6 chiffres, 10 minutes, usage unique, 5 essais, stocké haché**.
- Aucune PII en clair dans les logs ni dans `audit_log` (e-mails hachés HMAC + pepper).
- Hooks Husky : jamais `npm`/`npx` dans un hook ; binaires `node_modules/.bin` + bloc PATH Windows (BUG-001 de `medere-prospection`).
- Couverture : **100 % sur `src/lib/security/` et `src/lib/auth/`**, 80 %+ sur le reste de `src/lib/`.
- Toute erreur renvoyée au client est générique ; le détail est loggé côté serveur, jetons rédigés.
- Commits conventionnels en français, proposés par Claude Code, **exécutés par Déthié**, sans aucune mention de l'IA.

## Points de vigilance (non couverts naturellement par les tests de chaque tâche)

1. **E-mails piégés** : casse, espaces, `+alias`, domaine en sous-chaîne (`x@novetude.com.evil.io`, `x@sub.novetude.com`, `x@medere.fr@evil.io`) → refusés ou normalisés de façon sûre. *Test : tâche 4.*
2. **Course sur le code** : deux vérifications simultanées du même code → une seule session créée, compteur d'essais exact. *Test : tâche 9 (transaction Firestore).*
3. **Invité coupé pendant sa session** → sa requête suivante est refusée, sans attendre l'expiration. *Test : tâche 12.*
4. **Cookie absent, tronqué ou forgé** → redirection vers `/connexion`, jamais d'erreur 500. *Test : tâche 11.*
5. **Compte Google `@medere.fr` non vérifié, ou adresse absente de la liste blanche** → refus explicite, aucune session. *Test : tâche 10.*

## Prérequis (Déthié, avant la tâche 5)

- [ ] Projet Firebase **`medere-marketing-hub`** (nouveau, distinct de l'ancien board) ; Firestore en mode natif, région **`europe-west9` (Paris)**.
- [ ] Firebase Auth : fournisseur **Google** activé ; domaines autorisés `localhost` et `kpi-marketing.medere.fr`.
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
  - `createSession(input: { subjectType; subjectKey }, now: Date): Promise<{ token: string; expiresAt: Date }>` — document `sessions/{sha256Hex(token)}` ; **le jeton n'est jamais stocké** ; `subjectKey` doit être une empreinte hexadécimale de 64 caractères, sinon refus.
  - `getSession(token: string | undefined, now: Date): Promise<Session | null>` — absent ou mal formé (autre que 43 caractères base64url) → `null` sans lecture ; expiré (`now >= expiresAt`) → supprimé puis `null` ; `lastSeenAt` > 24 h → `lastSeenAt = now`, et pour un membre `expiresAt = now + 30 j` ; invité : `expiresAt` **jamais** modifié ; session révoquée pendant cette mise à jour → `null`. `tokenHash` est l'ID du document (non stocké en champ).
  - `revokeSession(tokenHash: string): Promise<void>` ; `revokeAllForSubject(subjectKey: string): Promise<number>` — supprime par lots de 500 (`.limit(500)`) jusqu'à un lot vide et rend le nombre supprimé ; si une suppression échoue, lève une erreur générique « révocation incomplète ».
  - `SESSION_COOKIE = "__Host-mh_session"` ; `sessionCookieAttributes(expiresAt: Date, now: Date)` → `{ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge }` (secondes, arrondi inférieur, jamais négatif, **jamais de `domain`**), au format de `cookies().set()` de Next.

- [ ] Tests : ID du document = sha256 du jeton et le jeton n'apparaît dans aucun champ ; aucun champ `role` ; invité à J+90 − 1 s valide, à J+90 expiré et supprimé ; membre vu à J+29 prolongé à J+59 ; invité vu à J+89 non prolongé, `lastSeenAt` mis à jour ; `revokeAllForSubject` supprime toutes ses sessions et rend leur nombre ; jeton `"abc"` → `null` ; cookie : `secure: true`, `path: "/"`, aucun `domain`.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): sessions serveur hachées et révocables`

## Tâche 7 — Journal d'audit sans PII

**Fichiers :** `src/lib/audit/log.ts`, `test/lib/audit/log.emulator.test.ts` (émulateur, fabrique `emulator-db`, comme la Tâche 6), `vitest.config.emulator.mts` (`log.ts` couvert à 100 %), `vitest.config.mts` (`log.ts` exclu de la couverture unitaire ; seuil 100 % sur `src/lib/audit`).

**Interfaces (produit) :**
- `AUDIT_EVENTS` (tableau constant) : `"login.google.success" | "login.google.refused" | "otp.requested" | "otp.verify.success" | "otp.verify.failed" | "otp.locked" | "logout" | "member.upserted" | "member.removed" | "guest.added" | "guest.revoked" | "session.revoked" | "ratelimit.degraded"` (ce dernier ajouté en T8 ; payload : `{ limit }` seulement) ; `type AuditEvent = (typeof AUDIT_EVENTS)[number]`. Un événement hors liste, à l'exécution → erreur, rien d'écrit.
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

**Fichiers :** `src/lib/auth/otp.ts`, `src/lib/email/send-otp.ts`, `src/app/api/auth/otp/request/route.ts`, `src/app/api/auth/otp/verify/route.ts`, `test/lib/auth/otp.test.ts` (émulateur, envoi d'e-mail simulé).

**Interfaces :**
- Consomme : T3, T4, T5, T6, T7, T8.
- Tout `subjectKey` (documents `guests` et `otp`, session invité) est calculé **uniquement** par `subjectKeyFor(rawEmail, PII_PEPPER)` (T3).
- Tout appel à `appendAuditLog` ne reçoit que des empreintes (`subjectKeyFor` / `hashPii`) ou des valeurs non personnelles ; la garde anti-PII est un filet, pas la protection principale.
- Tout résultat `checkLimit` avec `degraded: true` (`otpRequestIp`, `otpRequestEmail`, `otpRequestEmailDaily`, `otpVerifyIp`, `otpVerifyEmailDaily`) est journalisé : `appendAuditLog("ratelimit.degraded", { limit: <nom de la limite> }, now)`, sans autre donnée.
- Produit :
  - Document `guests/{hashPii(email)}` : `{ email: string; status: "active" | "revoked"; addedBy: string; addedAt: Date }`. Avec `members`, c'est la seule collection où un e-mail est stocké en clair, parce que l'admin en a besoin ; il n'est affiché que sur la page admin.
  - Envoi Resend avec un délai maximal de 10 s (AbortController) ; un échec d'envoi est loggé (clé rédigée) sans changer la réponse au client.
  - Document `otp/{hashPii(email)}` : `{ codeHash: string; expiresAt: Date; attempts: number }` avec `codeHash = hmacHex(PII_PEPPER, email + ":" + code)`.
  - `requestOtp(rawEmail: string, ip: string, now: Date, deps): Promise<void>` — **même résultat dans tous les cas** ; n'envoie que si l'e-mail est un invité `@novetude.com` **actif** et que les limites le permettent ; un nouveau code remplace l'ancien.
  - **Ordre des contrôles de `request`** : `otpRequestIp`, puis `otpRequestEmail`, puis `otpRequestEmailDaily`, avec **court-circuit dès le premier refus** (une limite refusée n'appelle pas les suivantes).
  - **Temps de réponse indépendant de l'existence de l'invité** : avant la réponse HTTP, seules les limites sont contrôlées (travail identique pour toute adresse) ; la recherche de l'invité, la création du code et l'envoi Resend sont faits **après la réponse**, avec `after()` de `next/server` (Next 16.4.6 : `node_modules/next/server.d.ts:21`, signature `after<T>(task: AfterTask<T>): void` dans `node_modules/next/dist/server/after/after.d.ts` ; doc livrée `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md` : stable depuis 15.1.0, utilisable dans les Route Handlers, exécuté dans la limite du `maxDuration` de la route).
  - **`maxDuration`** de la route `request` : `export const maxDuration = 30` (secondes). Pire cas : 3 limites × 2 requêtes Upstash × 2 s = 12 s avant la réponse, puis Firestore et Resend (10 s) dans `after`. Que le plan Vercel Hobby accepte cette valeur reste à vérifier en T9.
  - `verifyOtp` contrôle **`otpVerifyIp` puis `otpVerifyEmailDaily`** (court-circuit) **avant toute lecture du code** ; un refus → `{ ok: false }`, sans lecture ni écriture Firestore.
  - `verifyOtp(rawEmail: string, code: string, ip: string, now: Date): Promise<{ ok: true; token: string; expiresAt: Date } | { ok: false }>` — dans une **transaction** : code absent, expiré ou invité coupé → échec ; mauvais code → `attempts + 1`, au 5e échec suppression du code + `otp.locked` ; bon code → suppression du code + session invité 90 jours.
  - Réponse HTTP de `request` : toujours `200 { message: "Si cette adresse est autorisée, un code vient d'être envoyé." }` (ou `429` si limite IP).
  - E-mail (Resend, texte brut) — objet : `Votre code de connexion — Médéré Marketing Hub` ; corps : `Votre code : <code>. Il est valable 10 minutes et ne peut servir qu'une fois. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.`

- [ ] Tests : e-mail hors domaine, invité inconnu ou coupé → aucun envoi, même réponse ; code jamais en clair en base ; code valide à 9 min 59 s, refusé à 10 min ; code réutilisé → refusé ; 5 mauvais codes → verrouillé, le bon code ensuite refusé ; **deux `verifyOtp` simultanés avec le bon code → une seule session créée** ; succès → `otp.verify.success` audité sans PII.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): connexion invité Novétude par code e-mail`

## Tâche 10 — Connexion équipe Google

**Fichiers :** `src/lib/auth/google.ts`, `src/app/api/auth/google/route.ts`, `src/lib/firebase/client.ts`, `test/lib/auth/google.test.ts`.

**Interfaces :**
- Tout `subjectKey` (document `members`, session équipe) est calculé **uniquement** par `subjectKeyFor(rawEmail, PII_PEPPER)` (T3).
- Tout appel à `appendAuditLog` ne reçoit que des empreintes (`subjectKeyFor` / `hashPii`) ou des valeurs non personnelles ; la garde anti-PII est un filet, pas la protection principale.
- Tout résultat `checkLimit("googleLoginIp", …)` avec `degraded: true` est journalisé : `appendAuditLog("ratelimit.degraded", { limit: "googleLoginIp" }, now)`, sans autre donnée.
- Produit :
  - Document `members/{hashPii(email)}` : `{ email: string; role: Exclude<Role, "guest">; active: boolean; updatedBy: string; updatedAt: Date }`.
  - `verifyTeamLogin(idToken: string, deps: { verifyIdToken(t: string): Promise<{ email?: string; email_verified?: boolean }> }): Promise<{ ok: true; subjectKey: string } | { ok: false; reason: "invalid_token" | "unverified" | "domain" | "not_member" | "inactive" }>` — le membre doit être présent et actif dans `members` (rôle vérifié), mais **le rôle n'est pas recopié dans la session** : il est relu à chaque requête (T6, T11).
  - `checkLimit("googleLoginIp", clientIp(headers), now, …)` est appelé **avant** `verifyIdToken` (un jeton invalide consomme donc la limite ; condition nécessaire à la recette de l'en-tête forgé en T14).
  - Route `POST /api/auth/google` : corps `{ idToken }` (Zod) → session équipe 30 jours, cookie ; réponse d'échec générique `403 { message: "Accès refusé." }`, raison détaillée seulement dans l'audit.
  - `src/lib/firebase/client.ts` : `signInWithGoogle(): Promise<string>` (popup, renvoie l'ID token) puis **`signOut` Firebase immédiat** après l'échange.

- [ ] Tests (vérificateur simulé) : token invalide, e-mail non vérifié, domaine autre, adresse absente de `members`, membre inactif → refus avec la bonne raison et aucune session ; membre actif → session créée.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): connexion équipe Médéré via Google et liste blanche`

## Tâche 11 — Gardes d'accès, CSRF, déconnexion, page de connexion

**Fichiers :** `src/lib/auth/require.ts`, `src/lib/security/same-origin.ts`, `src/app/api/auth/logout/route.ts`, `src/app/connexion/page.tsx`, `src/app/(app)/layout.tsx`, `src/app/(app)/page.tsx`, tests.

**Interfaces :**
- `requireSession(action: Action = "read"): Promise<{ session: Session; role: Role }>` — pour Server Components. **Relit le rôle à chaque requête** (la session n'en stocke pas, T6) : membre → `members/{subjectKey}` actif ; invité → `guests/{subjectKey}` au statut `active`, rôle `guest`. Une rétrogradation ou une coupure prend donc effet à la requête suivante. Sans session, ou sujet absent, inactif ou coupé → `redirect("/connexion")` ; rôle insuffisant → `notFound()`.
- `requireApiSession(request: Request, action: Action): Promise<{ session: Session; role: Role } | Response>` — pour les routes, même relecture du rôle : `401` / `403` génériques.
- `requireSession` / `requireApiSession` **attrapent toute erreur Firestore** (lecture de la session, de `members` / `guests`, suppression, mise à jour) et répondent comme « pas de session » (redirection ou `401`), **jamais 500** ; l'erreur est loggée côté serveur, sans PII et jetons rédigés.
- Prolongation d'une session équipe : le cookie est **reposé** (`Max-Age` à jour, `sessionCookieAttributes`) dans un **Route Handler ou une Server Action**, jamais dans un Server Component (qui ne peut pas poser de cookie).
- `assertSameOrigin(request: Request): Response | null` — sur **toute** méthode autre que GET : en-tête `Origin` ≠ `APP_ORIGIN` → `403`.
- Signalement des IP « unknown » : quand `VERCEL_ENV` est défini, toute requête dont `clientIp` vaut `"unknown"` est signalée (mécanisme à choisir en T11), **sans jamais la valeur d'un en-tête** — sur Vercel, cela indique un en-tête absent ou inattendu.
- `POST /api/auth/logout` : révoque la session courante, efface le cookie, audit `logout`.
- `/connexion` : bouton « Se connecter avec Google » et formulaire « Invité Novétude » (e-mail → code). Libellés en français, sans emoji, accessibles au clavier.
- `(app)/page.tsx` : « Connecté en tant que <e-mail> — rôle <rôle> » + bouton Déconnexion.

- [ ] Tests : cookie absent, `"abc"`, jeton inconnu → redirection, jamais 500 ; POST sans `Origin` ou d'une autre origine → 403 ; viewer sur une action `manageAccess` → 403 ; déconnexion → session supprimée.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(auth): gardes d'accès serveur, protection CSRF et déconnexion`

## Tâche 12 — Gestion des accès (admin)

**Fichiers :** `src/app/(app)/admin/acces/page.tsx`, `src/app/api/admin/members/route.ts`, `src/app/api/admin/guests/route.ts`, `src/app/api/admin/sessions/route.ts`, `src/lib/admin/access.ts`, tests.

**Interfaces (produit) :**
- `upsertMember(email, role, actor)`, `removeMember(email, actor)` — e-mail `@medere.fr` obligatoire ; retirer un membre révoque ses sessions.
- `addGuest(email, actor)`, `revokeGuest(email, actor)` — e-mail `@novetude.com` obligatoire ; couper un invité révoque ses sessions et son code en cours.
- `listAccess(): Promise<Array<{ email; kind: "member" | "guest"; role; status; activeSessions: number; lastSeenAt: Date | null }>>`
- Toutes les routes : `requireApiSession(..., "manageAccess")` + `assertSameOrigin`, entrées validées par Zod, audit de chaque action.
- Garde-fou : l'admin ne peut ni se retirer ni se rétrograder lui-même.

- [ ] Tests : non-admin → 403 ; invité `@gmail.com` refusé ; **invité coupé → sa requête suivante (session encore non expirée) est refusée** ; retrait d'un membre → sessions supprimées ; l'admin ne peut pas se retirer.
- [ ] Implémenter.
- [ ] Commit proposé : `feat(admin): gestion des membres, des invités et des sessions`

## Tâche 13 — En-têtes de sécurité, non-indexation, script d'amorçage

**Fichiers :** `next.config.ts`, `src/app/robots.ts`, `scripts/seed-admin.ts`, `tests/e2e/security.spec.ts`.

- [ ] En-têtes sur toutes les routes : `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, **`X-Robots-Tag: noindex, nofollow`**, et une CSP qui n'autorise que `'self'`, les origines Google/Firebase Auth nécessaires à la popup et la connexion vers Firebase Auth. Les scripts inline sont autorisés **par nonce**, sans `'unsafe-inline'` (mécanisme de nonce de la version Next installée).
- [ ] `robots.ts` : `Disallow: /` pour tous.
- [ ] `scripts/seed-admin.ts` : crée `members/{subjectKeyFor(adresse)}` pour l'adresse **reçue en argument**, rôle `admin`, idempotent ; **aucune adresse en dur** dans le script ; exécuté par Déthié (`.\node_modules\.bin\tsx scripts\seed-admin.ts <adresse>`).
- [ ] Test e2e (Playwright, build de production local) : `/` non connecté → `/connexion` ; tous les en-têtes ci-dessus présents ; `/robots.txt` contient `Disallow: /` ; aucune erreur console sur `/connexion`.
- [ ] Commit proposé : `feat(security): en-têtes stricts, non-indexation et amorçage de l'admin`

## Tâche 14 — Revue sécurité et mise en ligne de recette

- [ ] Lancer le subagent **`security-reviewer`** (modèle le plus capable) sur l'ensemble de la branche : auth, sessions, OTP, admin, env, en-têtes. Traiter chaque point critique ou important par un test qui échoue puis passe.
- [ ] Vérifier : `npm run lint ; npm run typecheck ; npm run test:coverage ; npm run test:rules ; npm run test:emulator ; npm run test:e2e` → tout passe, couverture 100 % sur `lib/security`, `lib/auth` et `lib/audit`.
- [ ] Retirer localhost des domaines autorisés Firebase Auth avant la mise en production.
- [ ] Déthié (console Firebase) : activer la **politique TTL Firestore** sur `sessions.expiresAt` et `otp.expiresAt`, pour purger les sessions et codes abandonnés.
- [ ] Déthié : variables d'environnement Vercel (production), déploiement, `seed-admin`, puis recette manuelle :
  - [ ] connexion Google avec `prenom.nom@medere.fr` → rôle admin ;
  - [ ] ajout d'un invité `@novetude.com` de test → code reçu depuis `notifications.medere.fr`, connexion OK ;
  - [ ] invité coupé → déconnecté au rafraîchissement suivant ;
  - [ ] `https://kpi-marketing.medere.fr/robots.txt` → `Disallow: /`.
  - [ ] en-tête IP forgé : 31 tentatives de connexion Google en une heure sur la preview, chacune avec un `x-real-ip` différent forgé (curl) → la 31e est refusée (preuve que Vercel réécrit l'en-tête ; la documentation ne le garantit pas explicitement). **À faire depuis une autre connexion que celle du bureau** : la limite bloquerait sinon la connexion Google de toute l'équipe derrière la même IP pendant 1 à 2 h.
- [ ] Commit proposé : `docs: S1 socle sécurisé — revue sécurité et recette`

---

## Hors périmètre S1 (backlog)
Synchronisations (S2) — dont l'appel de `keepAliveStore` (T8) par la synchronisation horaire GitHub Actions, pour qu'Upstash n'archive pas la base gratuite inactive —, rapprochement et agrégats (S3), écrans du dashboard et export PDF (S4), migration de l'ancien board (S5), rapport mensuel automatique, SEMrush.

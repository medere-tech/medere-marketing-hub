# Design — Médéré Marketing Hub (refonte du Marketing Board)

> Statut : **validé par Déthié** — 25 novembre 2026 · mis à jour après S0 — voir constats S0 conservés hors dépôt (projet Claude privé)
> Remplace à terme `medere-marketing-board.vercel.app` (CRA + Firebase RTDB + PIN).
> Méthode : identique à `medere-prospection` et `medere-dendreo-dashboard` (CLAUDE.md maître, sprints, S0 de reconnaissance, zéro supposition).

---

## 1. Intention

Donner à **Harry** (direction) — et aux dirigeants du groupe (**Novétude**) — une vue d'ensemble **de toutes les actions marketing et de leur part dans le CA**, alimentée **automatiquement**, sans saisie manuelle ni import CSV.

Aujourd'hui, le board affiche des chiffres saisis à la main (visites, conversion, leads, campagnes e-mail). Il ne dit pas **ce qui rapporte**. Le Hub relie la chaîne complète :

```
Trafic (GA4) → Inbound (HubSpot, avec son canal) → Deal HubSpot → Inscription Airtable (CA net)
```

## 2. Objectifs / non-objectifs / anti-objectifs

**Objectifs**
1. Récupération automatique : GA4 (trafic, conversions), HubSpot (inbounds, deals, canal source, campagnes e-mail), Airtable (inscriptions, désinscriptions, CA).
2. **Inbounds par canal**, mois par mois.
3. **Rapprochement inbound → inscription Airtable** et **part du CA par canal / action**.
4. Conserver tout ce que le board actuel affiche (visites, conversion, leads, objectifs, score de santé, campagnes e-mail par type NL / Promo / Webinaire, meilleure campagne, export PDF) — désormais alimenté par les API.
5. Sécurité maximale, affichage instantané.
6. Accès : équipe Médéré + invités Novétude (lecture seule, tout le dashboard).

**Non-objectifs (v1)**
- Rapport mensuel envoyé automatiquement le 3e mercredi (backlog, réutilisera Resend).
- SEMrush / SEO (backlog).
- Écriture vers HubSpot, Airtable ou GA4 : **le Hub est 100 % lecture sur les sources.**
- Modèle d'attribution multi-touch (on part sur la source du deal, cf. §6).

**Anti-objectifs (échec même si « ça marche »)**
- Un jeton d'API ou une donnée brute (e-mail d'inscrit, nom) lisible depuis le navigateur.
- Un chiffre faux affiché sans avertissement (ex. inscriptions non rattachées silencieusement ignorées → part du CA gonflée).
- Une donnée personnelle dans les logs.
- Un correctif provisoire (« colmatage ») laissé en place.
- Une page qui attend les API tierces pour s'afficher.

## 3. Contraintes

- Stack et environnement **identiques aux projets récents** : Windows 11 / PowerShell, TypeScript strict, Next.js App Router, Firestore (Admin SDK serveur uniquement), Vercel, vitest, Husky (hooks sans `npm`/`npx`, cf. BUG-001), commits conventionnels.
- **Claude Code ne commite ni ne push jamais.** Déthié exécute tous les `git`. Aucune mention de Claude/IA dans les commits.
- Secrets uniquement dans `.env.local` (gitignoré) et variables Vercel. Validation au démarrage par Zod (`src/lib/security/env.ts`) : l'app refuse de démarrer si un secret manque.
- **Repo privé** dans l'organisation `medere-tech` (nom proposé : `medere-marketing-hub`).
- Données personnelles : on stocke le strict nécessaire au rapprochement ; aucune donnée de santé.

## 4. Approches envisagées (choix fait le 25/11/2026)

| | Approche | Verdict |
|---|---|---|
| **1** | **Nouvelle app sur la stack maison** (Next.js + TS strict + Firestore serveur seul + crons Vercel), reprise du design et des écrans, migration de l'historique | **Retenue.** Seule option où le navigateur ne touche jamais aux données brutes ; socle déjà maîtrisé par l'équipe. Coût : réécriture de l'UI (≈ 3 500 lignes `App.js`). |
| 2 | Garder le front CRA, greffer des fonctions serveur Vercel | Écartée : JS, CRA non maintenu, le navigateur lit toujours la base. |
| 3 | Service de sync séparé qui alimente la RTDB actuelle | Écartée : deux repos, faiblesse du front intacte. |

## 5. Architecture

```
                ┌──────────── Vercel ────────────┐
 GA4 Data API ─►│ Cron jobs (sync)               │
 HubSpot v3   ─►│  src/jobs/sync-*.ts            │──► Firestore (raw/* miroir minimal)
 Airtable API ─►│  → normalisation (Zod)         │──► Firestore (facts/*, aggregates/*)
                │  → rapprochement + agrégats    │
                │                                 │
 Navigateur  ◄──│ Next.js Server Components       │◄── lit UNIQUEMENT aggregates/*
 (cookie de     │  + middleware session/rôle      │
  session)      │  + routes /api (auth, admin)    │──► Resend (codes invités)
                └─────────────────────────────────┘
```

Principes :
- **Le navigateur ne parle qu'à notre serveur.** `firestore.rules` = tout refusé côté client. Pas de SDK Firestore côté client.
- **Les pages lisent des agrégats pré-calculés** (un document par mois et par vue). Les API tierces ne sont jamais sur le chemin d'affichage → affichage instantané, insensible aux lenteurs/quotas des sources.
- **Syncs idempotentes** (upsert par identifiant source), avec reprise incrémentale (curseur de dernière modification) et re-sync complet possible.
- Fréquence (établie en S0) : **deals HubSpot inbound toutes les heures** (pour figer leur source), Airtable, GA4 et e-mails **chaque nuit**, + bouton « Resynchroniser » (admin), protégé et limité.
- Hébergement (décision de Déthié) : le projet reste sur **Vercel Hobby**, où les crons sont limités à une exécution par jour. La synchronisation **horaire** des deals HubSpot est donc déclenchée par un **workflow GitHub Actions planifié** qui appelle une route protégée de l'app (secret partagé, comparaison en temps constant). Elle reprend toujours depuis le **dernier curseur réussi**, ce qui la rend insensible aux retards ou aux exécutions perdues de GitHub. Les synchronisations quotidiennes (Airtable, GA4, e-mails) restent en **cron Vercel**.
- La synchronisation horaire GitHub Actions appelle aussi **`keepAliveStore`** (commande légère vers Upstash) : la base Upstash gratuite est archivée après au moins 30 jours d'inactivité (FAQ Upstash), et comme les limites du parcours invité refusent en cas de panne, une période sans connexion bloquerait sinon tous les invités.
- Chaque sync écrit un **journal de run** (début, fin, nombre de lignes, erreurs sans PII). L'UI affiche « Données à jour au … » et une alerte si la dernière sync a échoué.
- Fonctions Vercel en région cdg1 (Paris), fixée dans vercel.json.
- Firestore en région europe-west9 (Paris).

### Modèle Firestore (indicatif, figé en S1 dans `docs/firestore-model.md`)
- `raw_hubspot_deals/{dealId}`, `raw_hubspot_contacts/{contactId}`, `raw_hubspot_emails/{emailId}`, `raw_airtable_registrations/{recordId}`, `raw_ga4_daily/{date_channel}` — champs strictement nécessaires.
- `links/{registrationId}` — résultat du rapprochement (deal/contact lié, méthode de rapprochement, confiance).
- `aggregates/{YYYY-MM}` — tous les KPI du mois prêts à afficher.
- `targets/{YYYY-MM}` — objectifs mensuels (saisis par les éditeurs, seule saisie manuelle restante).
- `sessions/{tokenHash}`, `guests/{email}`, `otp/{emailHash}`, `audit_log/{id}`, `sync_runs/{id}`.

## 6. Logique métier

### 6.1 Inbounds par canal
- **Inbound** = soumission entrante HubSpot qui donne lieu à une transaction (deal). La source est lue **sur le deal / son contact associé** après soumission (indication de Déthié).
- **Canal** = propriété source HubSpot du deal/contact (ex. original source), mappée vers une **table de canaux Médéré** versionnée dans le code (`src/lib/attribution/channels.ts`), testée.
- **Établi en S0** : inbound = deal du pipeline `Inbound`.
- **Règle de source unique (décision Déthié, 25/11/2026)** : chaque inbound reçoit **un seul canal, calculé une fois puis figé** :
  1. Contact arrivé par le web (`hs_analytics_source` ≠ `OFFLINE`) → **source d'origine** (`hs_analytics_source` + `_data_1/_data_2`). Elle ne bouge jamais.
  2. Contact importé / créé par intégration (`hs_analytics_source = OFFLINE`) avec une dernière source web → **dernière source à la création du deal** (`hs_analytics_latest_source` + `_data_1/_data_2`), capturée à la première synchronisation du deal (sync horaire). Pour l'historique : gardée si son horodatage ≤ création + 1 h, sinon canal « Source modifiée », compté à part.
  3. Les deux sources `OFFLINE` → catégorie **« Hors site (import / intégration) »**, affichée à part et **exclue des inbounds du site**.
- Pour un canal `EMAIL_MARKETING` avec `data_1 = hs_email`, `data_2` relie le deal à l'e-mail marketing, donc à son type NL / Promo / Webinaire.

### 6.2 Rapprochement inbound → inscription Airtable
- Clé principale : **numéro RPPS** (identifiant national à 11 chiffres du professionnel de santé), normalisé (chiffres uniquement, longueur vérifiée). Clé de secours : **e-mail normalisé** (minuscules, espaces retirés) quand le RPPS manque d'un côté. La méthode utilisée (RPPS / e-mail) est enregistrée sur chaque lien.
- Le RPPS est une donnée personnelle : jamais dans les logs, jamais envoyé au navigateur, haché (HMAC + pepper) dans les journaux d'audit.
- **Établi en S0** : RPPS = propriété contact `rpps` ; Airtable `Inscriptions.RPPS`. Le choix de l'inscription se fait par **numéro d'action DPC** (préfixe `action_session` du nom du deal ; nom et téléphone du nom de deal jamais stockés), sinon la première inscription après le deal.
- Règles :
  - Une inscription non rapprochée n'est **jamais ignorée** : elle part dans un seau visible **« Non rattaché »**, avec son CA. Le taux de rattachement est affiché.
  - **CA net** = somme de `Transactions.Montant final` (déjà signé) pour les types Inscription et Désinscription, `Devis` exclu, **rattaché au mois de la `Date de comptabilisation CA`** (décision Déthié, identique au Google Sheet).
  - Plusieurs deals pour un même contact : on retient le deal du **même numéro d'action DPC** s'il existe, sinon le deal le plus récent **antérieur** à l'inscription (tolérance : 1 jour).
- Toute la logique de rapprochement est en fonctions pures, **couvertes à 100 % par vitest**, avec des jeux de cas réels anonymisés.

### 6.3 Ce qui est conservé du board actuel (alimenté automatiquement)
Visites, sessions (GA4) ; **taux de conversion du site = inbounds du site (HubSpot, §6.1) ÷ utilisateurs GA4 du mois** (`totalUsers`, demandé par mois et jamais sommé) — mention affichée : « GA4 ne compte pas les visiteurs qui refusent les cookies ; taux légèrement surestimé » ; les événements GA4 (`form_submit`, etc.) ne sont **pas** utilisés (doublons, consentement) ; leads (HubSpot) ; campagnes e-mail avec volume, **ouverture et clics hors robots** (`…ExcludingBots`), formulaires, type **NL / Promo / Webinaire**, meilleure campagne (HubSpot e-mails marketing — confirmé en S0) ; objectifs et score de santé ; comparaison au mois précédent ; synthèse automatique ; export PDF.

### 6.4 Ce qui est nouveau
- Inbounds par canal (volume, évolution).
- **Part du CA par canal / action**, taux de conversion inbound → inscription par canal, panier moyen par canal.
- Seau « Non rattaché » + taux de rattachement.

## 7. Accès et sécurité

### 7.1 Rôles
| Rôle | Qui | Droits |
|---|---|---|
| `admin` | Déthié | Tout + gestion des accès et invités + resync + journal d'audit |
| `editor` | Harry (proposé) | Lecture + saisie des objectifs mensuels |
| `viewer` | Équipe Médéré (DG, board) | Lecture de tout |
| `guest` | Dirigeants Novétude | Lecture de tout, **aucune écriture** |

Les rôles de l'équipe sont attribués par une **liste blanche** gérée par l'admin (pas « tout le domaine = éditeur »), sur l'écran `/admin/acces` : ajout, changement de rôle, désactivation et réactivation, fermeture des sessions (ordinateur perdu), suppression définitive d'un accès déjà désactivé (droit à l'effacement). Garde-fous : l'admin ne peut ni se désactiver ni se rétrograder ; le dernier admin actif est protégé en transaction ; toute désactivation ferme aussitôt toutes les sessions. Chaque action est auditée avec des empreintes seulement.

**Invariant des sessions** : une session antérieure à un passage à l'état actif (connexion en course avec une désactivation, révocation en échec, sujet supprimé puis ré-ajouté — l'empreinte d'une adresse est déterministe) **ne redevient jamais valide, sauf échec de la purge finale, tracé `revocationFailed`**. Chaque passage à l'état actif (ajout d'un membre, réactivation, invitation, ré-invitation) suit l'ordre **purge, activation, purge**, sans créer de session :
1. **purge préalable** de toutes les sessions du sujet, alors encore absent ou inactif (ses sessions sont déjà refusées, les supprimer ne coûte rien) ; si elle échoue, **rien n'est activé**, l'erreur remonte et une nouvelle tentative peut réussir ;
2. **activation** (création ou passage à `active`, en transaction) ;
3. **purge finale**, qui ferme la course avec une connexion lancée avant la désactivation et terminée après la purge préalable ; si elle échoue, l'activation est enregistrée, mais aucune session antérieure à l'étape 1 n'a survécu.

Un sujet déjà actif ou absent n'est jamais purgé par un refus (`exists`, `not_found`), **hors course entre deux admins** : si un autre admin active le sujet entre la lecture préalable et la transaction, la purge préalable a déjà eu lieu et le refus qui suit la trace (`admin.refused { …, revokedSessions }`). Réactiver un membre déjà actif est refusé (`exists`) ; une empreinte inconnue n'a aucun effet. Une suppression définitive révoque les sessions **avant** de supprimer le document. Toute révocation est tracée dans l'audit, même en échec (`revocationFailed`, et `applied: false` quand rien n'a été activé).

### 7.2 Connexion — un seul système de session pour tous
- **Équipe Médéré** : « Se connecter avec Google » via **Google Identity Services** (bouton Google, FedCM sous Chrome, popup ailleurs), **sans Firebase Auth**. Le navigateur obtient un ID token Google lié à un **nonce** (cookie `HttpOnly`, `SameSite=Strict`, 10 min), ce qui empêche le CSRF de connexion. Le serveur vérifie le jeton avec `google-auth-library` (signature, audience = client OAuth de l'app, émetteurs `accounts.google.com` uniquement, expiration ; certificats mis en cache, délai borné, panne de Google → 503), puis exige : le même nonce que le cookie, un jeton émis il y a moins de 10 min, `email_verified`, le Workspace Médéré (`hd === "medere.fr"`) et une adresse `@medere.fr`. Il **consomme alors le nonce côté serveur** (document `login_nonces/{empreinte}` créé une seule fois : un ID token ne sert qu'une fois, et seulement dans les 10 minutes qui suivent son émission ; le lien cookie/nonce protège du CSRF de connexion ; aucune écriture pour un compte hors domaine), vérifie la présence d'un membre actif dans la liste blanche, et crée **notre** session. Écran de consentement « Interne » ; deux clients OAuth Web dédiés à l'app (production : `https://kpi-marketing.medere.fr` uniquement ; développement : localhost uniquement).
  - Firebase Auth a été écarté : SDK client lourd et porteur d'avis de sécurité en production, redirection cassée par le cloisonnement du stockage tiers, copie des adresses chez Firebase, ni nonce ni claim `hd` dans son jeton.
- **Invités Novétude** : saisie de l'e-mail (domaine Novétude exigé) → code à 6 chiffres envoyé via **Resend** → saisie du code → session créée.
  - Code : aléatoire cryptographique, **valable 10 min, usage unique**, stocké **haché** (jamais en clair), **5 essais max**.
  - Limites (Upstash Redis, comme Prospection) : demande de code 3 / 15 min et **10 / 24 h par adresse**, 10 / h par IP ; vérification 20 / h par IP et **10 essais / 24 h par adresse** ; connexion Google 30 / h par IP. Les plafonds quotidiens bornent la force brute d'un code à **environ 10 essais par jour et par adresse au maximum**, quel que soit le nombre d'IP de l'attaquant (sans eux : 288 codes × 5 essais = 1 440 essais par jour). Fenêtre glissante ; clés hachées par HMAC (`PII_PEPPER`), jamais d'e-mail ni d'IP en clair ; IP lue dans `x-real-ip` (IPv6 par /64). Si Upstash est injoignable (délai de 2 s, sans nouvelle tentative) : **refus** pour les limites du parcours invité, **passage** pour la connexion Google ; chaque panne est journalisée (`ratelimit.degraded`).
  - Réponse identique que l'e-mail existe ou non (pas d'énumération).
  - **Risque accepté** : blocage ciblé d'un invité jusqu'à 24 h par épuisement de ses plafonds quotidiens (un tiers qui connaît son adresse peut consommer ses demandes ou ses essais) ; les connexions Google ne sont pas touchées ; visible dans le journal d'audit.
  - **Risque résiduel accepté** : écart de temps possible entre « aucun code en cours » et « mauvais code » à la vérification (une écriture de plus) ; non démontré ; borné par 10 essais par jour et par adresse ; chaque sonde envoie un vrai code à l'invité ; non neutralisé pour ne pas écrire dans `otp` pour des adresses inconnues.
  - **Risque accepté** : à la déconnexion, si la révocation échoue en base (panne Firestore), le cookie est quand même effacé et l'utilisateur redirigé ; la session reste alors valide en base au plus jusqu'à son échéance, et n'est exploitable que par quelqu'un qui détient déjà le jeton volé.
  - **Risque accepté** : un compte Workspace `@medere.fr` non membre peut provoquer des écritures `login_nonces` ; borné par `googleLoginIp` et la TTL ; coût Firestore seulement, aucun droit obtenu ; à surveiller via `ratelimit.degraded`.
  - Resend conserve le contenu des e-mails envoyés (donc le code) pendant 30 jours (« Resend retains email data for 30 days across all plans (with flexible retention for Enterprise) », https://resend.com/docs/dashboard/webhooks/how-to-store-webhooks-data) ; le code est inutilisable après 10 minutes et après usage.
  - L'admin peut **ajouter, voir, couper, ré-inviter et supprimer** (une fois coupé) un invité à tout moment ; couper un invité ferme ses sessions et supprime son code en cours.
- **Sessions** (pourquoi pas les sessions Firebase : elles plafonnent à 14 jours, or on veut 3 mois pour les invités) :
  - Jeton aléatoire 256 bits dans un cookie `HttpOnly`, `Secure`, `SameSite=Lax` ; seul son **haché** est stocké dans `sessions/`.
  - Durée : **90 jours absolus** pour `guest` ; pour l'équipe, **30 jours d'inactivité (glissant, en base) ET 90 jours absolus** depuis la connexion, sans exception (plafond calculé depuis la création de la session). Le cookie reçoit à la connexion un `Max-Age` égal à l'échéance absolue et n'est jamais reposé.
  - **Révocation immédiate** (suppression du document) : déconnexion d'un invité, d'un appareil, ou de tout le monde.
  - Gardes : `requireSession` dans chaque page et layout protégés, `requireApiSession` dans chaque Route Handler (une garde dans un layout seul ne protège pas ses segments) ; identité mémorisée pour une seule requête (`React.cache`) ; membre ou invité désactivé, supprimé ou révoqué → toutes ses sessions révoquées à la première requête refusée ; erreur Firestore → refus. Aucune Server Action en S1.
  - Le rôle est relu côté serveur à chaque requête (dans `members` / `guests`) ; jamais déduit du client, jamais stocké dans la session : une rétrogradation prend effet immédiatement.
- **Journal d'audit** : connexions, échecs, codes demandés, invités ajoutés/coupés, resyncs — sans PII en clair (e-mails hachés, cf. `hashPii()` de Prospection).

### 7.3 Durcissement
- En-têtes de sécurité stricts (CSP à nonce, HSTS, X-Frame-Options, Referrer-Policy, Cross-Origin-Opener-Policy, Permissions-Policy) ; protection CSRF sur toutes les routes qui écrivent.
  - Seule la page `/connexion` s'ouvre à Google Identity Services : origines `accounts.google.com/gsi/` dans sa CSP, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, `identity-credentials-get=(self "https://accounts.google.com")` (le bouton est une iframe de `accounts.google.com` ; à confirmer au premier essai). Le reste de l'app garde `Referrer-Policy: same-origin` (avec `no-referrer`, un POST de formulaire HTML enverrait `Origin: null` et casserait la déconnexion), COOP `same-origin`, aucune origine Google et `identity-credentials-get=()` (détail : spec S1, tâche 13).
- Toute entrée externe (API tierces, formulaires) validée par Zod.
- `fetch` vers les API avec timeout (AbortController) et retries bornés ; erreurs jamais renvoyées au client ; jetons rédigés (`***`) dans toute erreur loggée.
- Jetons d'API **en lecture seule** et au périmètre minimal : HubSpot Private App (scopes lecture CRM + marketing e-mails), Airtable PAT (lecture, base unique), GA4 compte de service (Lecteur sur la propriété).
- Revue par le subagent `security-reviewer` de tout fichier touchant à l'auth, aux sessions, aux crons et aux variables d'environnement.

## 8. Performance
- Pages en Server Components lisant `aggregates/*` (une lecture par vue).
- Graphiques en composants client légers (Recharts), données déjà agrégées.
- Cible : **Lighthouse > 90**, zéro erreur console, zéro warning TypeScript.

## 9. Migration et bascule
- Script de migration RTDB `/months/*` → Firestore (historique et objectifs), testé à blanc puis exécuté par Déthié.
- Pour les mois où une source automatique existe, la donnée automatique fait foi ; l'historique saisi reste consultable comme tel (marqué « saisie manuelle »).
- L'ancien board reste en ligne en lecture pendant la période de recette, puis est retiré.

## 10. Sprints

| Sprint | Livrable | Sortie |
|---|---|---|
| **S0 — Reconnaissance** | Appels réels en lecture seule : propriétés source HubSpot (deal/contact), structure des inbounds, e-mails marketing (HubSpot ou Brevo), schéma Airtable (champs inscription/désinscription/CA/e-mail), propriété GA4 et canaux, **taux de rapprochement mesuré**, quotas. **On ne construit rien.** | Constats S0 conservés hors dépôt (projet Claude privé) |
| S1 — Socle sécurisé | Repo privé, CLAUDE.md, env Zod, Husky, auth Google + OTP Resend, sessions, rôles, gestion des invités, audit log, en-têtes | Connexion fonctionnelle, tests 100 % sur `lib/security` |
| S2 — Synchronisations | Jobs GA4 / HubSpot / Airtable, journal de run, idempotence | Miroir à jour chaque nuit |
| S3 — Rapprochement & attribution | Liens inbound → inscription, canaux, agrégats mensuels | Chiffres vérifiés contre le Google Sheet de référence |
| S4 — Interface | Portage des écrans actuels + nouvelles vues CA par canal, export PDF | Recette Harry |
| S5 — Migration & bascule | Migration RTDB, recette, retrait de l'ancien board | Mise en production |

## 11. Actions sécurité immédiates (hors sprints, avant S1)
Actions de sécurité préalables : effectuées (détail hors dépôt).

## 12. Décisions prises par Claude (à vérifier par Déthié)
- Nom du repo `medere-marketing-hub`.
- Sessions maison plutôt que Clerk ou sessions Firebase (contrainte des 90 jours, un seul système pour tous).
- Durée de session équipe : 30 jours glissants, plafonnés à 90 jours absolus (décision de T11).
- Harry en `editor`, équipe en `viewer` par liste blanche.
- Upstash Redis pour les limites de débit (comme Prospection).
- Sync quotidienne de nuit + resync admin.
- Seau « Non rattaché » visible.
- Rapport mensuel automatique et SEMrush repoussés au backlog.
- Sous-domaine de l'app : `kpi-marketing.medere.fr` (CNAME chez OVH vers Vercel).
- Sous-domaine d'envoi Resend séparé : `notifications.medere.fr` (protège la réputation e-mail de `medere.fr`).

## 13. Décisions de Déthié (25/11/2026)
- Domaines autorisés : équipe **`@medere.fr`**, invités **`@novetude.com`**.
- Envoi des codes via **Resend**.
- Rapprochement par **numéro RPPS**, e-mail en secours **permanent** (le RPPS reste facultatif dans HubSpot).
- CA au mois de la **date de comptabilisation CA** ; taux de conversion = inbounds du site ÷ utilisateurs GA4 ; ouvertures **hors robots** ; **source unique** par inbound (§6.1).
- `medere.fr` est vérifié chez Vercel ; un sous-domaine OVH est possible.

### Sous-domaines et SEO
Aucun impact SEO sur `medere.fr` :
- l'app est entièrement derrière connexion et sert `X-Robots-Tag: noindex, nofollow` + `robots.txt` bloquant tout ; elle n'est liée depuis aucune page publique ;
- les enregistrements DNS d'envoi Resend (SPF, DKIM, MX de retour) sur `notifications.medere.fr` n'ont aucun lien avec le référencement.

## 14. Laissé au constructeur
Découpage des composants, nommage interne, choix des index Firestore, mise en page fine des nouvelles vues (dans le design system existant), stratégie de pagination des API — dans le respect des règles ci-dessus.

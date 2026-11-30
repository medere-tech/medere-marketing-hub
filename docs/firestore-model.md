# Modèle Firestore — socle S1

> Champs et types uniquement. Accès **exclusivement** par l'Admin SDK côté serveur (`firestore.rules` : tout refusé côté client).
> `subjectKey` = `subjectKeyFor(email, PII_PEPPER)` = HMAC-SHA256 (poivre `PII_PEPPER`) de l'adresse normalisée, 64 caractères hexadécimaux. C'est la seule fonction autorisée pour le calculer.
> Les dates sont stockées en `Timestamp` Firestore.

## `members/{subjectKey}` — équipe Médéré (liste blanche, T10 / T12)

| Champ | Type | Remarque |
|---|---|---|
| `email` | `string` | Adresse normalisée, en clair (affichée sur la page admin uniquement) |
| `role` | `"admin" \| "editor" \| "viewer"` | Relu à chaque requête, jamais copié dans la session |
| `active` | `boolean` | |
| `createdBy` | `string` | `subjectKey` de l'admin auteur (T12) |
| `createdAt` | `Timestamp` | |
| `updatedBy` | `string` | `subjectKey` de l'admin auteur |
| `updatedAt` | `Timestamp` | |

Suppression définitive possible uniquement si `active === false` (droit à l'effacement, T12).

## `guests/{subjectKey}` — invités Novétude (T9 / T12)

| Champ | Type | Remarque |
|---|---|---|
| `email` | `string` | Adresse normalisée, en clair (affichée sur la page admin uniquement) |
| `status` | `"active" \| "revoked"` | Relu à la vérification du code et à chaque requête |
| `addedBy` | `string` | `subjectKey` de l'admin auteur |
| `addedAt` | `Timestamp` | |
| `updatedBy` | `string` | `subjectKey` de l'admin auteur de la dernière modification (T12) |
| `updatedAt` | `Timestamp` | |

Suppression définitive possible uniquement si `status === "revoked"`, avec tout `otp` restant (droit à l'effacement, T12).

## `sessions/{sha256Hex(token)}` — sessions serveur (T6)

Le jeton n'est jamais stocké ; l'identifiant du document est son SHA-256.

| Champ | Type | Remarque |
|---|---|---|
| `subjectType` | `"member" \| "guest"` | Aucun rôle |
| `subjectKey` | `string` | |
| `createdAt` | `Timestamp` | |
| `lastSeenAt` | `Timestamp` | Réécrit au plus une fois par 24 h |
| `expiresAt` | `Timestamp` | Équipe : 30 jours glissants, jamais au-delà de `createdAt` + 90 j ; invité : 90 jours absolus. Politique TTL Firestore (T14) |

Plafond absolu : `createdAt` + 90 jours, **calculé** (non stocké) ; toute session au-delà est refusée et supprimée.

## `otp/{subjectKey}` — code invité en cours (T9)

Un document par invité : un nouveau code remplace l'ancien.

| Champ | Type | Remarque |
|---|---|---|
| `codeHash` | `string` | `hmacHex(PII_PEPPER, "otp:v1:" + subjectKey + ":" + code)` ; le code n'est jamais stocké |
| `expiresAt` | `Timestamp` | Création + 10 min. Politique TTL Firestore (T14) |
| `attempts` | `number` | Échecs sur ce code ; supprimé au 5e |
| `createdAt` | `Timestamp` | |

Supprimé après un succès, au 5e échec, à l'expiration constatée et si l'invité est révoqué.

## `login_nonces/{sha256Hex(nonce)}` — nonces de connexion Google consommés (T10)

Créé par `create()` à la connexion d'un compte Workspace `@medere.fr` (usage unique : un second `create` échoue) ; aucun nonce en clair ni adresse.

| Champ | Type | Remarque |
|---|---|---|
| `expiresAt` | `Timestamp` | Consommation + 2 h (vie d'un ID token Google : 1 h + 300 s). Politique TTL Firestore (T14) |

## `audit_log/{id automatique}` — journal en ajout seul (T7)

Créé par `create()` uniquement ; aucune modification ni suppression par le code.

| Champ | Type | Remarque |
|---|---|---|
| `event` | `string` | Un des `AUDIT_EVENTS` (`src/lib/audit/log.ts`) |
| `payload` | `map<string, string \| number \| boolean>` | Garde anti-PII (T7) : empreintes et valeurs non personnelles uniquement |
| `occurredAt` | `Timestamp` | |

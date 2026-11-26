# Sprint 0 — Reconnaissance (Médéré Marketing Hub)

> **Pour l'exécutant :** suivre les tâches dans l'ordre, cases `- [ ]` à cocher. Méthode d'exécution : voir fin de document.

**Goal :** lever, par des appels réels **en lecture seule**, toutes les inconnues `[S0]` du design avant d'écrire une ligne de code produit.

**Architecture :** aucune. S0 ne construit rien : ni repo applicatif, ni dépendance, ni logique métier. Les seuls livrables sont des faits écrits dans les constats S0 conservés hors dépôt (projet Claude privé).

**Outils :** connecteurs HubSpot et Airtable de la session Claude (lecture seule) ; GA4 via la console Google (Déthié) ou le connecteur Supermetrics s'il expose la propriété.

**Spec :** `docs/design.md` (validé le 25/11/2026).

## Contraintes globales

- **Lecture seule absolue** sur HubSpot, Airtable et GA4 : aucun create / update / delete. Si une étape semble en exiger un, on s'arrête et on demande.
- **Zéro supposition** : un nom de propriété, de champ ou de valeur n'est écrit dans les findings que s'il a été lu dans une réponse réelle.
- **Aucune donnée personnelle dans les findings ni dans la conversation** : pas de RPPS, e-mail, nom, téléphone. Uniquement des noms de champs, des types, des comptages et des pourcentages. Les exemples de valeurs sont masqués (`1012345****`).
- Période de mesure de référence : **1er juillet 2026 → 31 octobre 2026** (4 mois complets).
- Claude ne commite rien ; Déthié commite les docs.

## Points de vigilance (ce qui peut fausser S0 sans se voir)

1. **RPPS mal formé** (espaces, 10 chiffres, préfixe ADELI) → compté comme « absent » au lieu de « mal saisi ». Mesurer séparément : vide / mal formé / valide (11 chiffres après nettoyage).
2. **Doublons RPPS** dans Airtable (un même PS inscrit à plusieurs formations — normal) vs dans HubSpot (deux contacts pour un PS — anomalie). Compter les deux, ne pas les confondre.
3. **Désinscriptions** : vérifier qu'elles pointent vers la même personne/formation que l'inscription, sinon le CA net par canal est faux.
4. **Source « OFFLINE »/import** sur les contacts HubSpot créés par import ou par les commerciaux : peut écraser l'origine réelle. Mesurer la part.
5. **Fuseau horaire des dates** (UTC vs Europe/Paris) : une inscription du 31 à 23h peut changer de mois. Noter le format exact de chaque date.

---

## Tâche 0 — Sécurité immédiate (Déthié, avant tout)

- [ ] Passer `medere-tech/kpis-marketing-medere` en **privé** (GitHub → Settings → Danger zone → Change visibility).
- [ ] Faire de même pour les autres repos `medere-tech` qui n'ont pas à être publics.
- [ ] Changer `REACT_APP_EDITOR_PIN` dans Vercel (ancien board) et redéployer.
- [ ] Vérifier dans l'historique Git qu'aucun token `pat-eu1-` complet n'a été commité :
      `git log -p --all | Select-String -Pattern "pat-eu1-[a-f0-9-]{20,}"` (PowerShell, dans chaque repo). Résultat attendu : aucune ligne. Sinon : révoquer le token dans HubSpot.
- [ ] Créer le repo **privé** `medere-tech/medere-marketing-hub` (vide) et y déposer `docs/design.md` et ce fichier.

**Sortie :** case cochée pour chaque point, notée en tête des constats S0 conservés hors dépôt (projet Claude privé).

## Tâche 1 — HubSpot : source des inbounds et RPPS

- [ ] Identifier le compte (portail, fuseau, devise) — `get_organization_details`.
- [ ] Lister les propriétés **deal** et **contact** contenant `source`, `analytics`, `rpps`, `campaign` — `search_properties`. Noter nom interne, type, options.
- [ ] Déterminer ce qu'est un **inbound** chez Médéré : pipeline(s) et étape(s) des deals créés après soumission de formulaire ; propriété qui distingue inbound / créé par un commercial.
- [ ] Sur la période de référence, mesurer (SQL `query_crm_data`) :
  - nombre de deals inbound par mois ;
  - répartition par valeur de source (deal **et** contact associé, original vs latest) ;
  - part de deals sans source, part en `OFFLINE`.
- [ ] RPPS côté HubSpot : propriété exacte, objet porteur (contact/deal), taux vide / mal formé / valide, doublons de RPPS entre contacts.
- [ ] E-mails marketing : vérifier que les campagnes (NL / Promo / Webinaire) sont bien envoyées depuis HubSpot (`get_marketing_email_analytics` sur la période). Si vide → Brevo, à noter.

**Sortie :** section « HubSpot » des findings, avec pour chaque point la requête utilisée et le résultat chiffré.

## Tâche 2 — Airtable : inscriptions, désinscriptions, CA

- [ ] Identifier la base et la table des inscriptions (`search_bases` / `list_tables_for_base`), puis `list_skills` de la base.
- [ ] `get_table_schema` : noter l'ID et le type de chaque champ utile — date (`Created_at` ?), type inscription/désinscription, montant, formation, format, spécialité, commercial, lead source, **RPPS**, e-mail.
- [ ] Sur la période de référence : nombre d'inscriptions et de désinscriptions par mois, CA brut et net par mois.
- [ ] **Recoupement** : le CA net de juillet à octobre 2026 doit être égal à celui de la formule du Google Sheet (`💰Airtable`, inscriptions − désinscriptions). Écart attendu : 0 €. Tout écart est expliqué.
- [ ] RPPS côté Airtable : taux vide / mal formé / valide.
- [ ] Désinscriptions : comment elles se relient à l'inscription d'origine (même enregistrement modifié ? nouvel enregistrement ? lien ?).

**Sortie :** section « Airtable » des findings.

## Tâche 3 — Mesure du rapprochement RPPS

Calcul fait localement sur les données lues aux tâches 1 et 2, jamais affiché ligne à ligne.

- [ ] Normalisation : chiffres uniquement ; valide si exactement 11 chiffres.
- [ ] Pour les inscriptions de la période : % rapprochées par **RPPS**, puis % supplémentaires par **e-mail normalisé**, puis % **non rattachées** (et leur CA).
- [ ] Délai deal → inscription : médiane et 90e centile en jours.
- [ ] Cas « plusieurs deals pour un même PS » : fréquence observée.

**Scénarios pré-arbitrés :**
- 🟢 RPPS valide ≥ 90 % des deux côtés **et** rattachement total ≥ 85 % → règle du design confirmée telle quelle.
- 🟡 Rattachement entre 60 et 85 % → RPPS + e-mail en secours confirmés ; on liste les causes principales du non-rattachement et une action de qualité de donnée (ex. RPPS obligatoire dans le formulaire HubSpot) pour Harry.
- 🔴 Rattachement < 60 % → **on s'arrête** et on revoit la règle de rapprochement avec Déthié avant S1.

**Sortie :** section « Rapprochement » des findings, avec le scénario retenu.

## Tâche 4 — GA4

- [ ] Identifier la propriété GA4 de `medere.fr` (ID numérique) et vérifier qui en est administrateur.
- [ ] Lister les **événements clés** (conversions) configurés et dire lequel correspond au « taux de conversion » affiché aujourd'hui sur le board.
- [ ] Sur octobre 2026 : sessions, utilisateurs, conversions, répartition par groupe de canaux par défaut. Comparer aux chiffres saisis manuellement dans l'ancien board pour le même mois (écart < 2 % attendu ; sinon expliquer la définition utilisée).
- [ ] Prérequis S2 (Déthié) : créer un **compte de service** Google Cloud et lui donner le rôle **Lecteur** sur la propriété. Ne pas transmettre la clé dans la conversation.

**Sortie :** section « GA4 » des findings.

## Tâche 5 — Quotas et synthèse

- [ ] Noter les limites d'API applicables : HubSpot (Private App, appels/10 s et /jour), Airtable (5 req/s par base), GA4 Data API (jetons par propriété).
- [ ] Estimer le volume d'une sync complète et d'une sync nocturne incrémentale → confirmer ou ajuster la fréquence du design.
- [ ] Rédiger la **synthèse** en tête des constats S0 conservés hors dépôt (projet Claude privé) : réponses aux inconnues, scénario retenu, écarts avec le design, modifications proposées au design (s'il y en a).
- [ ] Mettre à jour `docs/design.md` avec les faits établis (remplacer chaque `[S0]` par la réponse).

**Sortie :** constats S0 conservés hors dépôt (projet Claude privé), complets ; Déthié les relit, les valide et commite la mise à jour du design :
`docs: S0 reconnaissance — findings et mise à jour du design`

---

## Après S0
Plan détaillé de **S1 — Socle sécurisé** (repo, env Zod, auth Google + OTP Resend, sessions, rôles, invités, audit log, en-têtes), écrit à partir des findings.

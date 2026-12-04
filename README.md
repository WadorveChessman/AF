# AYIFIN 8.0 — Ayiti Finans

**Plateforme professionnelle de microfinance multi-entreprise** (HTML5, CSS3, JavaScript ES Modules, PWA Offline First + IndexedDB, Supabase PostgreSQL/Auth/Storage/Realtime, compatible GitHub Pages).  
Développée et dirigée par **ING. Worvensky-Wadson PIERRE**.

---

## Architecture

- **Zéro dépendance de build côté front-end** : fonctionne directement en statique sur **GitHub Pages** (`index.html` + modules `./js/*.js` + `style.css` + `sw.js` + `manifest.json`).
- **Aperçu Google AI Studio / Node.js** : `server.js` (Express sur le port `3000`) sert uniquement les fichiers statiques en environnement local/preview et n'est pas nécessaire sur GitHub Pages.
- **Modules JavaScript (`./js/`)** :
  - `finance.js` : calculs financiers purs (intérêt simple, amortissement, imputation intérêts avant capital, caisse, PAR 30/60/90 sans double comptabilisation, matrice des permissions).
  - `clients-validation.js` : validation, normalisation, contrôle de doublons et séparation stricte entre téléphone personnel et contact d'urgence du client.
  - `utils.js` : formatage, exports CSV/Excel, modales de confirmation/saisie, branding dynamique par entreprise.
  - `supabase-client.js` : connecteur Supabase Auth/RPC/Storage/Realtime, URLs signées privées et gestion gracieuse des tables v8.
  - `offline-db.js` : base locale **IndexedDB** strictement cloisonnée par `entreprise_id::user_id` (sans mots de passe ni clés secrètes).
  - `sync-engine.js` : file d'attente hors ligne idempotente, indicateur permanent (`EN LIGNE`, `HORS LIGNE`, `SYNCHRONISATION EN COURS`, `SYNCHRONISÉ`, `ERREUR DE SYNCHRONISATION`) et détection de conflits serveur.
  - `charts.js` : 7 graphiques SVG interactifs calculés uniquement sur les données réelles.
  - `documents.js` : moteur documentaire imprimable **A4 Portrait** et **Thermique 58 mm / 80 mm** (10 documents clients, 3 comptes d'épargne, reçus d'opérations, 8 documents crédits A–H).
  - `reports.js` : centre de rapports (Caisse + clôture journalière théorique vs espèces comptées, Épargne, Crédit + PAR 30/60/90, Administratif, exports A4/PDF/CSV/Excel).
  - `views-*.js` & `main.js` : vues modulaires, recherche globale (`Ctrl+K`), routeur et gestionnaires d'événements.

---

## Rôles et matrice de permissions

| Rôle | Permissions principales |
|---|---|
| **SUPERADMIN** | Entreprises (création, suspension, suppression, plans/contrats, limites utilisateurs), gestion globale des admins, journal global. |
| **ADMIN** | Paramètres & modèles de l'institution, utilisateurs (dans la limite du contrat), produits épargne/crédit, **seul à approuver/rejeter les prêts**, suspension comptes, clôture caisse, rapports, journal & alertes. |
| **AGENT** | Clients, ouverture/clôture comptes, dépôts/retraits, demandes de crédit & garanties, paiements, échéances, rapports. |
| **CAISSIER** | Clients (création/modification après migration 001), ouverture comptes, dépôts/retraits, encaissements de prêts, reçus & clôture caisse. |

---

## Règles financières préservées

- Toutes les écritures de soldes et de caisse passent exclusivement par les fonctions SQL atomiques (`rpc_ouvrir_compte`, `rpc_depot`, `rpc_retrait`, `rpc_cloturer_compte`, `rpc_creer_pret`, `rpc_approuver_pret`, `rpc_rejeter_pret`, `rpc_payer_pret`).
- Intérêt simple mensuel : `intérêt = capital × (taux_mensuel / 100) × durée`.
- Imputation des paiements : intérêts d'abord, puis capital ; refus de surpaiement.
- Approbation des prêts réservée à l'`ADMIN` avec vérification du solde de caisse.
- Aucune opération hors ligne ne modifie un solde officiel localement : tout reçu généré hors ligne porte la mention **DOCUMENT PROVISOIRE — EN ATTENTE DE CONFIRMATION DU SERVEUR**.

---

## Migrations Supabase (non destructrices)

> **IMPORTANT** : Ne jamais réexécuter `schema.sql` (qui contient des `DROP TABLE`) sur une base de production contenant des données.

Exécutez les migrations progressives dans **Supabase → SQL Editor**, dans l'ordre numérique :

1. `migrations/001_audit_and_rls_fix.sql` — Aligne les politiques RLS (`CAISSIER` sur `clients`, garde-fou `comptes`, `contrats_historique` et fonctions `sa_*`).
2. `migrations/002_clients_and_credit_enrichment.sql` — Ajoute les champs enrichis clients, épargne programmée/à objectif, revenus/charges crédit et personnalisation documentaire entreprise.
3. `migrations/003_documents_and_private_storage.sql` — Crée le bucket privé `client-docs` (URLs signées temporaires) et la table `client_documents`.
4. `migrations/004_caisse_clotures_and_frais.sql` — Crée la table immuable `clotures_caisse`.
5. `migrations/005_offline_idempotency_and_agences.sql` — Ajoute le suivi d'idempotence hors ligne et le module optionnel `agences`.
6. `migrations/006_client_emergency_contact.sql` — Ajoute les colonnes structurées du contact d'urgence (`contact_urgence_nom`, `lien`, `telephone`, `telephone_secondaire`, `adresse`, `note`, `consentement`), `statut`, le trigger de validation `clients_sanitize` et la rétrocompatibilité des anciennes fiches.

### Déploiement optionnel de l'Edge Function `admin-create-user`
```bash
supabase functions deploy admin-create-user
```
Si l'Edge Function n'est pas encore déployée, l'application bascule automatiquement sur le flux compatible v4.2 (`sbTmp.auth.signUp` + `register_profile`).

---

## Mode hors ligne (PWA + IndexedDB)

- Après une première connexion en ligne, l'App Shell est mis en cache par `sw.js` et les données autorisées sont sauvegardées dans IndexedDB (`ayifin_v8_local`).
- Au retour d'Internet, la file locale (`outbox`) rejoue automatiquement les opérations autorisées via les RPC serveur avec détection de conflits et idempotence.
- Les actions critiques (`PRET_APPROVE`, `PRET_REJECT`, `COMPTE_CLOSE`, `CLOTURE_CAISSE`) restent strictement bloquées hors ligne.

---

## Tests et vérification

```bash
npm install
npm run lint   # Vérification syntaxique de tous les fichiers JS
npm run build  # Vérification de build
npm test       # Suite automatisée financière, permissions & amortissement
```

---

## Déploiement GitHub Pages

1. Poussez les fichiers vers la branche publiée de votre dépôt GitHub (`.gitignore` exclut `node_modules/` et `bun.lock`).
2. Activez **Settings → Pages → Source: Deploy from a branch** (`main` / root).
3. Vérifiez dans **Supabase → Authentication → URL Configuration** que l'URL GitHub Pages est autorisée dans *Site URL* / *Redirect URLs*.

# coopsjb-api

❄️⚡ API pour périodes de pointes de la Coopérative d'électricité de Saint-Jean-Baptiste. https://www.coopsjb.com/

<a href="https://www.coopsjb.com/"><img src="https://www.coopsjb.com/wp-content/uploads/2024/09/logo_header_2024.png" alt="Coopérative d'électricité de Saint-Jean-Baptiste" height="80"></a>

API TypeScript qui reproduit le format des **événements de pointe d'Hydro-Québec** afin d'être consommée comme remplacement *drop-in* par des plugins prévus pour les données ouvertes d'Hydro-Québec — notamment [`Beat-YT/hydropeak-ha`](https://github.com/Beat-YT/hydropeak-ha) pour Home Assistant.

Les événements sont injectés à partir des courriels d'avis envoyés par la **[Coopérative d'électricité de Saint-Jean-Baptiste](https://www.coopsjb.com/)** (`info@coopsjb.com`), réacheminés vers un webhook entrant **Postmark**, analysés en français, puis persistés dans une base **SQLite** locale.

---

## Architecture

```
courriel "Avis / Pointes hivernales"
        │  (réacheminement vers Postmark Inbound)
        ▼
POST /inbound/postmark   ── analyse FR ──▶  SQLite  ◀── /pointeshivernales.json
                                                              ▲
                                                              │
                                                     hydropeak-ha (HA)
```

- **Express** sert deux endpoints qui calquent exactement les chemins d'Hydro-Québec.
- **better-sqlite3** stocke les événements (clé unique `offre + dateDebut + dateFin` → idempotence).
- **Le parseur** extrait la date française et chaque bloc `Matin` / `Soir` du corps texte du courriel; il calcule le bon décalage UTC (EST/EDT) avec `Intl.DateTimeFormat`.

---

## Pré-requis

- Node.js 20+
- Un domaine public + TLS (pour recevoir le webhook Postmark)
- Un compte Postmark avec un *Inbound Stream* configuré

---

## Installation

```bash
npm install
cp .env.example .env
# éditez .env (port, identifiants webhook, chemin DB)
# éditez config.toml (offres exposées, descriptions, fuseau horaire)
```

## Démarrage

```bash
# développement (rechargement à chaud)
npm run dev

# production
npm run build
npm start

# vérification de types
npm run typecheck

# tests unitaires du parseur
npm run test:parse

# amorçage de la base avec des événements connus
npm run seed
```

---

## Configuration

### `.env` — secrets et infrastructure

```
PORT=8080
HOST=0.0.0.0
DB_PATH=./data/peaks.sqlite
INBOUND_BASIC_USER=postmark
INBOUND_BASIC_PASS=changez-moi
INBOUND_TOKEN=               # optionnel — jeton ?token= dans l'URL Postmark
```

### `config.toml` — données métier

```toml
timezone = "America/Toronto"
offres_disponibles = ["TPC-DPC"]   # la Coop SJB n'offre que Flex D
default_offre = "TPC-DPC"          # tarif Flex D
default_secteur_client = "Residentiel"
season_start_month = 10            # 1er octobre — début de la saison exposée
season_start_day   = 1
season_end_month   = 5             # 1er mai (année suivante) — fin de la saison
season_end_day     = 1

[[offres_descriptions]]
offresdisponibles = "TPC-DPC"
type_clientele = "residentielle"
description_fr = "Tarif Flex D pour la clientèle au tarif D…"
doc_fr = "https://www.hydroquebec.com/residentiel/espace-clients/tarifs/tarif-flex-d.html"
doc_eng = "https://www.hydroquebec.com/residential/customer-space/rates/rate-flex-d.html"
debut = "2025-12-01"
fin = "2026-03-31"
```

---

## Endpoints exposés

| Méthode | Chemin | Rôle |
|---|---|---|
| `GET` | `/donnees-ouvertes/data/json/pointeshivernales.json` | Miroir Hydro-Québec (chemin exact) |
| `GET` | `/pointeshivernales.json` | Alias court du précédent |
| `GET` | `/api/explore/v2.1/catalog/datasets/evenements-de-pointe-offres-disponibles/records` | Miroir du catalogue des descriptions d'offres |
| `POST` | `/inbound/postmark` | Webhook entrant Postmark (Basic Auth + jeton) |
| `GET` | `/events` | Liste interne complète (debug) |
| `GET` | `/healthz` | Sonde de santé |

### Drop-in pour `hydropeak-ha`

Le plugin contient les URL Hydro-Québec en dur dans [`donnees_ouvertes.py`](https://github.com/Beat-YT/hydropeak-ha/blob/main/custom_components/hydropeak/donnees_ouvertes.py). Deux options:

1. **Fork du plugin** + remplacement des deux constantes par votre URL.
2. **Alias DNS / `/etc/hosts`** : faire pointer `donnees.solutions.hydroquebec.com` vers cette API. Nécessite un certificat TLS valide pour ce nom.

---

## Format Hydro-Québec — référence

Hydro-Québec publie en temps réel ses événements de pointe hivernale sous forme de **données ouvertes** à l'URL suivante:

> **<https://donnees.solutions.hydroquebec.com/donnees-ouvertes/data/json/pointeshivernales.json>**

Cette API est aussi documentée dans le portail des données ouvertes:

> <https://donnees.hydroquebec.com/explore/dataset/evenements-pointe/>

### Structure de la réponse

```json
{
  "offresDisponibles": ["CPC-D", "TPC-DPC", "GDP-Affaires", "OEA", "CPC-G", "TPC-GPC", "ENG01", "…"],
  "derniereExecution": ["2026-02-02 20:36:47"],
  "evenements": [
    {
      "offre": "TPC-DPC",
      "dateDebut": "2026-02-03T06:00:00-05:00",
      "dateFin":   "2026-02-03T10:00:00-05:00",
      "plageHoraire": "AM",
      "duree": "PT04H00MS",
      "secteurClient": "Residentiel"
    }
  ]
}
```

| Champ | Type | Domaine de valeurs | Notes |
|---|---|---|---|
| `offresDisponibles` | `string[]` | codes d'offres | Sert au formulaire de configuration du plugin. |
| `derniereExecution` | `string[]` | tableau d'**une** chaîne `YYYY-MM-DD HH:MM:SS` | Heure de Montréal, sans suffixe. **Non documenté** par Hydro. Empiriquement: horodatage du dernier rafraîchissement du jeu. Voir [§ Cycle saisonnier](#cycle-saisonnier). |
| `evenements[].offre` | `string` | `CPC-D`, `TPC-DPC`, `OEA`, `CPC-G`, `TPC-GPC`, `GDP-Affaires`, `ENG01`–`ENG20` | Code du tarif/programme. |
| `evenements[].dateDebut` | `string` | ISO 8601 avec décalage, ex. `2026-02-03T06:00:00-05:00` | EST en hiver, EDT après le 2e dim. de mars. |
| `evenements[].dateFin` | `string` | idem | |
| `evenements[].plageHoraire` | `"AM" \| "PM"` | | `AM` = matin (généralement 6 h–10 h), `PM` = soir (16 h–20 h). |
| `evenements[].duree` | `string` | format ISO 8601 *quirky* | Voir ci-dessous. |
| `evenements[].secteurClient` | `"Residentiel" \| "Affaires"` | | **Sans accent** (`Residentiel`, pas `Résidentiel`). |

### Le format `duree`

Hydro-Québec utilise une variante non-standard d'ISO 8601:

- **< 24 h**: `PT{HH}H{MM}MS` — ex. `PT04H00MS` pour 4 heures, `PT11H00MS` pour 11 heures. Le suffixe `MS` (au lieu du standard `M`) est une particularité du format Hydro et **doit être conservé** pour la compatibilité.
- **≥ 24 h**: `P{D}DT00H00MS` — ex. `P1DT00H00MS` pour 24 h, `P2DT00H00MS` pour 48 h. Utilisé pour certains engagements (`ENG*`) longue durée seulement.

`coopsjb-api` produit la première forme uniquement (les périodes Coop sont toutes < 24 h). Cette variante reste totalement compatible avec `hydropeak-ha`, qui n'analyse jamais le champ `duree`.

### Cycle saisonnier

La fiche officielle du jeu de données ([Hydro-Québec — Événements de pointe hivernale](https://donnees.hydroquebec.com/explore/dataset/evenements-pointe/information/)) borne explicitement la portée temporelle de chaque édition: par exemple **« December 1, 2025, to March 31, 2026 »** pour la saison en cours. Empiriquement:

- Le fichier JSON ne contient **que la saison en cours** — au moment de l'écriture, 288 événements du 10 nov. 2025 au 18 mars 2026; aucun de l'hiver précédent.
- Hydro ne publie **pas** de politique de rétention dans la fiche; la doc dit seulement *« Update frequency: depends on the option and program. »*
- Le champ `derniereExecution` n'est lui-même pas documenté.

Conclusion pratique: **le fichier vivant à cette URL est purgé / réécrit au début de chaque hiver**. Pour un historique multi-saisons, il faut puiser dans le portail Opendatasoft (`evenements-pointe`), pas dans le JSON.

`coopsjb-api` n'imite **pas** la purge saisonnière côté base de données: la table SQLite accumule indéfiniment. À la place, `/pointeshivernales.json` n'expose que les événements de la **saison courante**, définie dans `config.toml` par `season_start_month/day` et `season_end_month/day` (par défaut, du 1er octobre au 1er mai de l'année suivante). Hors saison, l'API retombe sur la dernière saison terminée — pratique pour que les plugins en aval ne se retrouvent pas avec une liste vide pendant l'été. Pour voir l'intégralité de la base, utiliser `/events`. Pour une vraie purge, supprimer manuellement les lignes ou recréer le fichier SQLite.

### Endpoint secondaire — descriptions d'offres

> <https://donnees.hydroquebec.com/api/explore/v2.1/catalog/datasets/evenements-de-pointe-offres-disponibles/records>

Format Opendatasoft Explore:

```json
{
  "total_count": 37,
  "results": [
    {
      "offresdisponibles": "TPC-DPC",
      "type_clientele": "residentielle",
      "description_fr": "Tarif Flex D pour la clientèle au tarif D…",
      "doc_fr":  "https://www.hydroquebec.com/…/tarif-flex-d.html",
      "doc_eng": "https://www.hydroquebec.com/…/rate-flex-d.html",
      "debut": "2025-12-01",
      "fin":   "2026-03-31"
    }
  ]
}
```

Filtre supporté par le plugin (et par cette API):

```
?where=debut<='2026-02-03' AND fin>='2026-02-03'
```

---

## Webhook Postmark entrant

1. Dans Postmark, créez un *Inbound Stream*.
2. Pointez l'adresse d'inbound (`xxx@inbound.postmarkapp.com`) comme destination de réacheminement de votre boîte (filtre Gmail / règle Outlook sur l'expéditeur `info@coopsjb.com` + sujet `Avis / Pointes hivernales`).
3. Configurez la *Webhook URL* du stream:
   ```
   https://coopsjb.example.com/inbound/postmark
   ```
4. Activez **Basic Auth** avec les valeurs `INBOUND_BASIC_USER` / `INBOUND_BASIC_PASS`. Optionnellement, ajoutez `?token=...` pointant sur `INBOUND_TOKEN`.

Le webhook accepte la charge JSON standard de Postmark et utilise `TextBody` en priorité (sinon `HtmlBody` converti en texte).

### Réponse du webhook

```json
{ "ok": true, "parsed": 2, "inserted": 2, "warnings": [] }
```

L'unicité `(offre, dateDebut, dateFin)` rend les ré-injections idempotentes — Postmark peut rejouer un courriel sans dupliquer l'événement.

---

## Amorçage manuel

Le script `npm run seed` insère un lot d'événements connus (modifiable dans `src/seed.ts`). La même contrainte d'unicité s'applique: relancer le script ne crée jamais de doublon.

```bash
DB_PATH=./data/test.sqlite npm run seed
```

---

## Limites connues

- **Cloud Postmark requis**. Pas d'IMAP/POP local — c'est un choix volontaire (Postmark gère DKIM, anti-spam, signature, etc.).
- **TLS requis** pour exposer le webhook publiquement (Postmark refusera HTTP simple).
- Le parseur cible le format précis des avis SJB. Un coop qui formaterait son courriel différemment nécessiterait une adaptation de `src/parser.ts`.
- Les événements `duree` ≥ 24 h ne sont pas générés (volontaire — pas dans le périmètre Coop).

---

## Avis

Ce projet a été **développé pour usage personnel** par un membre de la Coopérative d'électricité de Saint-Jean-Baptiste, à des fins de domotique privée. Il n'est ni officiel, ni endossé, ni affilié à la Coop SJB.

## Licence

[MIT](./LICENSE) — © 2026 Maxime Poulin

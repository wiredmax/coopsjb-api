# CLAUDE.md

Repère pour les sessions Claude Code dans ce dépôt. Lis ceci en premier avant de modifier quoi que ce soit.

## Vue d'ensemble

`coopsjb-api` reproduit l'API publique d'Hydro-Québec sur les **événements de pointe hivernale**, mais alimentée par les avis courriels de la **Coopérative d'électricité de Saint-Jean-Baptiste**. Le but est qu'un client comme [`Beat-YT/hydropeak-ha`](https://github.com/Beat-YT/hydropeak-ha) (Home Assistant) puisse pointer ici sans modification de code en aval.

Pile: **TypeScript / Node 20+ / Express / better-sqlite3 / @iarna/toml / dotenv**.

## Format Hydro-Québec — la référence

Source canonique:

> **<https://donnees.solutions.hydroquebec.com/donnees-ouvertes/data/json/pointeshivernales.json>**

Documentation Opendatasoft du jeu de données:

> <https://donnees.hydroquebec.com/explore/dataset/evenements-pointe/>

Forme exacte de la réponse:

```json
{
  "offresDisponibles": ["CPC-D", "TPC-DPC", "..."],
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

Points critiques à respecter pour rester *drop-in*:

- **Ordre des clés** dans chaque événement: `offre, dateDebut, dateFin, plageHoraire, duree, secteurClient`. Express préserve l'ordre d'insertion en JSON; n'ajoute pas de champ.
- **`derniereExecution` est un *tableau d'une chaîne***, pas une chaîne. Format `YYYY-MM-DD HH:MM:SS` heure de Montréal, **sans** suffixe de fuseau. Champ **non documenté** par Hydro; sémantiquement = horodatage du dernier rafraîchissement. On le calcule à partir de `MAX(created_at)` de la table `peak_events` (cf. `formatLastExecution` dans `routes.ts`).
- **`secteurClient`** : valeurs `"Residentiel"` ou `"Affaires"` — **sans accent** sur le `e`.
- **`plageHoraire`** : `"AM"` ou `"PM"` (pas `"matin"`/`"soir"`).
- **`dateDebut` / `dateFin`** : ISO 8601 avec décalage explicite (`-05:00` en EST, `-04:00` en EDT). Pas de `Z`, pas de millisecondes.
- **`duree`** : format Hydro non-standard `PT{HH}H{MM}MS` (oui, `MS` et non `M` — c'est ainsi). Variante longue: `P{D}DT00H00MS` pour ≥ 24 h. Ne corrige pas — préserve la quirk.
- Les événements sont triés par `dateDebut` croissant.

Endpoint secondaire (descriptions d'offres) — format Opendatasoft Explore:

> <https://donnees.hydroquebec.com/api/explore/v2.1/catalog/datasets/evenements-de-pointe-offres-disponibles/records>

```json
{ "total_count": 37, "results": [{ "offresdisponibles": "...", "type_clientele": "residentielle", "description_fr": "...", "doc_fr": "...", "doc_eng": "...", "debut": "YYYY-MM-DD", "fin": "YYYY-MM-DD" }] }
```

Le plugin `hydropeak-ha` filtre via:

```
?where=debut<='YYYY-MM-DD' AND fin>='YYYY-MM-DD'
```

## Disposition du code

```
src/
├── index.ts          ← bootstrap Express
├── config.ts         ← fusion .env + config.toml
├── db.ts             ← PeakStore (better-sqlite3)
├── parser.ts         ← analyse FR du corps de courriel
├── parser.test.ts    ← assertions sur le parseur (npm run test:parse)
├── routes.ts         ← endpoints + webhook Postmark
└── seed.ts           ← amorçage manuel (npm run seed)
config.toml           ← données métier (offres, descriptions)
.env                  ← secrets (port, DB, identifiants webhook)
```

## Conventions du projet

- **Compatibilité avant tout** : tout changement de la forme JSON exposée doit être validé contre le format Hydro (cf. section ci-dessus). Sinon on casse des plugins en aval.
- **Pas de migration de schéma sans plan** : la table `peak_events` a une contrainte d'unicité `(offre, date_debut, date_fin)` qui assure l'idempotence du webhook. Préserver cet invariant.
- **Décalages horaires** : ne *jamais* hardcoder `-05:00`. Utiliser `localToOffsetIso(tz, ...)` dans `parser.ts`, qui calcule le bon offset via `Intl.DateTimeFormat` (gère le passage EST → EDT au 2e dimanche de mars).
- **Pas de logs verbeux** : le parseur retourne des `warnings: string[]` plutôt que d'écrire sur `console`. Conserver ce pattern.
- **Auth webhook** : Basic Auth + jeton optionnel `?token=`. Si on relâche ces contrôles, n'importe qui peut empoisonner la base.

## Cycle saisonnier d'Hydro

La [fiche du jeu de données](https://donnees.hydroquebec.com/explore/dataset/evenements-pointe/information/) précise la portée temporelle de chaque saison (ex. *« December 1, 2025, to March 31, 2026 »*). Empiriquement, le JSON contient uniquement la saison courante — pas d'archives. **Hydro purge / réécrit le fichier au début de chaque hiver.** Aucune politique de rétention publiée.

`coopsjb-api` ne purge rien automatiquement. La table `peak_events` accumule indéfiniment. À la place, `/pointeshivernales.json` n'expose que la **saison courante**, calculée par `currentSeasonWindow()` dans `routes.ts` à partir des bornes `season_start_*` / `season_end_*` du `config.toml` (par défaut : 1er octobre → 1er mai de l'année suivante). Hors saison, on retombe sur la dernière saison terminée. La base complète reste accessible via `/events`. Si un jour il faut imiter la purge saisonnière côté DB, ajouter une tâche `cron` qui supprime les événements `dateFin < (saison - N)` — ne pas le faire silencieusement sans accord.

## Pièges connus

- **Heure d'été**: les événements de pointe Hydro ne tombent qu'en hiver, mais les avis Coop peuvent légalement aller jusqu'au 31 mars. Mi-mars peut traverser le passage à l'heure avancée (EDT, `-04:00`). Tester avec une date après le 2e dimanche de mars (ex. `18 mars 2026` produit `-04:00`).
- **`duree` "MS" suffixe**: ne pas "corriger" en `M` — Hydro génère bien `MS`. Voir `formatDuree()` dans `src/parser.ts`.
- **`secteurClient` sans accent**: `"Residentiel"` (Hydro), pas `"Résidentiel"`. Le défaut est dans `config.toml`.
- **Fenêtre saisonnière** : `/pointeshivernales.json` filtre via `currentSeasonWindow()` (par défaut, 1er oct. → 1er mai). Hors saison, on retombe sur la dernière saison terminée. Pour voir tout ce qui est en base sans filtrage, utiliser `/events`.
- **Postmark renvoie le même `MessageID`** sur les rejouements. La contrainte d'unicité protège, mais ne pas se baser sur `source_message_id` pour la déduplication.

## Recettes utiles

### Analyser un courriel à la main

```bash
npm run test:parse                 # exécute src/parser.test.ts
DB_PATH=./data/test.sqlite npm run seed   # ré-injecte les événements seed.ts
```

### Tester le webhook localement

```bash
npm run dev
curl -u postmark:changez-moi -X POST http://127.0.0.1:8080/inbound/postmark \
  -H 'Content-Type: application/json' \
  -d '{"MessageID":"x","Subject":"Avis / Pointes hivernales","TextBody":"Période de pointe pour le 3 février 2026 :\n  *   Matin : 6 h à 10 h"}'
```

### Comparer ma sortie avec Hydro

```bash
curl -s 'https://donnees.solutions.hydroquebec.com/donnees-ouvertes/data/json/pointeshivernales.json' \
  | python3 -m json.tool > /tmp/hq_real.json
curl -s http://127.0.0.1:8080/pointeshivernales.json | python3 -m json.tool
diff <(python3 -c "import json,sys; d=json.load(open('/tmp/hq_real.json')); print(list(d['evenements'][0].keys()))") \
     <(curl -s http://127.0.0.1:8080/pointeshivernales.json | python3 -c "import json,sys; d=json.load(sys.stdin); print(list(d['evenements'][0].keys()) if d['evenements'] else [])")
```

## Hors-périmètre

- Pas d'envoi de courriels (réception seulement).
- Pas d'IMAP/POP (c'est Postmark qui sniffe les courriels — choix volontaire).
- Pas de gestion d'authentification utilisateur (l'API est consommée par des plugins HA, pas des humains).
- Pas de communication directe avec les thermostats Sinopé. Cette API alimente `hydropeak-ha`, qui à son tour pilote des automations HA. Pour Sinopé Wi-Fi, voir le composant HACS [`claudegel/sinope-130`](https://github.com/claudegel/sinope-130) et son service `neviweb130.set_hvac_dr_options`.

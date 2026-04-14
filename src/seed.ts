import { loadConfig } from "./config.js";
import { PeakStore } from "./db.js";
import { parsePeakEmail } from "./parser.js";

// Chaque entrée reproduit ce qui arriverait en corps de courriel réacheminé.
// Les périodes partageant la même date sont regroupées dans un seul message
// (calque le format réel des avis de la Coop).
const NOTICES: Array<{ id: string; body: string }> = [
  {
    id: "seed-2026-02-03",
    body: `Période de pointe pour le 3 février 2026 :
  *   Matin : 6 h à 10 h`,
  },
  {
    id: "seed-2026-02-09",
    body: `Période de pointe pour le 9 février 2026 :
  *   Matin : 6 h à 10 h
  *   Soir : 16 h à 20 h`,
  },
  {
    id: "seed-2026-02-10",
    body: `Période de pointe pour le 10 février 2026 :
  *   Matin : 6 h à 10 h`,
  },
  {
    id: "seed-2026-03-02",
    body: `Période de pointe pour le 2 mars 2026 :
  *   Matin : 6 h à 10 h`,
  },
  {
    id: "seed-2026-03-03",
    body: `Période de pointe pour le 3 mars 2026 :
  *   Matin : 6 h à 10 h`,
  },
  {
    id: "seed-2026-03-18",
    body: `Période de pointe pour le 18 mars 2026 :
  *   Matin : 6 h à 10 h`,
  },
];

function main() {
  const cfg = loadConfig();
  const store = new PeakStore(cfg.dbPath);

  let parsed = 0;
  let inserted = 0;
  let skipped = 0;

  for (const notice of NOTICES) {
    const r = parsePeakEmail(notice.body, {
      timezone: cfg.timezone,
      defaultOffre: cfg.defaultOffre,
      defaultSecteurClient: cfg.defaultSecteurClient,
      sourceMessageId: notice.id,
    });
    if (r.warnings.length) console.warn(`${notice.id} warnings:`, r.warnings);
    for (const e of r.events) {
      parsed++;
      const { inserted: ins } = store.insertEvent(e);
      if (ins) {
        inserted++;
        console.log(
          `  + ${e.offre} ${e.dateDebut} → ${e.dateFin} (${e.plageHoraire})`,
        );
      } else {
        skipped++;
        console.log(
          `  = ${e.offre} ${e.dateDebut} → ${e.dateFin} (${e.plageHoraire}) [exists]`,
        );
      }
    }
  }

  console.log(`\nDB: ${cfg.dbPath}`);
  console.log(
    `Parsed: ${parsed}, Inserted: ${inserted}, Skipped (already present): ${skipped}`,
  );
}

main();

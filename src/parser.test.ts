import { parsePeakEmail, localToOffsetIso } from "./parser.js";

const sample = `Avis / Pointes hivernales

Bonjour,

Nous vous informons qu'une période de forte demande en électricité est prévue dans le cadre du tarif Flex D. Nous vous invitons à prévoir la réduction de votre consommation d'électricité.

Période de pointe pour le 3 février 2026 :

  *   Matin : 6 h à 10 h

Merci de faire partie de notre groupe test Flex D et de contribuer à l'innovation de votre Coopérative d'électricité !
`;

const result = parsePeakEmail(sample, {
  timezone: "America/Toronto",
  defaultOffre: "TPC-DPC",
  defaultSecteurClient: "Residentiel",
  sourceMessageId: "test-1",
});

console.log("warnings:", result.warnings);
console.log("events:", JSON.stringify(result.events, null, 2));

const expectedDebut = "2026-02-03T06:00:00-05:00";
const expectedFin = "2026-02-03T10:00:00-05:00";
const e = result.events[0];
if (!e) throw new Error("no events parsed");
if (e.dateDebut !== expectedDebut) throw new Error(`bad debut: ${e.dateDebut}`);
if (e.dateFin !== expectedFin) throw new Error(`bad fin: ${e.dateFin}`);
if (e.plageHoraire !== "AM") throw new Error(`bad plage: ${e.plageHoraire}`);
if (e.duree !== "PT04H00MS") throw new Error(`bad duree: ${e.duree}`);

// Échantillon avec deux périodes (Matin + Soir).
const both = `Période de pointe pour le 15 décembre 2025 :
  *   Matin : 6 h à 9 h
  *   Soir : 16 h à 20 h`;
const r2 = parsePeakEmail(both, {
  timezone: "America/Toronto",
  defaultOffre: "TPC-DPC",
  defaultSecteurClient: "Residentiel",
});
if (r2.events.length !== 2) throw new Error(`expected 2 events, got ${r2.events.length}`);
if (r2.events[0].plageHoraire !== "AM") throw new Error("first should be AM");
if (r2.events[1].plageHoraire !== "PM") throw new Error("second should be PM");

// HAE vs HNE — en juillet, le décalage doit être -04:00 (heure avancée).
const summer = localToOffsetIso("America/Toronto", 2026, 7, 15, 12, 0);
if (!summer.endsWith("-04:00")) throw new Error(`expected summer offset -04:00, got ${summer}`);

console.log("OK — all parser assertions passed");

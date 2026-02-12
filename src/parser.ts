import type { PeakEventInput } from "./db.js";

const FRENCH_MONTHS: Record<string, number> = {
  janvier: 1,
  fevrier: 2,
  février: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  aout: 8,
  août: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  décembre: 12,
  decembre: 12,
};

// « Matin » → AM. Tout le reste de la journée → PM. Hydro étiquette pareil.
function plageFromLabel(label: string): "AM" | "PM" {
  const norm = stripDiacritics(label).toLowerCase();
  if (norm.startsWith("matin")) return "AM";
  return "PM";
}

function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Construit « YYYY-MM-DDTHH:MM:SS±HH:MM » représentant une heure murale dans
// le fuseau `tz`. Calcule le bon décalage UTC pour cet instant — gère
// correctement le passage HNE ↔ HAE.
export function localToOffsetIso(
  tz: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute);
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date(utcGuess));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const asLocalMs = Date.UTC(
    Number(get("year")),
    Number(get("month")) - 1,
    Number(get("day")),
    Number(get("hour") === "24" ? "0" : get("hour")),
    Number(get("minute")),
  );
  const offsetMin = (utcGuess - asLocalMs) / 60000;
  const sign = offsetMin >= 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  const oh = String(Math.floor(abs / 60)).padStart(2, "0");
  const om = String(abs % 60).padStart(2, "0");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00${sign}${oh}:${om}`;
}

// La charge utile d'Hydro utilise « PT{HH}H{MM}MS » (oui, avec le `S` en
// trop — étrange, mais c'est bel et bien ce que produit l'API réelle).
// On le reproduit tel quel pour rester compatible avec le plugin.
function formatDuree(startH: number, startM: number, endH: number, endM: number): string {
  const totalStart = startH * 60 + startM;
  const totalEnd = endH * 60 + endM;
  const diff = totalEnd - totalStart;
  const hh = String(Math.floor(diff / 60)).padStart(2, "0");
  const mm = String(diff % 60).padStart(2, "0");
  return `PT${hh}H${mm}MS`;
}

export interface ParseOptions {
  timezone: string;
  defaultOffre: string;
  defaultSecteurClient: string;
  sourceMessageId?: string | null;
}

export interface ParsedEmail {
  events: PeakEventInput[];
  warnings: string[];
}

const DATE_RE = new RegExp(
  String.raw`(?:le\s+)?(\d{1,2})\s+(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)\s+(\d{4})`,
  "i",
);

const PERIOD_RE = new RegExp(
  // Étiquette « : » HeureDébut « h » [MinDébut] séparateur HeureFin « h » [MinFin]
  String.raw`(matin|apr[èe]s\s*-?\s*midi|soir(?:[ée]e)?)\s*:?\s*(\d{1,2})\s*h\s*(\d{2})?\s*(?:à|a|-|—|–|to)\s*(\d{1,2})\s*h\s*(\d{2})?`,
  "gi",
);

/**
 * Analyse le corps d'un courriel « Avis / Pointes hivernales » réacheminé
 * et retourne un événement de pointe par bloc de période détecté
 * (Matin, Soir, …).
 *
 * Le corps doit être en texte brut (le champ `TextBody` du webhook entrant
 * de Postmark est idéal — quoted-printable déjà décodé, HTML retiré).
 */
export function parsePeakEmail(body: string, opts: ParseOptions): ParsedEmail {
  const events: PeakEventInput[] = [];
  const warnings: string[] = [];

  if (!body || !body.trim()) {
    return { events, warnings: ["empty body"] };
  }

  const dateMatch = body.match(DATE_RE);
  if (!dateMatch) {
    return { events, warnings: ["no French date found"] };
  }

  const day = Number(dateMatch[1]);
  const monthKey = stripDiacritics(dateMatch[2]).toLowerCase();
  const month = FRENCH_MONTHS[monthKey] ?? FRENCH_MONTHS[dateMatch[2].toLowerCase()];
  const year = Number(dateMatch[3]);
  if (!month) {
    warnings.push(`unknown month: ${dateMatch[2]}`);
    return { events, warnings };
  }

  // On cherche les périodes après la date détectée, pour ne pas attraper
  // par accident des périodes mentionnées plus haut dans le courriel
  // (p. ex. l'historique d'avis antérieurs cités en réponse).
  const periodRegion = body.slice(dateMatch.index! + dateMatch[0].length);

  PERIOD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PERIOD_RE.exec(periodRegion)) !== null) {
    const label = m[1];
    const sh = Number(m[2]);
    const sm = Number(m[3] ?? 0);
    const eh = Number(m[4]);
    const em = Number(m[5] ?? 0);
    if (eh <= sh && !(eh === sh && em > sm)) {
      warnings.push(`skipped period with non-positive duration: ${m[0]}`);
      continue;
    }
    const dateDebut = localToOffsetIso(opts.timezone, year, month, day, sh, sm);
    const dateFin = localToOffsetIso(opts.timezone, year, month, day, eh, em);
    events.push({
      offre: opts.defaultOffre,
      dateDebut,
      dateFin,
      plageHoraire: plageFromLabel(label),
      duree: formatDuree(sh, sm, eh, em),
      secteurClient: opts.defaultSecteurClient,
      sourceMessageId: opts.sourceMessageId ?? null,
    });
  }

  if (events.length === 0) {
    warnings.push("date matched but no period block found");
  }

  return { events, warnings };
}

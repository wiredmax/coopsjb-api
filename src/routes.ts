import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import type { AppConfig } from "./config.js";
import type { PeakStore, PeakEventRow } from "./db.js";
import { parsePeakEmail, localToOffsetIso } from "./parser.js";

interface PostmarkInbound {
  MessageID?: string;
  Subject?: string;
  TextBody?: string;
  HtmlBody?: string;
  StrippedTextReply?: string;
}

function rowToEvent(r: PeakEventRow) {
  return {
    offre: r.offre,
    dateDebut: r.date_debut,
    dateFin: r.date_fin,
    plageHoraire: r.plage_horaire,
    duree: r.duree,
    secteurClient: r.secteur_client,
  };
}

// Hydro publie `derniereExecution` à l'heure locale de Montréal, format
// « YYYY-MM-DD HH:MM:SS » (sans suffixe de fuseau). On reproduit exactement
// le même format pour une parité octet-à-octet avec leur charge utile.
function formatLastExecution(isoUtc: string | null, tz: string): string {
  const d = isoUtc ? new Date(isoUtc) : new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")} ${hour}:${get("minute")}:${get("second")}`;
}

// Détermine la fenêtre saisonnière courante (p. ex. 1er oct. → 1er mai).
// Hors saison, on retombe sur la dernière saison terminée pour rester utile
// pendant l'été (la base contient encore les événements de l'hiver passé).
function currentSeasonWindow(cfg: AppConfig): { sinceIso: string; untilIso: string } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: cfg.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = fmt.formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const todayY = get("year");
  const todayM = get("month");
  const todayD = get("day");

  // Année de début de la saison applicable. Si on est passé le 1er octobre
  // de cette année, la saison a commencé cette année; sinon, l'an dernier.
  const pastSeasonStart =
    todayM > cfg.seasonStartMonth ||
    (todayM === cfg.seasonStartMonth && todayD >= cfg.seasonStartDay);
  const seasonYear = pastSeasonStart ? todayY : todayY - 1;
  const endYear =
    cfg.seasonEndMonth < cfg.seasonStartMonth ? seasonYear + 1 : seasonYear;

  const sinceIso = localToOffsetIso(
    cfg.timezone,
    seasonYear,
    cfg.seasonStartMonth,
    cfg.seasonStartDay,
    0,
    0,
  );
  // Borne supérieure inclusive : fin de journée du 1er mai pour ne pas
  // exclure un événement qui tomberait pile à la frontière.
  const untilIso = localToOffsetIso(
    cfg.timezone,
    endYear,
    cfg.seasonEndMonth,
    cfg.seasonEndDay,
    23,
    59,
  );
  return { sinceIso, untilIso };
}

function htmlToText(html: string): string {
  // Conversion HTML → texte rapide et sans dépendance. Suffisante pour les
  // avis simples basés sur des tableaux que l'on reçoit — retire les
  // balises, décode une poignée d'entités HTML.
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<\/?(p|div|tr|td|th|li|ul|ol|table|br|h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&#8216;|&lsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
}

function buildInboundAuth(cfg: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (cfg.inboundToken) {
      const t = req.query.token;
      if (typeof t !== "string" || t !== cfg.inboundToken) {
        return res.status(401).json({ error: "bad token" });
      }
    }
    if (cfg.inboundBasicUser && cfg.inboundBasicPass) {
      const header = req.header("authorization") ?? "";
      const expected =
        "Basic " +
        Buffer.from(`${cfg.inboundBasicUser}:${cfg.inboundBasicPass}`).toString("base64");
      if (header !== expected) {
        return res.status(401).json({ error: "bad credentials" });
      }
    }
    next();
  };
}

export function buildRouter(cfg: AppConfig, store: PeakStore): Router {
  const r = Router();

  // ---- Miroir de donnees.solutions.hydroquebec.com -----------------------
  // Le plugin frappe ce chemin exact; en l'exposant à la racine, un alias
  // d'hôte (donnees.solutions.hydroquebec.com → ce serveur) en fait un
  // remplacement *drop-in*.
  const pointesHandler = (_req: Request, res: Response) => {
    const { sinceIso, untilIso } = currentSeasonWindow(cfg);
    const rows = store.listEvents({ sinceIso, untilIso });
    // On respecte la sémantique d'Hydro : horodatage de la plus récente
    // écriture du jeu de données. Pour nous, c'est la dernière insertion
    // issue d'un courriel entrant. À défaut (table vide), on retombe sur
    // « maintenant » — équivalent du « le batch vient de tourner » d'Hydro.
    const stamp = formatLastExecution(store.lastInsertedAt(), cfg.timezone);
    res.json({
      offresDisponibles: cfg.offresDisponibles,
      derniereExecution: [stamp],
      evenements: rows.map(rowToEvent),
    });
  };
  r.get("/donnees-ouvertes/data/json/pointeshivernales.json", pointesHandler);
  // Alias court, pratique quand on n'a pas envie de simuler le long chemin.
  r.get("/pointeshivernales.json", pointesHandler);

  // ---- Miroir de l'API Explore de donnees.hydroquebec.com ----------------
  // Le plugin filtre via `where=debut<='YYYY-MM-DD' AND fin>='YYYY-MM-DD'`.
  // On gère ce prédicat exact; tout le reste passe sans filtrage.
  const offresHandler = (req: Request, res: Response) => {
    const where = typeof req.query.where === "string" ? req.query.where : "";
    let results = cfg.offresDescriptions;
    const m = where.match(
      /debut\s*<=\s*'(\d{4}-\d{2}-\d{2})'\s+AND\s+fin\s*>=\s*'(\d{4}-\d{2}-\d{2})'/i,
    );
    if (m) {
      const before = m[1];
      const after = m[2];
      results = results.filter((o) => o.debut <= before && o.fin >= after);
    }
    res.json({ total_count: results.length, results });
  };
  r.get(
    "/api/explore/v2.1/catalog/datasets/evenements-de-pointe-offres-disponibles/records",
    offresHandler,
  );

  // ---- Webhook entrant Postmark ------------------------------------------
  // Configurer le *Inbound Stream* de Postmark pour qu'il fasse un POST ici.
  // On utilise `TextBody` en priorité, sinon repli sur `HtmlBody` → texte.
  r.post("/inbound/postmark", buildInboundAuth(cfg), (req: Request, res: Response) => {
    const payload = req.body as PostmarkInbound;
    if (!payload || typeof payload !== "object") {
      return res.status(400).json({ error: "expected JSON body" });
    }

    const text =
      (payload.TextBody && payload.TextBody.trim()) ||
      (payload.HtmlBody && htmlToText(payload.HtmlBody)) ||
      "";

    const parsed = parsePeakEmail(text, {
      timezone: cfg.timezone,
      defaultOffre: cfg.defaultOffre,
      defaultSecteurClient: cfg.defaultSecteurClient,
      sourceMessageId: payload.MessageID ?? null,
    });

    let inserted = 0;
    for (const e of parsed.events) {
      if (store.insertEvent(e).inserted) inserted++;
    }

    res.json({
      ok: true,
      parsed: parsed.events.length,
      inserted,
      warnings: parsed.warnings,
    });
  });

  // Petits utilitaires d'exploitation — hors du périmètre Hydro mais pratiques.
  r.get("/healthz", (_req, res) => res.json({ ok: true }));
  r.get("/events", (_req, res) => res.json(store.listEvents().map(rowToEvent)));

  return r;
}

import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export interface PeakEventRow {
  id: number;
  offre: string;
  date_debut: string;
  date_fin: string;
  plage_horaire: "AM" | "PM";
  duree: string;
  secteur_client: string;
  source_message_id: string | null;
  created_at: string;
}

export interface PeakEventInput {
  offre: string;
  dateDebut: string;
  dateFin: string;
  plageHoraire: "AM" | "PM";
  duree: string;
  secteurClient: string;
  sourceMessageId?: string | null;
}

export class PeakStore {
  private db: Database.Database;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS peak_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        offre TEXT NOT NULL,
        date_debut TEXT NOT NULL,
        date_fin TEXT NOT NULL,
        plage_horaire TEXT NOT NULL CHECK (plage_horaire IN ('AM','PM')),
        duree TEXT NOT NULL,
        secteur_client TEXT NOT NULL,
        source_message_id TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        UNIQUE (offre, date_debut, date_fin)
      );
      CREATE INDEX IF NOT EXISTS idx_peak_events_debut ON peak_events(date_debut);
    `);
  }

  insertEvent(e: PeakEventInput): { inserted: boolean } {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO peak_events
        (offre, date_debut, date_fin, plage_horaire, duree, secteur_client, source_message_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const r = stmt.run(
      e.offre,
      e.dateDebut,
      e.dateFin,
      e.plageHoraire,
      e.duree,
      e.secteurClient,
      e.sourceMessageId ?? null,
    );
    return { inserted: r.changes > 0 };
  }

  listEvents(opts: { sinceIso?: string; untilIso?: string } = {}): PeakEventRow[] {
    const conds: string[] = [];
    const params: string[] = [];
    if (opts.sinceIso) {
      conds.push("date_debut >= ?");
      params.push(opts.sinceIso);
    }
    if (opts.untilIso) {
      conds.push("date_debut <= ?");
      params.push(opts.untilIso);
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT * FROM peak_events ${where} ORDER BY date_debut ASC`)
      .all(...params) as PeakEventRow[];
  }

  /** Horodatage de la dernière insertion, ISO-8601 UTC; `null` si la table est vide. */
  lastInsertedAt(): string | null {
    const row = this.db
      .prepare(`SELECT MAX(created_at) AS ts FROM peak_events`)
      .get() as { ts: string | null };
    return row.ts ?? null;
  }
}

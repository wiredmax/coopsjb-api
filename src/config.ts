import fs from "node:fs";
import path from "node:path";
import toml from "@iarna/toml";
import "dotenv/config";

export interface OffreDescription {
  offresdisponibles: string;
  type_clientele: string;
  description_fr: string;
  doc_fr: string;
  doc_eng: string;
  debut: string;
  fin: string;
}

export interface AppConfig {
  port: number;
  host: string;
  dbPath: string;
  inboundBasicUser: string | null;
  inboundBasicPass: string | null;
  inboundToken: string | null;

  timezone: string;
  offresDisponibles: string[];
  defaultOffre: string;
  defaultSecteurClient: string;
  seasonStartMonth: number;
  seasonStartDay: number;
  seasonEndMonth: number;
  seasonEndDay: number;
  offresDescriptions: OffreDescription[];
}

interface TomlShape {
  timezone?: string;
  offres_disponibles?: string[];
  default_offre?: string;
  default_secteur_client?: string;
  season_start_month?: number;
  season_start_day?: number;
  season_end_month?: number;
  season_end_day?: number;
  offres_descriptions?: OffreDescription[];
}

function readToml(file: string): TomlShape {
  if (!fs.existsSync(file)) {
    throw new Error(`config TOML not found at ${file}`);
  }
  return toml.parse(fs.readFileSync(file, "utf8")) as TomlShape;
}

export function loadConfig(): AppConfig {
  const configPath = path.resolve(process.env.CONFIG_PATH ?? "./config.toml");
  const t = readToml(configPath);

  const cfg: AppConfig = {
    port: Number(process.env.PORT ?? 8080),
    host: process.env.HOST ?? "0.0.0.0",
    dbPath: path.resolve(process.env.DB_PATH ?? "./data/peaks.sqlite"),
    inboundBasicUser: process.env.INBOUND_BASIC_USER || null,
    inboundBasicPass: process.env.INBOUND_BASIC_PASS || null,
    inboundToken: process.env.INBOUND_TOKEN || null,

    timezone: t.timezone ?? "America/Toronto",
    offresDisponibles: t.offres_disponibles ?? ["TPC-DPC"],
    defaultOffre: t.default_offre ?? "TPC-DPC",
    defaultSecteurClient: t.default_secteur_client ?? "Residentiel",
    seasonStartMonth: t.season_start_month ?? 10,
    seasonStartDay: t.season_start_day ?? 1,
    seasonEndMonth: t.season_end_month ?? 5,
    seasonEndDay: t.season_end_day ?? 1,
    offresDescriptions: t.offres_descriptions ?? [],
  };

  return cfg;
}

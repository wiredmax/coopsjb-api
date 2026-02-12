import express from "express";
import { loadConfig } from "./config.js";
import { PeakStore } from "./db.js";
import { buildRouter } from "./routes.js";

function main() {
  const cfg = loadConfig();
  const store = new PeakStore(cfg.dbPath);

  const app = express();
  app.disable("x-powered-by");
  // Les charges utiles entrantes de Postmark peuvent être grosses (courriel
  // brut + pièces jointes). 10 Mo dépasse largement la limite documentée
  // par Postmark (~10 Mo en plafond strict).
  app.use(express.json({ limit: "10mb" }));

  app.use(buildRouter(cfg, store));

  app.listen(cfg.port, cfg.host, () => {
    console.log(`coopsjb-api listening on http://${cfg.host}:${cfg.port}`);
    console.log(`  db: ${cfg.dbPath}`);
    console.log(`  tz: ${cfg.timezone}`);
    console.log(`  default offre: ${cfg.defaultOffre}`);
  });
}

main();

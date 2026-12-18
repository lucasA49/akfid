// Point de départ : prépare la base, puis lance le site.
import { config } from './config.js';
import { closeDb, initDb } from './db/index.js';
import { createApp } from './app.js';
import { startPrivacyTasks } from './services/privacy.js';

await initDb();
await startPrivacyTasks(); // chiffre les coordonnées encore en clair, purge les cartes inactives depuis 3 ans
const server = createApp().listen(config.port, () => {
  console.log(`Serveur prêt : ${config.baseUrl}`);
  console.log(`Base de données : ${config.databaseUrl ? 'PostgreSQL' : `PostgreSQL embarqué (${config.pgliteDir})`}`);
  console.log(`Apple Wallet : ${config.apple.enabled ? 'activé' : 'non configuré'}`);
  console.log(`Google Wallet : ${config.google.enabled ? 'activé' : 'non configuré'}`);
  if (config.apple.enabled && !config.https) {
    console.warn('Attention : BASE_URL n’est pas en https, les cartes Apple ne se mettront pas à jour automatiquement.');
  }
});

// Arrêt propre (Ctrl+C, redémarrage par l'hébergeur).
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
    closeDb().finally(() => process.exit(0));
  });
}

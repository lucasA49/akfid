// La base embarquée (PGlite) ne supporte qu'UN programme à la fois : si le site tourne,
// une commande qui ouvre la base en même temps peut l'abîmer. On refuse donc de continuer.
import net from 'node:net';
import { config } from '../src/config.js';

export async function ensureSiteStopped(): Promise<void> {
  if (config.databaseUrl) return; // vrai serveur PostgreSQL : plusieurs programmes, aucun souci
  const running = await new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: config.port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
  if (running) {
    console.error(
      `\nLe site tourne encore (port ${config.port}). Arrêtez-le d'abord avec Ctrl + C dans son terminal,\n` +
        'puis relancez cette commande. (La base locale ne peut pas être ouverte par deux programmes à la fois.)\n',
    );
    process.exit(1);
  }
}

// Importé en premier par chaque test : base en mémoire, Wallet désactivés, rien de réel n'est touché.
process.env.PGLITE_DIR = 'memory://';
process.env.DATABASE_URL = '';
process.env.MIGRATION_DATABASE_URL = '';
process.env.BASE_URL ??= 'http://localhost:3000';
process.env.APPLE_PASS_TYPE_ID ??= '';
process.env.GOOGLE_ISSUER_ID ??= '';

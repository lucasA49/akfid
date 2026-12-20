// Vérifie la configuration Google Wallet : npm run google
// Lit GOOGLE_ISSUER_ID et le compte de service (fichier ou GOOGLE_SERVICE_ACCOUNT_JSON) dans .env.
import { config } from '../src/config.js';
import { checkGoogleAccess } from '../src/wallet/google.js';

if (!config.google.enabled) {
  console.log('Google Wallet n’est pas configuré : remplissez GOOGLE_ISSUER_ID et le compte de service dans .env.');
  process.exit(1);
}
const result = await checkGoogleAccess();
console.log(result.ok ? `✅ ${result.message}` : `❌ ${result.message}`);
process.exit(result.ok ? 0 : 1);

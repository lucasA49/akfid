// Phase 3 : faux comptes Stripe et caisses (aucune vraie requête ne part : fetch est intercepté dans le test).
process.env.STRIPE_SECRET_KEY = 'sk_test_faux';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_faux';
process.env.STRIPE_PRICE_STARTER = 'price_starter';
process.env.STRIPE_PRICE_PRO = 'price_pro';
process.env.TRIAL_DAYS = '30';
process.env.SQUARE_APP_ID = 'sq-app';
process.env.SQUARE_APP_SECRET = 'sq-secret';
process.env.SQUARE_WEBHOOK_KEY = 'sq-webhook-key';
process.env.ZETTLE_CLIENT_ID = 'zt-client';
process.env.ZETTLE_CLIENT_SECRET = 'zt-secret';
process.env.SUMUP_CLIENT_ID = 'su-client';
process.env.SUMUP_CLIENT_SECRET = 'su-secret';
process.env.GERANT_2FA = 'facultatif';

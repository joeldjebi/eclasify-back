// Importé en premier par test/communications.e2e-spec.ts : la configuration est lue dès
// l'import de AppModule. La file des campagnes tourne ici, avec un débit rapide mais mesurable.
process.env.MAIL_CAMPAIGN_WORKER = 'true';
process.env.MAIL_CAMPAIGN_INTERVAL_MS = '150';

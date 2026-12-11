import 'dotenv/config';

// Les tests e2e utilisent la base de test, jamais la base de développement
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;

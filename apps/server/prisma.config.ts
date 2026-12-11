import { defineConfig } from 'prisma/config';

// Valeur par défaut : la base de docker-compose.yml (identifiants de développement uniquement).
const DEV_DATABASE_URL = 'postgresql://lineup:lineup@localhost:5433/lineup';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? DEV_DATABASE_URL },
});

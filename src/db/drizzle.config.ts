import dotenv from 'dotenv';
import { defineConfig } from 'drizzle-kit';

dotenv.config();

export default defineConfig({
  schema: './src/db/schema.ts',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials: {
    host: process.env.SQL_HOST ?? '',
    user: process.env.SQL_ADMIN_USER ?? '',
    password: process.env.SQL_ADMIN_PASSWORD ?? '',
    database: process.env.SQL_DB_NAME ?? '',
    ssl:
      process.env.SQL_SSL === 'require'
        ? { rejectUnauthorized: false }
        : process.env.SQL_SSL === 'true'
          ? process.env.SQL_SSL_REJECT_UNAUTHORIZED?.trim().toLowerCase() === 'false'
            ? { rejectUnauthorized: false }
            : { rejectUnauthorized: true }
          : false,
  },
});

import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { Pool } = pg;
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error('DATABASE_URL is missing. Copy .env.example to .env and add your Neon connection string.');
  process.exit(1);
}

const pool = new Pool({ connectionString });

try {
  const migration = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await pool.query(migration);
  console.log('Neon schema is up to date.');
} catch (error) {
  console.error('Database migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}

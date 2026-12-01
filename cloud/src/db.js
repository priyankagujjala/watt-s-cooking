import pg from 'pg';

const { Pool } = pg;

/**
 * Create a PostgreSQL connection pool from config.db.
 */
export function createPool(dbConfig) {
  if (dbConfig.connectionString) {
    return new Pool({
      connectionString: dbConfig.connectionString,
      ssl: dbConfig.ssl || false,
    });
  }
  return new Pool({
    host: dbConfig.host,
    port: dbConfig.port,
    database: dbConfig.database,
    user: dbConfig.user,
    password: dbConfig.password,
    ssl: dbConfig.ssl || false,
  });
}

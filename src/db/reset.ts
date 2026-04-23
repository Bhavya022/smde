import { Pool } from 'pg';
import { config } from 'dotenv';

config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

async function reset() {
  const client = await pool.connect();
  try {
    console.log('Resetting database...');
    
    await client.query(`
      DROP TABLE IF EXISTS rate_limits CASCADE;
      DROP TABLE IF EXISTS extraction_cache CASCADE;
      DROP TABLE IF EXISTS validations CASCADE;
      DROP TABLE IF EXISTS jobs CASCADE;
      DROP TABLE IF EXISTS extractions CASCADE;
      DROP TABLE IF EXISTS sessions CASCADE;
    `);
    
    console.log('✓ Database reset successfully');
  } catch (error) {
    console.error('✗ Reset failed:', error);
    throw error;
  } finally {
    client.release();
  }
}

reset()
  .catch(console.error)
  .finally(() => pool.end());

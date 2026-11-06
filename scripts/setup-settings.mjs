import { neon } from '@neondatabase/serverless';
import dotenv from 'dotenv';
dotenv.config();

const dbUrl = process.env.DATABASE_URL || 'postgresql://neondb_owner:npg_5dA7pSOiurQU@ep-frosty-bonus-ao4w6mpu-pooler.c-2.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require';
const sql = neon(dbUrl);

async function main() {
  await sql`
    CREATE TABLE IF NOT EXISTS system_settings (
      key VARCHAR(100) PRIMARY KEY,
      value TEXT,
      "updatedAt" TIMESTAMP DEFAULT NOW()
    )
  `;
  await sql`
    INSERT INTO system_settings (key, value)
    VALUES ('allow_registration', 'true')
    ON CONFLICT (key) DO NOTHING
  `;
  const rows = await sql`SELECT * FROM system_settings`;
  console.log('✅ system_settings table ready:', rows);
}

main().catch(console.error);


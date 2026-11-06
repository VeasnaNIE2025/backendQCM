/**
 * Sync (copy) a MySQL/MariaDB database from a SOURCE server to a LOCAL database.
 *
 * Typical use: pull the live Railway MySQL data down to XAMPP MySQL/MariaDB,
 * so the local environment matches the server exactly (schema + data).
 *
 * Usage (PowerShell / Bash, from the backend folder):
 *   SRC_HOST=switchyard.proxy.rlwy.net SRC_PORT=12345 SRC_USER=root \
 *   SRC_PASSWORD=xxxx SRC_DB=railway TARGET_DB=railway node scripts/sync-db.js
 *
 * Or with a full URL:
 *   SRC_URL="mysql://root:xxxx@switchyard.proxy.rlwy.net:12345/railway" node scripts/sync-db.js
 *
 * Env vars:
 *   SOURCE : SRC_URL  or  SRC_HOST / SRC_PORT / SRC_USER / SRC_PASSWORD / SRC_DB
 *   TARGET : TARGET_HOST (127.0.0.1) / TARGET_PORT (3306) / TARGET_USER (root) /
 *            TARGET_PASSWORD ('') / TARGET_DB (default: SRC_DB)
 *
 * Flags:
 *   --tables=users,questions   copy only these tables
 *   --dry-run                  show what would be copied, change nothing
 *   --keep                     do not DROP existing target tables (only insert missing schema)
 *   --allow-remote-target      allow a non-local TARGET_HOST (dangerous)
 *
 * Notes:
 *  - The target tables are dropped and re-created from the source `SHOW CREATE TABLE`,
 *    then data is copied in batches of 500 rows (utf8mb4 safe, Khmer text preserved).
 *  - Column values are read with dateStrings/bigNumberStrings so nothing is re-formatted.
 */

const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(`--${name}`);
const getArg = (name) => {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3) : undefined;
};

const DRY_RUN = hasFlag('dry-run');
const VERIFY = hasFlag('verify');
const KEEP = hasFlag('keep');
const ALLOW_REMOTE_TARGET = hasFlag('allow-remote-target');
const ONLY_TABLES = getArg('tables')
  ? getArg('tables').split(',').map((t) => t.trim()).filter(Boolean)
  : null;

function parseUrl(url) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port) || 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, '')
  };
}

function buildConfig(prefix, fallback = {}) {
  const url = process.env[`${prefix}_URL`];
  if (url) return { ...parseUrl(url), ...fallback };
  return {
    host: process.env[`${prefix}_HOST`] || fallback.host,
    port: Number(process.env[`${prefix}_PORT`] || fallback.port || 3306),
    user: process.env[`${prefix}_USER`] || fallback.user,
    password: process.env[`${prefix}_PASSWORD`] ?? fallback.password ?? '',
    database: process.env[`${prefix}_DB`] || fallback.database
  };
}

const source = buildConfig('SRC');
const target = buildConfig('TARGET', {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: '',
  database: source.database
});

const missing = [];
if (!source.host) missing.push('SRC_HOST (or SRC_URL)');
if (!source.user) missing.push('SRC_USER');
if (!source.database) missing.push('SRC_DB');
if (missing.length) {
  console.error(`❌ Missing source settings: ${missing.join(', ')}`);
  console.error('   Example: SRC_URL="mysql://root:pass@host:port/railway" npm run db:sync');
  process.exit(1);
}

const isLocalHost = ['127.0.0.1', 'localhost', '::1'].includes(target.host);
if (!isLocalHost && !ALLOW_REMOTE_TARGET) {
  console.error(`❌ Refusing to wipe a non-local target (${target.host}).`);
  console.error('   Add --allow-remote-target if you really mean it.');
  process.exit(1);
}

const baseOptions = {
  charset: 'utf8mb4',
  dateStrings: true,
  supportBigNumbers: true,
  bigNumberStrings: true,
  multipleStatements: false
};

// MySQL 8/9 collations & clauses that MariaDB (XAMPP) does not understand
function sanitizeDdl(ddl) {
  return ddl
    .replace(/utf8mb4_0900_ai_ci/gi, 'utf8mb4_general_ci')
    .replace(/utf8mb4_0900_as_cs/gi, 'utf8mb4_general_ci')
    .replace(/utf8mb4_0900_as_ci/gi, 'utf8mb4_general_ci')
    .replace(/utf8mb4_0900_bin/gi, 'utf8mb4_bin')
    .replace(/\s*DEFAULT ENCRYPTION='[^']*'/gi, '')
    .replace(/\s*\/\*!80016 DEFAULT ENCRYPTION='N' \*\//gi, '');
}

function quoteId(name) {
  return '`' + name.replace(/`/g, '``') + '`';
}
async function listTables(conn, database) {
  const [rows] = await conn.query(
    `SELECT TABLE_NAME AS t
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
      ORDER BY TABLE_NAME`,
    [database]
  );
  return rows.map((r) => r.t);
}

// Order tables so referenced tables are created first (foreign keys)
async function dependencyOrder(conn, database, tables) {
  const [fks] = await conn.query(
    `SELECT TABLE_NAME AS t, REFERENCED_TABLE_NAME AS r
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = ?
        AND REFERENCED_TABLE_NAME IS NOT NULL
        AND TABLE_NAME <> REFERENCED_TABLE_NAME`,
    [database]
  );
  const deps = new Map(tables.map((t) => [t, new Set()]));
  for (const { t, r } of fks) {
    if (deps.has(t) && deps.has(r)) deps.get(t).add(r);
  }
  const order = [];
  const state = new Map(); // 0 = visiting, 1 = done
  const visit = (t) => {
    if (state.get(t) === 1) return;
    if (state.get(t) === 0) return; // circular FK – skip, FK checks are disabled anyway
    state.set(t, 0);
    for (const dep of deps.get(t) || []) visit(dep);
    state.set(t, 1);
    order.push(t);
  };
  tables.forEach(visit);
  return order;
}

async function countRows(conn, database, table) {
  const [[row]] = await conn.query(
    `SELECT COUNT(*) AS c FROM ${quoteId(database)}.${quoteId(table)}`
  );
  return Number(row.c);
}

(async () => {
  let src;
  let tgt;
  const started = Date.now();

  try {
    console.log(`\n→ source: ${source.user}@${source.host}:${source.port}/${source.database}`);
    src = await mysql.createConnection({ ...baseOptions, ...source, database: undefined });
    await src.query("SET time_zone = '+00:00'"); // TIMESTAMP columns are tz dependent
    const [[srcVersion]] = await src.query('SELECT VERSION() AS v');
    console.log(`  connected (${srcVersion.v})`);

    const tables = await listTables(src, source.database);
    if (!tables.length) throw new Error(`No tables found in source database "${source.database}"`);
    const selected = ONLY_TABLES ? tables.filter((t) => ONLY_TABLES.includes(t)) : tables;

    console.log(`\n→ target: ${target.user}@${target.host}:${target.port}/${target.database}`);
    tgt = await mysql.createConnection({ ...baseOptions, ...target, database: undefined });
    await tgt.query("SET time_zone = '+00:00'"); // keep TIMESTAMP values identical to source
    const [[tgtVersion]] = await tgt.query('SELECT VERSION() AS v');
    console.log(`  connected (${tgtVersion.v})`);

    if (!DRY_RUN && !VERIFY) {
      await tgt.query('SET FOREIGN_KEY_CHECKS = 0');
      await tgt.query('SET UNIQUE_CHECKS = 0');
      await tgt.query('SET SESSION sql_mode = ""');
    }

    const order = await dependencyOrder(src, source.database, selected);
    console.log(`\n${DRY_RUN ? '[dry run] ' : ''}Tables (${order.length}): ${order.join(', ')}\n`);

    const report = [];
    for (const table of order) {
      const [[createRow]] = await src.query(`SHOW CREATE TABLE ${quoteId(source.database)}.${quoteId(table)}`);
      const ddl = sanitizeDdl(createRow['Create Table']);

      const [colRows] = await src.query(
        `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
        [source.database, table]
      );
      const columns = colRows.map((r) => r.c);

      const srcCount = await countRows(src, source.database, table);
      if (DRY_RUN) {
        report.push({ table, source: srcCount, target: '-', status: 'dry-run' });
        console.log(`  ${table.padEnd(24)} ${String(srcCount).padStart(7)} rows  (dry run)`);
        continue;
      }

      if (VERIFY) {
        let tgtCount;
        try {
          tgtCount = await countRows(tgt, target.database, table);
        } catch (e) {
          if (e.code !== 'ER_NO_SUCH_TABLE' && e.code !== 'ER_BAD_DB_ERROR') throw e;
          tgtCount = null; // table/database missing on target
        }
        const status = tgtCount === null ? 'MISSING' : tgtCount === srcCount ? 'ok' : 'MISMATCH';
        report.push({ table, source: srcCount, target: tgtCount ?? '-', status });
        const mark = status === 'ok' ? '✓' : status === 'MISSING' ? '✗ table មិនមាន' : '✗ ខុសគ្នា';
        console.log(`  ${table.padEnd(24)} ${String(srcCount).padStart(7)} vs ${String(tgtCount ?? '-').padStart(7)}  ${mark}`);
        continue;
      }

      if (!KEEP) await tgt.query(`DROP TABLE IF EXISTS ${quoteId(target.database)}.${quoteId(table)}`);
      await tgt.query(`USE ${quoteId(target.database)}`);
      await tgt.query(ddl);
      if (KEEP) await tgt.query(`TRUNCATE TABLE ${quoteId(target.database)}.${quoteId(table)}`);

      // Copy rows in batches
      const [rows] = await src.query(`SELECT * FROM ${quoteId(source.database)}.${quoteId(table)}`);
      const BATCH = 500;
      if (rows.length) {
        const insertSql =
          `INSERT INTO ${quoteId(target.database)}.${quoteId(table)} ` +
          `(${columns.map(quoteId).join(', ')}) VALUES ?`;
        for (let i = 0; i < rows.length; i += BATCH) {
          const batch = rows.slice(i, i + BATCH).map((row) => columns.map((c) => row[c]));
          await tgt.query(insertSql, [batch]);
        }
      }

      const tgtCount = await countRows(tgt, target.database, table);
      const ok = tgtCount === srcCount;
      report.push({ table, source: srcCount, target: tgtCount, status: ok ? 'ok' : 'MISMATCH' });
      console.log(`  ${table.padEnd(24)} ${String(srcCount).padStart(7)} → ${String(tgtCount).padStart(7)}  ${ok ? '✓' : '✗ MISMATCH'}`);
    }

    if (!DRY_RUN && !VERIFY) {
      await tgt.query('SET FOREIGN_KEY_CHECKS = 1');
      await tgt.query('SET UNIQUE_CHECKS = 1');
    }

    const bad = report.filter((r) => r.status === 'MISMATCH' || r.status === 'MISSING');
    if (VERIFY) {
      console.log(
        `\n${bad.length ? `⚠️  ${bad.length} តារាងមិនដូចគ្នា` : '✅ Local ដូច source ទាំងអស់ (row counts)'}` +
          ` — ${((Date.now() - started) / 1000).toFixed(1)}s`
      );
    } else {
      console.log(`\n${bad.length ? '⚠️  Done with mismatches' : '✅ Sync complete'} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    }
    if (bad.length) {
      console.table(bad);
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(`\n❌ ${err.code ? `[${err.code}] ` : ''}${err.message}`);
    process.exitCode = 1;
  } finally {
    if (src) await src.end().catch(() => {});
    if (tgt) await tgt.end().catch(() => {});
  }
})();

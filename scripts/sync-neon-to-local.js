/**
 * Sync (copy) the Neon PostgreSQL database from the SERVER down to LOCAL MySQL/MariaDB.
 *
 * Typical use: pull the live Neon (PostgreSQL) data into XAMPP MySQL so the local
 * environment matches production exactly (schema + data).
 * Companion to sync-db.js, which only handles MySQL -> MySQL.
 *
 * Usage (from the backend folder):
 *   npm run db:sync:neon               # uses DATABASE_URL from backend/.env
 *   npm run db:sync:neon -- --dry-run  # show what would be copied, change nothing
 *
 * Env vars:
 *   SOURCE : SRC_URL or DATABASE_URL  (postgres://…); falls back to .env DATABASE_URL
 *   TARGET : TARGET_HOST (127.0.0.1) / TARGET_PORT (3306) / TARGET_USER (root) /
 *            TARGET_PASSWORD ('') / TARGET_DB (qcm_exam_system)
 *
 * Flags:
 *   --tables=users,questions   copy only these tables
 *   --dry-run                  show what would be copied, change nothing
 *   --verify                   compare row counts only (read-only)
 *   --keep                     TRUNCATE instead of DROP existing target tables
 *   --allow-remote-target      allow a non-local TARGET_HOST (dangerous)
 *
 * Notes:
 *  - The MySQL DDL is generated from the PostgreSQL catalog (types, NOT NULL,
 *    defaults, PK/UNIQUE/CHECK/FK, indexes) with utf8mb4 so Khmer text survives.
 *  - Column values are read as strings (timestamps, numerics) so nothing drifts;
 *    booleans become 1/0, NULL stays NULL.
 *  - Target tables are dropped and re-created, then rows are copied in batches of 500.
 */

const dotenv = require('dotenv');
const { Pool, types } = require('pg');
const mysql = require('mysql2/promise');

dotenv.config({ quiet: true });

// Keep timestamps/dates/numerics as the server's exact text, never JS Date/number.
types.setTypeParser(1114, (v) => v); // timestamp without time zone
types.setTypeParser(1184, (v) => v); // timestamp with time zone
types.setTypeParser(1082, (v) => v); // date
types.setTypeParser(1083, (v) => v); // time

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

const sourceUrl = process.env.SRC_URL || process.env.DATABASE_URL;
const target = {
  host: process.env.TARGET_HOST || '127.0.0.1',
  port: Number(process.env.TARGET_PORT || 3306),
  user: process.env.TARGET_USER || 'root',
  password: process.env.TARGET_PASSWORD ?? '',
  database: (process.env.TARGET_DB || 'qcm_exam_system').trim()
};

if (!sourceUrl) {
  console.error('❌ Missing source settings: SRC_URL (or DATABASE_URL in backend/.env)');
  console.error('   Example: SRC_URL="postgresql://user:pass@host/db?sslmode=require" npm run db:sync:neon');
  process.exit(1);
}

const isLocalHost = ['127.0.0.1', 'localhost', '::1'].includes(target.host);
if (!isLocalHost && !ALLOW_REMOTE_TARGET) {
  console.error(`❌ Refusing to wipe a non-local target (${target.host}).`);
  console.error('   Add --allow-remote-target if you really mean it.');
  process.exit(1);
}

const quoteId = (name) => '`' + String(name).replace(/`/g, '``') + '`';

// ---------------------------------------------------------------- introspection

async function listTables(pool) {
  const { rows } = await pool.query(
    `SELECT table_name AS t
       FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`
  );
  return rows.map((r) => r.t);
}

async function tableColumns(pool, table) {
  const { rows } = await pool.query(
    `SELECT column_name, data_type, udt_name, character_maximum_length AS len,
            numeric_precision AS prec, numeric_scale AS scale,
            is_nullable, column_default, is_identity
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position`,
    [table]
  );
  return rows;
}

async function tableConstraints(pool, table) {
  const { rows } = await pool.query(
    `SELECT c.conname, c.contype, pg_get_constraintdef(c.oid) AS def,
            kcu.column_name, ccu.table_name AS ref_table, ccu.column_name AS ref_column
       FROM pg_constraint c
       JOIN pg_class rel ON rel.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = rel.relnamespace
       LEFT JOIN information_schema.key_column_usage kcu
              ON kcu.constraint_name = c.conname AND kcu.table_schema = 'public'
       LEFT JOIN information_schema.constraint_column_usage ccu
              ON ccu.constraint_name = c.conname AND ccu.table_schema = 'public'
      WHERE n.nspname = 'public' AND rel.relname = $1
      ORDER BY c.contype, c.conname`,
    [table]
  );
  return rows;
}

async function tableIndexes(pool, table) {
  const { rows } = await pool.query(
    `SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = $1
      ORDER BY indexname`,
    [table]
  );
  return rows;
}

// FK dependency order, so referenced tables are created first.
async function dependencyOrder(pool, tables) {
  const { rows } = await pool.query(
    `SELECT rel.relname AS t, ref.relname AS r
       FROM pg_constraint c
       JOIN pg_class rel ON rel.oid = c.conrelid
       JOIN pg_class ref ON ref.oid = c.confrelid
       JOIN pg_namespace n ON n.oid = rel.relnamespace
      WHERE n.nspname = 'public' AND c.contype = 'f' AND rel.relname <> ref.relname`
  );
  const deps = new Map(tables.map((t) => [t, new Set()]));
  for (const { t, r } of rows) {
    if (deps.has(t) && deps.has(r)) deps.get(t).add(r);
  }
  const order = [];
  const state = new Map(); // 0 = visiting, 1 = done
  const visit = (t) => {
    if (state.get(t) === 1) return;
    if (state.get(t) === 0) return; // circular FK: FK checks are off anyway
    state.set(t, 0);
    for (const dep of deps.get(t) || []) visit(dep);
    state.set(t, 1);
    order.push(t);
  };
  tables.forEach(visit);
  return order;
}

// ------------------------------------------------------------ DDL generation

function mysqlType(col) {
  const { data_type: type, udt_name: udt, len, prec, scale } = col;
  switch (type) {
    case 'integer':
      return 'int';
    case 'bigint':
      return 'bigint';
    case 'smallint':
      return 'smallint';
    case 'character varying':
      return `varchar(${len || 255})`;
    case 'character':
      return `char(${len || 1})`;
    case 'text':
      return 'text';
    case 'boolean':
      return 'tinyint(1)';
    case 'numeric':
    case 'decimal':
      return prec ? `decimal(${prec},${scale || 0})` : 'decimal(10,0)';
    case 'double precision':
      return 'double';
    case 'real':
      return 'float';
    // PostgreSQL keeps microseconds; datetime(6) preserves them exactly.
    case 'timestamp without time zone':
    case 'timestamp with time zone':
      return 'datetime(6)';
    case 'date':
      return 'date';
    case 'time without time zone':
      return 'time';
    case 'json':
    case 'jsonb':
      return 'json';
    default:
      if (udt === 'uuid') return 'char(36)';
      return 'text';
  }
}

function mysqlDefault(col) {
  const def = col.column_default;
  if (def === null || def === undefined) return '';
  if (col.is_identity === 'YES') return '';
  const raw = String(def);

  // MySQL/MariaDB TEXT and JSON columns cannot carry a DEFAULT.
  const noDefault = ['text', 'json', 'jsonb'].includes(col.data_type);

  if (/^NULL::/i.test(raw)) return noDefault ? '' : ' DEFAULT NULL';
  if (/^(CURRENT_TIMESTAMP|now\(\))/i.test(raw)) return ' DEFAULT CURRENT_TIMESTAMP';
  if (/^(true)$/i.test(raw)) return ' DEFAULT 1';
  if (/^(false)$/i.test(raw)) return ' DEFAULT 0';
  if (/^-?\d+(\.\d+)?$/.test(raw)) return ` DEFAULT ${raw}`;
  if (/^'.*'::/.test(raw)) return ` DEFAULT ${raw.slice(0, raw.lastIndexOf('::'))}`;

  // Anything else (uuid generators, expressions) is left to the application.
  return '';
}

// PostgreSQL represents enums as varchar + CHECK (…), in two shapes:
//   ((role)::text = ANY ((ARRAY['admin'::character varying, …])::text[]))
//   ((status IS NULL) OR ((status)::text = ANY ((ARRAY['a'::character varying, …])::text[])))
// The local MySQL schema (and the Sequelize models) use real ENUM columns instead.
const PG_ENUM_CHECK_RE =
  /\(?([\w."]+)\)?(?:::text)?\s*=\s*ANY\s*\(\(?\s*ARRAY\[([^\]]*)\]/i;

function enumValues(def) {
  const m = def.match(PG_ENUM_CHECK_RE);
  if (!m) return null;
  const values = [...m[2].matchAll(/'([^']*)'/g)].map((v) => v[1]);
  if (!values.length) return null;
  return { column: m[1].replace(/"/g, '').replace(/^\w+\./, ''), values };
}

// Translate the remaining CHECK expressions to MySQL syntax; null if not expressible.
function convertCheck(def) {
  const sql = def
    .replace(/^CHECK\s*/i, '')
    .replace(/"/g, '`')
    .replace(
      /\(*\s*\(?([\w.`]+)\)?::text\s*=\s*ANY\s*\(\(?\s*ARRAY\[([^\]]*)\]\s*\)?::text\[\]\s*\)\)*/gi,
      (_, col, list) => `${col} IN (${list})`
    )
    .replace(/::[a-zA-Z ]+(?=[\s,)]|$)/g, '');

  // Anything still using Postgres-only operators cannot be expressed here.
  if (/\bANY\b|\bALL\b|ARRAY|::|\bSIMILAR\b|\bILIKE\b|~/.test(sql)) return null;
  return sql;
}

// "classId", "subjectId"  →  `classId`, `subjectId`
function pgColumnList(list) {
  return list
    .split(',')
    .map((c) => quoteId(c.trim().replace(/"/g, '')))
    .join(', ');
}

function ddlForTable(table, columns, constraints, indexes) {
  const pk = constraints.find((c) => c.contype === 'p');
  const uniques = constraints.filter((c) => c.contype === 'u');
  const checks = constraints.filter((c) => c.contype === 'c');
  const fks = constraints.filter((c) => c.contype === 'f');

  const enums = new Map();
  for (const c of checks) {
    const e = enumValues(c.def);
    if (e) enums.set(e.column, e.values);
  }

  const colDefs = columns.map((col) => {
    const enumList = enums.get(col.column_name);
    const type = enumList
      ? `enum(${enumList.map((v) => `'${v.replace(/'/g, "''")}'`).join(',')})`
      : mysqlType(col);
    let def = `${quoteId(col.column_name)} ${type}`;
    if (col.is_nullable === 'NO') def += ' NOT NULL';
    else def += ' NULL';
    def += mysqlDefault(col);
    if (col.is_identity === 'YES') def += ' AUTO_INCREMENT';
    return def;
  });

  const pkCols = pk ? pgColumnList(pk.def.match(/\(([^)]*)\)/)[1]) : '';
  if (pk) colDefs.push(`PRIMARY KEY (${pkCols})`);
  for (const u of uniques) {
    const cols = pgColumnList(u.def.replace(/^UNIQUE\s*\(([\s\S]*)\)\s*$/, '$1'));
    colDefs.push(`UNIQUE KEY ${quoteId(u.conname)} (${cols})`);
  }
  for (const c of checks) {
    const expr = enumValues(c.def) ? null : convertCheck(c.def);
    if (expr) colDefs.push(`CONSTRAINT ${quoteId(c.conname)} CHECK ${expr}`);
  }

  const lines = [
    `CREATE TABLE ${quoteId(table)} (`,
    '  ' + colDefs.join(',\n  '),
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci'
  ];

  const idx = indexes
    .filter((i) => !i.indexname.endsWith('_pkey'))
    .filter((i) => !uniques.some((u) => u.conname === i.indexname))
    .map((i) => {
      const cols = pgColumnList(i.indexdef.match(/\(([^)]*)\)/)[1]);
      return `CREATE ${/^CREATE UNIQUE INDEX/i.test(i.indexdef) ? 'UNIQUE ' : ''}INDEX ${quoteId(i.indexname)} ON ${quoteId(table)} (${cols})`;
    });

  const fkAlters = fks.map((f) => {
    const m = f.def.match(/FOREIGN KEY \(([^)]*)\) REFERENCES (\w+)\s*\(([^)]*)\)(.*)/is);
    if (!m) return null;
    const [, cols, refTable, refCols, rest] = m;
    let clause = `ALTER TABLE ${quoteId(table)} ADD CONSTRAINT ${quoteId(f.conname)} ` +
      `FOREIGN KEY (${pgColumnList(cols)}) REFERENCES ${quoteId(refTable)} (${pgColumnList(refCols)})`;
    if (/ON DELETE CASCADE/i.test(rest)) clause += ' ON DELETE CASCADE';
    else if (/ON DELETE SET NULL/i.test(rest)) clause += ' ON DELETE SET NULL';
    if (/ON UPDATE CASCADE/i.test(rest)) clause += ' ON UPDATE CASCADE';
    return clause;
  }).filter(Boolean);

  return { create: lines.join('\n'), indexes: idx, foreignKeys: fkAlters };
}

// --------------------------------------------------------------- row mapping

function toMysqlValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

async function countSource(pool, table) {
  const { rows } = await pool.query(`SELECT count(*)::int AS c FROM ${quoteIdPg(table)}`);
  return rows[0].c;
}

// MySQL starts AUTO_INCREMENT at max(id)+1; match the PostgreSQL sequence instead so
// a row created locally never reuses an id that already exists on the server.
async function identitySequence(pool, table, columns) {
  const identity = columns.find((c) => c.is_identity === 'YES');
  if (!identity) return null;
  const { rows } = await pool.query(
    `SELECT pg_get_serial_sequence($1, $2) AS seq`,
    [`public.${quoteIdPg(table)}`, identity.column_name]
  );
  const seq = rows[0]?.seq;
  if (!seq) return null;
  const qualified = seq.split('.').map((part) => quoteIdPg(part)).join('.');
  const { rows: state } = await pool.query(`SELECT last_value FROM ${qualified}`);
  return state[0] ? Number(state[0].last_value) + 1 : null;
}

function quoteIdPg(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

// Trailing zeros in a fractional second are padding, not different data
// ("…05.679070" vs "…05.67907"), and booleans arrive as true/false from PostgreSQL.
function normalizeCell(value) {
  if (value === null || value === undefined) return '\u0000';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

// Compares every row of every column (read-only) so --verify catches changed values,
// not just differing row counts.
async function compareTable(pool, tgt, database, table, columns) {
  const { rows: srcRows } = await pool.query(
    `SELECT ${columns.map((c) => quoteIdPg(c)).join(', ')} FROM ${quoteIdPg(table)}`
  );
  const existing = await countTarget(tgt, database, table);
  if (existing === null) return { ok: false, source: srcRows.length, target: '-', detail: '-  table មិនមាន' };

  const [tgtRows] = await tgt.query(
    `SELECT ${columns.map((c) => quoteId(database) + '.' + quoteId(table) + '.' + quoteId(c)).join(', ')}` +
    ` FROM ${quoteId(database)}.${quoteId(table)}`
  );
  const fingerprint = (row) =>
    columns.map((c) => normalizeCell(row[c])).join('\u0001');
  const a = srcRows.map(fingerprint).sort();
  const b = tgtRows.map(fingerprint).sort();

  const differing = a.filter((v, i) => v !== b[i]).length;
  const ok = a.length === b.length && differing === 0;
  const detail = ok
    ? `${String(a.length).padStart(7)} rows  ✓ ដូចគ្នា`
    : `${String(a.length).padStart(7)} vs ${String(b.length).padStart(7)}  ✗ ${differing} row(s) ខុសគ្នា`;
  return { ok, source: a.length, target: b.length, detail };
}

async function countTarget(conn, database, table) {
  try {
    const [[row]] = await conn.query(
      `SELECT COUNT(*) AS c FROM ${quoteId(database)}.${quoteId(table)}`
    );
    return Number(row.c);
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return null;
    throw e;
  }
}

// ---------------------------------------------------------------------- main

(async () => {
  const started = Date.now();
  let pool;
  let tgt;

  try {
    const shown = sourceUrl.replace(/:\/\/([^:]+):[^@]*@/, '://$1:***@');
    console.log(`\n→ source: ${shown}`);
    pool = new Pool({ connectionString: sourceUrl, ssl: { rejectUnauthorized: false }, max: 4 });
    const { rows: ver } = await pool.query('SELECT version() AS v');
    console.log(`  connected (${ver[0].v.split(',')[0]})`);

    const tables = await listTables(pool);
    if (!tables.length) throw new Error('No tables found in source database');
    const selected = ONLY_TABLES ? tables.filter((t) => ONLY_TABLES.includes(t)) : tables;

    console.log(`\n→ target: ${target.user}@${target.host}:${target.port}/${target.database}`);
    tgt = await mysql.createConnection({
      host: target.host,
      port: target.port,
      user: target.user,
      password: target.password,
      charset: 'utf8mb4',
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      multipleStatements: false
    });
    await tgt.query("SET time_zone = '+00:00'");
    const [[tgtVersion]] = await tgt.query('SELECT VERSION() AS v');
    console.log(`  connected (${tgtVersion.v})`);

    if (VERIFY) {
      const report = [];
      let bad = 0;
      console.log('');
      for (const table of await dependencyOrder(pool, selected)) {
        const columns = (await tableColumns(pool, table)).map((c) => c.column_name);
        const diff = await compareTable(pool, tgt, target.database, table, columns);
        if (!diff.ok) bad += 1;
        console.log(`  ${table.padEnd(24)} ${diff.detail}`);
        report.push({ table, source: diff.source, target: diff.target, status: diff.ok ? 'ok' : 'MISMATCH' });
      }
      console.log(
        `\n${bad ? `⚠️  ${bad} តារាងមិនដូចគ្នា` : '✅ Local ដូច source ទាំងអស់ (row content)'} — ${((Date.now() - started) / 1000).toFixed(1)}s`
      );
      if (bad) process.exitCode = 2;
      return;
    }

    if (!DRY_RUN) {
      await tgt.query(
        `CREATE DATABASE IF NOT EXISTS ${quoteId(target.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`
      );
      await tgt.query(`USE ${quoteId(target.database)}`);
      await tgt.query('SET FOREIGN_KEY_CHECKS = 0');
      await tgt.query('SET UNIQUE_CHECKS = 0');
      await tgt.query('SET SESSION sql_mode = ""');
    }

    // Build all DDL up front so --dry-run never touches the target.
    const order = await dependencyOrder(pool, selected);
    console.log(`\n${DRY_RUN ? '[dry run] ' : ''}Tables (${order.length}): ${order.join(', ')}\n`);

    const plan = [];
    for (const table of order) {
      const columns = await tableColumns(pool, table);
      const constraints = await tableConstraints(pool, table);
      const indexes = await tableIndexes(pool, table);
      plan.push({ table, columns, ddl: ddlForTable(table, columns, constraints, indexes) });
    }

    const report = [];
    for (const { table, columns, ddl } of plan) {
      const srcCount = await countSource(pool, table);
      if (DRY_RUN) {
        console.log(`  ${table.padEnd(24)} ${String(srcCount).padStart(7)} rows  (dry run)`);
        report.push({ table, source: srcCount, target: '-', status: 'dry-run' });
        continue;
      }

      const existing = await countTarget(tgt, target.database, table);
      const reuseSchema = KEEP && existing !== null;
      if (reuseSchema) {
        await tgt.query(`TRUNCATE TABLE ${quoteId(target.database)}.${quoteId(table)}`);
      } else {
        await tgt.query(`DROP TABLE IF EXISTS ${quoteId(target.database)}.${quoteId(table)}`);
        await tgt.query(ddl.create);
      }

      const { rows } = await pool.query(`SELECT * FROM ${quoteIdPg(table)}`);
      const cols = columns.map((c) => c.column_name);
      const BATCH = 500;
      if (rows.length) {
        const insertSql =
          `INSERT INTO ${quoteId(target.database)}.${quoteId(table)} ` +
          `(${cols.map(quoteId).join(', ')}) VALUES ?`;
        for (let i = 0; i < rows.length; i += BATCH) {
          const batch = rows.slice(i, i + BATCH).map((row) => cols.map((c) => toMysqlValue(row[c])));
          await tgt.query(insertSql, [batch]);
        }
      }

      if (!reuseSchema) {
        for (const line of ddl.indexes) await tgt.query(line);
      }

      const nextId = await identitySequence(pool, table, columns);
      if (nextId) {
        await tgt.query(
          `ALTER TABLE ${quoteId(target.database)}.${quoteId(table)} AUTO_INCREMENT = ${nextId}`
        );
      }

      const tgtCount = await countTarget(tgt, target.database, table);
      const ok = tgtCount === srcCount;
      report.push({ table, source: srcCount, target: tgtCount, status: ok ? 'ok' : 'MISMATCH' });
      console.log(`  ${table.padEnd(24)} ${String(srcCount).padStart(7)} → ${String(tgtCount).padStart(7)}  ${ok ? '✓' : '✗ MISMATCH'}`);
    }

    // Foreign keys last: rows are already in place, so no ordering problems.
    if (!DRY_RUN) {
      for (const { table, ddl } of plan) {
        if (KEEP && (await countTarget(tgt, target.database, table)) !== null) continue;
        for (const line of ddl.foreignKeys) {
          try {
            await tgt.query(line);
          } catch (e) {
            console.warn(`  ⚠️  FK ${table}: ${e.message}`);
          }
        }
      }
      await tgt.query('SET FOREIGN_KEY_CHECKS = 1');
      await tgt.query('SET UNIQUE_CHECKS = 1');
    }

    const bad = report.filter((r) => r.status === 'MISMATCH' || r.status === 'MISSING');
    console.log(`\n${bad.length ? '⚠️  Done with mismatches' : '✅ Sync complete'} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    if (bad.length) {
      console.table(bad);
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(`\n❌ ${err.code ? `[${err.code}] ` : ''}${err.message}`);
    process.exitCode = 1;
  } finally {
    if (tgt) await tgt.end().catch(() => {});
    if (pool) await pool.end().catch(() => {});
  }
})();

/**
 * Dialect-aware SQL snippets.
 *
 * ធ្វើឱ្យ raw SQL ដំណើរការទាំង MySQL (Railway / XAMPP) និង PostgreSQL (Neon)
 * ដោយជ្រើស dialect តាម env:
 *   - មាន DATABASE_URL  → postgres (Neon)
 *   - ឬ DB_DIALECT=postgres
 */
const isPostgres = !!process.env.DATABASE_URL || process.env.DB_DIALECT === 'postgres';

// ORDER BY <random>
const random = isPostgres ? 'random()' : 'RAND()';

// boolean literal ក្នុង raw SQL
const TRUE = isPostgres ? 'TRUE' : '1';
const FALSE = isPostgres ? 'FALSE' : '0';

// Column identifier escaping for reserved keyword `order`
const orderCol = isPostgres ? '"order"' : '`order`';

// GROUP_CONCAT (MySQL) ⇄ string_agg (PostgreSQL)
const groupConcat = (expr, orderBy) =>
  isPostgres
    ? `string_agg(${expr}, ', '${orderBy ? ` ORDER BY ${orderBy}` : ''})`
    : `GROUP_CONCAT(${expr}${orderBy ? ` ORDER BY ${orderBy} ` : ' '}SEPARATOR ', ')`;

// Helper to convert truthy/falsy/1/0/"true"/"false" to boolean
const toBool = (v, dflt = true) => {
  if (v === undefined || v === null) return dflt;
  if (typeof v === 'boolean') return v;
  return v === true || v === 1 || v === '1' || v === 'true';
};

// Helper for INSERT raw queries
const returningId = isPostgres ? ' RETURNING id' : '';

const getInsertedId = (result) => {
  if (isPostgres) {
    if (Array.isArray(result) && result[0]) {
      if (Array.isArray(result[0]) && result[0][0]?.id !== undefined) {
        return result[0][0].id;
      }
      if (result[0]?.id !== undefined) {
        return result[0].id;
      }
    }
    return result[0];
  }
  return result[0];
};

module.exports = {
  isPostgres,
  random,
  TRUE,
  FALSE,
  orderCol,
  groupConcat,
  toBool,
  returningId,
  getInsertedId
};

// src/db.js — Neon Serverless HTTP driver for Cloudflare Workers
// ✅ Workers-compatible: uses fetch() instead of TCP sockets
// ✅ Preserves camelCase column names (same fix as old config/db.js shim)

import { neon } from '@neondatabase/serverless';

/**
 * Get a tagged-template SQL function connected to Neon.
 * Usage:  const sql = getSQL(env);
 *         const rows = await sql`SELECT * FROM users WHERE id = ${userId}`;
 *
 * @param {object} env - Cloudflare Workers env bindings
 * @returns {function} neon tagged-template SQL function
 */
export const getSQL = (env) => {
  return neon(env.DATABASE_URL);
};

/**
 * Helper: Run a parameterized query with named replacements.
 * Converts :name style → positional $1, $2, ... for Neon.
 *
 * Usage:
 *   const rows = await query(sql, 'SELECT * FROM users WHERE id = :id', { id: 1 });
 *
 * @param {function} sql - neon tagged-template function
 * @param {string} text - SQL query with :name placeholders
 * @param {object} params - named parameters object
 * @returns {Promise<Array>} rows
 */
export const query = async (sql, text, params = {}) => {
  // Convert :name → $1, $2, ... and collect values in order
  const values = [];
  let i = 1;
  const converted = text.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
    if (!(name in params)) throw new Error(`Missing query param: :${name}`);
    values.push(params[name]);
    return `$${i++}`;
  });

  // Convert ? positional style too (from old code)
  // If no :name params found, check for ? style
  if (values.length === 0 && Array.isArray(params)) {
    // params is array of positional values
    let pos = 1;
    const convertedQ = text.replace(/\?/g, () => `$${pos++}`);
    return sql(convertedQ, params);
  }

  return sql(converted, values);
};

/**
 * Helper: Convert ? positional params to Neon $1,$2 style
 */
export const queryPos = async (sql, text, values = []) => {
  let pos = 1;
  const converted = text.replace(/\?/g, () => `$${pos++}`);
  return sql(converted, values);
};


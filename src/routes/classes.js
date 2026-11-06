// src/routes/classes.js — Public class listing for registration form
import { Hono } from 'hono';
import { getSQL } from '../db.js';

const classes = new Hono();

// GET /api/classes — ទាញយកថ្នាក់ទាំងអស់ (public — for registration)
classes.get('/', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT id, name FROM classes ORDER BY name ASC`;
    return c.json(rows);
  } catch (error) {
    console.error('Error in getClasses:', error);
    return c.json({ message: error.message }, 500);
  }
});

export default classes;


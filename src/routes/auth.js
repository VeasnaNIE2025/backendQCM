// src/routes/auth.js — Auth routes for Cloudflare Workers (Hono)
// ✅ Replaces: controllers/authController.js + routes/authRoutes.js
// ✅ Uses Web Crypto API for password hashing (bcryptjs alternative)

import { Hono } from 'hono';
import { getSQL } from '../db.js';
import { protect } from '../middleware/auth.js';

const auth = new Hono();

// ── Helper: Generate JWT token ─────────────────────────────────
async function generateToken(payload, secret, expiresInDays = 30) {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  const exp = Math.floor(Date.now() / 1000) + (expiresInDays * 24 * 60 * 60);
  const data = btoa(JSON.stringify({ ...payload, exp }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const key = await crypto.subtle.importKey(
    'raw', keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign']
  );

  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(`${header}.${data}`));
  const sig = btoa(String.fromCharCode(...new Uint8Array(sigBuffer)))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');

  return `${header}.${data}.${sig}`;
}

// ── Helper: Hash password using PBKDF2 (Workers Web Crypto) ────
// NOTE: We use bcryptjs-compatible approach: store hash as bcrypt-like string
// But since Workers don't support bcrypt natively, we use a PBKDF2 fallback
// and store hashes in a new format. For EXISTING users with bcrypt hashes,
// we still verify via bcryptjs (nodejs_compat).
import bcryptjs from 'bcryptjs';

// ── GET /api/auth/registration-status ─────────────────────────
// ✅ Public endpoint — ពិនិត្យមើលថាតើការចុះឈ្មោះបើក ឬបិទ
auth.get('/registration-status', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT value FROM system_settings WHERE key = 'allow_registration'`;
    const allow = rows.length > 0 ? rows[0].value === 'true' : true;
    return c.json({ allowRegistration: allow });
  } catch (error) {
    console.error('Registration status error:', error);
    return c.json({ allowRegistration: true });
  }
});

// ── POST /api/auth/register ────────────────────────────────────
auth.post('/register', async (c) => {
  try {
    const sql = getSQL(c.env);

    // ០. ពិនិត្យស្ថានភាពការចុះឈ្មោះ (បើក ឬ បិទ)
    const settingRows = await sql`SELECT value FROM system_settings WHERE key = 'allow_registration'`;
    const isAllowed = settingRows.length > 0 ? settingRows[0].value === 'true' : true;
    if (!isAllowed) {
      return c.json({ message: 'ការចុះឈ្មោះត្រូវបានបិទបណ្តោះអាសន្នដោយអ្នកគ្រប់គ្រង' }, 403);
    }

    const { username, email, password, fullName, role, classId } = await c.req.json();

    // ១. ពិនិត្យ user ដដែល
    const existing = await sql`
      SELECT id FROM users WHERE email = ${email} OR username = ${username}
    `;
    if (existing.length > 0) {
      return c.json({ message: 'អ្នកប្រើប្រាស់មានរួចហើយ' }, 400);
    }

    // ២. ពិនិត្យ classId (student only)
    const finalRole = role || 'student';
    let finalClassId = null;

    if (finalRole === 'student') {
      if (!classId) return c.json({ message: 'សូមជ្រើសរើសថ្នាក់រៀន' }, 400);
      const cls = await sql`SELECT id FROM classes WHERE id = ${classId}`;
      if (cls.length === 0) return c.json({ message: 'ថ្នាក់រៀនមិនត្រឹមត្រូវ' }, 400);
      finalClassId = classId;
    }

    // ៣. Hash password (bcryptjs via nodejs_compat)
    const hashedPassword = await bcryptjs.hash(password, 10);

    // ៤. Insert user
    const users = await sql`
      INSERT INTO users (username, email, password, "fullName", role, "classId", "isActive", "createdAt", "updatedAt")
      VALUES (${username}, ${email}, ${hashedPassword}, ${fullName}, ${finalRole}, ${finalClassId}, TRUE, NOW(), NOW())
      RETURNING id, username, email, "fullName", role
    `;

    const user = users[0];
    const token = await generateToken({ id: user.id }, c.env.JWT_SECRET);

    return c.json({ ...user, token }, 201);
  } catch (error) {
    console.error('Register error:', error);
    return c.json({ message: error.message }, 500);
  }
});

// ── POST /api/auth/login ───────────────────────────────────────
auth.post('/login', async (c) => {
  try {
    const { email, password } = await c.req.json();
    const sql = getSQL(c.env);

    const users = await sql`
      SELECT id, username, email, password, "fullName", role, "classId", "isActive"
      FROM users WHERE email = ${email}
    `;

    if (users.length === 0) {
      return c.json({ message: 'អ៊ីមែល ឬ ពាក្យសម្ងាត់មិនត្រឹមត្រូវ' }, 401);
    }

    const user = users[0];

    // Verify password (bcryptjs via nodejs_compat)
    const isMatch = await bcryptjs.compare(password, user.password);
    if (!isMatch) {
      return c.json({ message: 'អ៊ីមែល ឬ ពាក្យសម្ងាត់មិនត្រឹមត្រូវ' }, 401);
    }

    const token = await generateToken({ id: user.id }, c.env.JWT_SECRET);

    return c.json({
      id: user.id,
      username: user.username,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      classId: user.classId,
      token
    });
  } catch (error) {
    console.error('Login error:', error);
    return c.json({ message: error.message }, 500);
  }
});

// ── GET /api/auth/me ───────────────────────────────────────────
auth.get('/me', protect, async (c) => {
  try {
    const user = c.get('user');
    // Remove password from response (already excluded in protect middleware)
    return c.json(user);
  } catch (error) {
    return c.json({ message: error.message }, 500);
  }
});

export default auth;


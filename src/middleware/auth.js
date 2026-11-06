// src/middleware/auth.js — JWT middleware for Hono (Workers compatible)
// ✅ Replaces: backend/middleware/authMiddleware.js
// ✅ Uses Web Crypto API instead of jsonwebtoken (Workers native)

/**
 * Verify JWT token using Web Crypto API (Workers native — no jsonwebtoken needed)
 * Token format: HS256 signed JWT
 */
async function verifyJWT(token, secret) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Invalid token format');

    const [headerB64, payloadB64, signatureB64] = parts;

    // Decode payload
    const payload = JSON.parse(atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/')));

    // Check expiry
    if (payload.exp && Date.now() / 1000 > payload.exp) {
      throw new Error('Token expired');
    }

    // Verify signature using HMAC-SHA256
    const encoder = new TextEncoder();
    const keyData = encoder.encode(secret);
    const key = await crypto.subtle.importKey(
      'raw', keyData,
      { name: 'HMAC', hash: 'SHA-256' },
      false, ['verify']
    );

    const data = encoder.encode(`${headerB64}.${payloadB64}`);
    const sigBytes = Uint8Array.from(
      atob(signatureB64.replace(/-/g, '+').replace(/_/g, '/')),
      c => c.charCodeAt(0)
    );

    const valid = await crypto.subtle.verify('HMAC', key, sigBytes, data);
    if (!valid) throw new Error('Invalid signature');

    return payload;
  } catch (err) {
    throw new Error('Token verification failed: ' + err.message);
  }
}

/**
 * protect middleware — ពិនិត្យ JWT token
 * Sets c.set('user', { id, role, ... }) if valid
 */
export const protect = async (c, next) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ message: 'Not authorized, no token' }, 401);
  }

  const token = authHeader.split(' ')[1];
  try {
    const payload = await verifyJWT(token, c.env.JWT_SECRET);
    
    // Fetch user from DB to verify still exists
    const { getSQL } = await import('../db.js');
    const sql = getSQL(c.env);
    const users = await sql`SELECT id, username, email, "fullName", role, "classId", "isActive" FROM users WHERE id = ${payload.id}`;
    
    if (!users || users.length === 0) {
      return c.json({ message: 'User not found' }, 401);
    }

    c.set('user', users[0]);
    await next();
  } catch (error) {
    console.error('Token error:', error.message);
    return c.json({ message: 'Not authorized, token failed' }, 401);
  }
};

/**
 * admin middleware — ពិនិត្យ role === 'admin'
 * Must be used AFTER protect middleware
 */
export const admin = async (c, next) => {
  const user = c.get('user');
  if (user && user.role === 'admin') {
    await next();
  } else {
    return c.json({ message: 'Not authorized as an admin' }, 403);
  }
};

/**
 * teacher middleware — ពិនិត្យ role === 'teacher' or 'admin'
 */
export const teacher = async (c, next) => {
  const user = c.get('user');
  if (user && (user.role === 'teacher' || user.role === 'admin')) {
    await next();
  } else {
    return c.json({ message: 'Not authorized as a teacher' }, 403);
  }
};


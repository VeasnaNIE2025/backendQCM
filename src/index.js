// src/index.js — Entry point for Cloudflare Workers (Hono)
// ✅ Replaces: server.js
import { Hono } from 'hono';
import { cors } from 'hono/cors';

import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import studentRoutes from './routes/student.js';
import teacherRoutes from './routes/teacher.js';
import classRoutes from './routes/classes.js';

const app = new Hono();

// ── CORS Middleware ──────────────────────────────────────────
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'https://online-qcm.vercel.app',
  'https://qcm.salacode.site'
];

app.use('*', cors({
  origin: (origin) => {
    if (!origin) return '*';
    if (allowedOrigins.includes(origin) || /\.vercel\.app$/.test(origin)) {
      return origin;
    }
    return null;
  },
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}));

// ── Global Error Handling ─────────────────────────────────────
app.onError((err, c) => {
  console.error('Server error:', err);
  return c.json({
    message: err.message || 'Internal Server Error'
  }, 500);
});

// ── Health Check & Info Routes ────────────────────────────────
app.get('/api/test', (c) => c.json({ message: 'API is working!' }));
app.get('/', (c) => c.json({ message: 'QCM Exam System API (Cloudflare Workers)' }));

// ── Mount Routes ──────────────────────────────────────────────
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/student', studentRoutes);
app.route('/api/teacher', teacherRoutes);
app.route('/api/classes', classRoutes);

export default app;


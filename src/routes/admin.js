// src/routes/admin.js — Admin routes for Cloudflare Workers (Hono)
// ✅ Replaces all admin controllers + routes/adminRoutes.js
// ✅ Uses Neon SQL directly instead of Sequelize

import { Hono } from 'hono';
import { getSQL } from '../db.js';
import { protect, admin } from '../middleware/auth.js';
import bcryptjs from 'bcryptjs';

const adminRouter = new Hono();

// ── Image Upload via Cloudinary (public) ──────────────────────
adminRouter.post('/upload-image', async (c) => {
  try {
    const formData = await c.req.formData();
    const file = formData.get('image');
    if (!file) return c.json({ message: 'No file uploaded' }, 400);

    // Upload to Cloudinary via REST API
    const cloudName = c.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = c.env.CLOUDINARY_API_KEY;
    const apiSecret = c.env.CLOUDINARY_API_SECRET;

    // Create auth signature
    const timestamp = Math.floor(Date.now() / 1000);
    const str = `timestamp=${timestamp}${apiSecret}`;
    const msgBuffer = new TextEncoder().encode(str);
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const signature = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    const uploadForm = new FormData();
    uploadForm.append('file', file);
    uploadForm.append('api_key', apiKey);
    uploadForm.append('timestamp', timestamp.toString());
    uploadForm.append('signature', signature);

    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
      method: 'POST',
      body: uploadForm
    });

    const result = await response.json();
    if (!response.ok) return c.json({ message: result.error?.message || 'Upload failed' }, 400);
    return c.json({ imageUrl: result.secure_url });
  } catch (error) {
    console.error('Upload error:', error);
    return c.json({ message: error.message }, 500);
  }
});

// ── All routes below require admin auth ──────────────────────
adminRouter.use('/*', protect, admin);

// ═══════════════════════════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════════════════════════

adminRouter.get('/users', async (c) => {
  try {
    const sql = getSQL(c.env);
    const users = await sql`
      SELECT u.id, u.username, u.email, u."fullName", u.role, u."isActive", u."createdAt",
             u."classId", c.name as "className"
      FROM users u
      LEFT JOIN classes c ON u."classId" = c.id
      ORDER BY u."createdAt" DESC
    `;
    return c.json(users);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── 📥 GET /users/template — ទាញយក Excel Template សម្រាប់ import ──
// ⚠️ ត្រូវដាក់មុន '/users/:id' ដើម្បីកុំឱ្យ "template" ត្រូវចាត់ទុកជា id
adminRouter.get('/users/template', async (c) => {
  try {
    const sql = getSQL(c.env);
    const classes = await sql`SELECT id, name FROM classes ORDER BY name ASC`;
    const sampleClassId = classes.length > 0 ? classes[0].id : '';

    const { utils, write } = await import('xlsx');
    const wb = utils.book_new();

    // ── Sheet 1: Template ──────────────────────────────────
    const wsTemplate = utils.aoa_to_sheet([
      ['username', 'email', 'password', 'fullName', 'role', 'classId', 'isActive'],
      ['student01', 'student01@school.com', '123456', 'សុខ វុទ្ធី', 'student', sampleClassId, 1],
      ['teacher01', 'teacher01@school.com', '123456', 'គ្រូ សុភា', 'teacher', '', 1],
    ]);
    wsTemplate['!cols'] = [
      { wch: 15 }, { wch: 26 }, { wch: 12 },
      { wch: 22 }, { wch: 10 }, { wch: 10 }, { wch: 10 },
    ];
    utils.book_append_sheet(wb, wsTemplate, 'Template');

    // ── Sheet 2: Classes Reference ─────────────────────────
    const wsClasses = utils.aoa_to_sheet([
      ['classId', 'ឈ្មោះថ្នាក់'],
      ...classes.map(cls => [cls.id, cls.name]),
    ]);
    wsClasses['!cols'] = [{ wch: 10 }, { wch: 18 }];
    utils.book_append_sheet(wb, wsClasses, 'Classes');

    // ── Sheet 3: Instructions ──────────────────────────────
    const wsGuide = utils.aoa_to_sheet([
      ['ការណែនាំការបំពេញទិន្នន័យ'],
      [''],
      ['Column', 'ការណែនាំ', 'ចាំបាច់'],
      ['username', 'ឈ្មោះអ្នកប្រើប្រាស់ (មិនអាចដូចគ្នា)', 'បាទ/ចាស'],
      ['email', 'អ៊ីមែល (មិនអាចដូចគ្នា)', 'បាទ/ចាស'],
      ['password', 'ពាក្យសម្ងាត់ (យ៉ាងតិច 6 តួ)', 'បាទ/ចាស'],
      ['fullName', 'ឈ្មោះពេញ (ភាសាខ្មែរ ឬ អង់គ្លេស)', 'បាទ/ចាស'],
      ['role', 'student / teacher / admin', 'បាទ/ចាស'],
      ['classId', 'ID ថ្នាក់ (មើលក្នុង Sheet "Classes") — សម្រាប់ student ប៉ុណ្ណោះ', 'អត់'],
      ['isActive', '1 = សកម្ម, 0 = បិទ', 'អត់ (default: 1)'],
    ]);
    wsGuide['!cols'] = [{ wch: 12 }, { wch: 55 }, { wch: 15 }];
    utils.book_append_sheet(wb, wsGuide, 'ការណែនាំ');

    // type 'array' → ArrayBuffer (Workers-safe, មិនត្រូវការ Buffer)
    const buf = write(wb, { type: 'array', bookType: 'xlsx' });

    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename=user_import_template.xlsx',
        'Access-Control-Expose-Headers': 'Content-Disposition'
      }
    });
  } catch (e) {
    console.error('Download user template error:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── 📤 POST /users/import-batch — Import ជា JSON batch (គ្មាន xlsx/bcrypt) ──
// ⚡ Cloudflare Workers Free: CPU limit 10ms/request → ការ parse Excel ឬ bcrypt hash
// ក្នុង Worker ធ្វើឱ្យ request លើស limit → Cloudflare ត្រឡប់ 503 (គ្មាន CORS header
// → browser រាយ «blocked by CORS policy» + net::ERR_FAILED) ហើយ data មិនចូលទាល់តែសោះ
// ✅ ដំណោះស្រាយ: browser អាន Excel + hash ពាក្យសម្ងាត់ (bcrypt) រួចផ្ញើមកជា batch ≤25 ជួរ
adminRouter.post('/users/import-batch', async (c) => {
  try {
    const sql = getSQL(c.env);
    const body = await c.req.json().catch(() => null);
    const users = Array.isArray(body?.users) ? body.users : null;

    if (!users) return c.json({ message: 'ទិន្នន័យមិនត្រឹមត្រូវ — ត្រូវផ្ញើ { users: [...] }' }, 400);
    if (users.length === 0) return c.json({ message: 'មិនមានជួរទិន្នន័យក្នុង batch' }, 400);
    if (users.length > 25) return c.json({ message: 'អាចផ្ញើបានត្រឹម 25 ជួរក្នុងមួយ batch' }, 400);

    // ── ទាញទិន្នន័យទាំងអស់ក្នុង 2 queries ប៉ុណ្ណោះ (subrequest limit) ──
    const [existingUsers, classRows] = await Promise.all([
      sql`SELECT username, email FROM users`,
      sql`SELECT id, name FROM classes`,
    ]);

    const takenUsernames = new Set(existingUsers.map(u => String(u.username || '').trim().toLowerCase()));
    const takenEmails = new Set(existingUsers.map(u => String(u.email || '').trim().toLowerCase()));
    const classIdSet = new Set(classRows.map(cls => cls.id));
    const classIdByName = new Map(
      classRows.map(cls => [String(cls.name || '').trim().toLowerCase(), cls.id])
    );

    const results = { success: [], errors: [] };
    const pending = [];

    for (let i = 0; i < users.length; i++) {
      const u = users[i] || {};
      const rowNumber = Number(u.row) || i + 2; // លេខជួរក្នុង Excel (+2 ព្រោះជួរទី 1 ជា header)
      const username = String(u.username ?? '').trim();
      const email = String(u.email ?? '').trim();
      const passwordHash = String(u.passwordHash ?? '').trim();
      const passwordLength = Number(u.passwordLength || 0);
      const fullName = String(u.fullName ?? '').trim();
      const roleInput = String(u.role ?? '').trim().toLowerCase();
      const role = ['admin', 'teacher', 'student'].includes(roleInput) ? roleInput : 'student';
      const className = String(u.className ?? '').trim();
      const rawClassId = u.classId ?? '';
      const rawActive = u.isActive ?? 1;

      const fail = (message) =>
        results.errors.push({ row: rowNumber, username, email, fullName, error: message });

      // ── Validate required fields ───────────────────────
      if (!username || !email || !fullName) {
        fail('ខ្វះព័ត៌មានសំខាន់ (username, email, password, fullName)');
        continue;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        fail(`អ៊ីមែល "${email}" មិនត្រឹមត្រូវ`);
        continue;
      }
      if (!passwordLength || passwordLength < 6) {
        fail('ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច 6 តួ');
        continue;
      }
      // password ត្រូវមកជា bcrypt hash (browser ជា user ដែល hash) — មិនទទួល plain text
      if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(passwordHash)) {
        fail('ពាក្យសម្ងាត់មិនបាន encrypt ត្រឹមត្រូវ — សូម import ម្តងទៀត');
        continue;
      }

      // ── Check duplicates (in-memory, គ្មាន query) ──────
      const usernameKey = username.toLowerCase();
      const emailKey = email.toLowerCase();
      if (takenUsernames.has(usernameKey) || takenEmails.has(emailKey)) {
        fail('ឈ្មោះអ្នកប្រើ ឬ អ៊ីមែល មានរួចហើយ');
        continue;
      }

      // ── Resolve classId (classId ឬ className) ──────────
      let classId = null;
      if (role === 'student') {
        const hasClassId = rawClassId !== '' && rawClassId !== null && rawClassId !== undefined;
        if (hasClassId) {
          const cid = Number(rawClassId);
          if (!Number.isInteger(cid)) { fail(`classId "${rawClassId}" មិនត្រឹមត្រូវ`); continue; }
          if (!classIdSet.has(cid)) { fail(`classId "${rawClassId}" មិនមានក្នុងប្រព័ន្ធ`); continue; }
          classId = cid;
        } else if (className) {
          const foundId = classIdByName.get(className.toLowerCase());
          if (foundId === undefined) { fail(`ថ្នាក់ "${className}" មិនមានក្នុងប្រព័ន្ធ`); continue; }
          classId = foundId;
        }
        // classId = null បើ student មិនមានថ្នាក់ (អនុញ្ញាត)
      }

      takenUsernames.add(usernameKey);
      takenEmails.add(emailKey);
      pending.push({
        rowNumber, username, email, password: passwordHash, fullName, role, classId,
        isActive: !(
          rawActive === 0 || rawActive === '0' || rawActive === false ||
          String(rawActive).toLowerCase() === 'false'
        ),
      });
    }

    // ── Insert ទាំងអស់ក្នុង query តែមួយ (1 subrequest) ─────
    let inserted = [];
    if (pending.length > 0) {
      const payload = JSON.stringify(pending.map(item => ({
        username: item.username,
        email: item.email,
        password: item.password,
        fullName: item.fullName,
        role: item.role,
        classId: item.classId,
        isActive: item.isActive,
      })));

      try {
        inserted = await sql`
          INSERT INTO users (username, email, password, "fullName", role, "classId", "isActive", "createdAt", "updatedAt")
          SELECT x.username, x.email, x.password, x."fullName", x.role, x."classId", x."isActive", NOW(), NOW()
          FROM jsonb_to_recordset(${payload}::jsonb)
            AS x(username text, email text, password text, "fullName" text, role text, "classId" int, "isActive" boolean)
          RETURNING id, username
        `;
      } catch (batchError) {
        // បើ batch បរាជ័យ (ឧ. duplicate កើតឡើងពីអ្នកផ្សេងក្នុងពេលតែមួយ) → សាកម្តងមួយជួរ
        console.error('Batch insert failed, falling back to per-row:', batchError.message);
        for (const item of pending) {
          try {
            const one = await sql`
              INSERT INTO users (username, email, password, "fullName", role, "classId", "isActive", "createdAt", "updatedAt")
              VALUES (${item.username}, ${item.email}, ${item.password}, ${item.fullName}, ${item.role}, ${item.classId}, ${item.isActive}, NOW(), NOW())
              RETURNING id
            `;
            results.success.push({ row: item.rowNumber, id: one[0]?.id, username: item.username, email: item.email });
          } catch (rowError) {
            results.errors.push({
              row: item.rowNumber,
              username: item.username,
              email: item.email,
              fullName: item.fullName,
              error: rowError.message,
            });
          }
        }
      }

      if (inserted.length > 0) {
        const idByUsername = new Map(inserted.map(u => [u.username, u.id]));
        for (const item of pending) {
          results.success.push({
            row: item.rowNumber,
            id: idByUsername.get(item.username),
            username: item.username,
            email: item.email,
          });
        }
      }
    }

    return c.json({
      message: `ជោគជ័យ ${results.success.length} នាក់, បរាជ័យ ${results.errors.length}`,
      totalRows: users.length,
      details: { success: results.success, errors: results.errors },
    });
  } catch (e) {
    console.error('Import batch error:', e);
    return c.json({ message: e.message }, 500);
  }
});


// ── 📤 POST /users/import — (LEGACY) Import ឯកសារ Excel ដោយផ្ទាល់ (multipart) ──
// ⚠️ មិនណែនាំប្រើលើ Cloudflare Workers Free: parse xlsx + bcrypt ក្នុង Worker
//    → លើស CPU limit 10ms → 503. Frontend ប្រើ /users/import-batch ជំនួសវិញ។
adminRouter.post('/users/import', async (c) => {
  try {
    const sql = getSQL(c.env);

    let file;
    try {
      const form = await c.req.formData();
      file = form.get('file');
    } catch {
      return c.json({ message: 'សូមផ្ញើឯកសារជា multipart/form-data' }, 400);
    }

    if (!file || typeof file === 'string') {
      return c.json({ message: 'សូមផ្ទុកឯកសារ Excel' }, 400);
    }

    const buffer = await file.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) {
      return c.json({ message: 'ឯកសារទទេ សូមពិនិត្យឡើងវិញ' }, 400);
    }

    const { read, utils } = await import('xlsx');
    const wb = read(new Uint8Array(buffer), { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) return c.json({ message: 'មិនឃើញ Sheet ក្នុងឯកសារ' }, 400);

    const rows = utils.sheet_to_json(sheet, { defval: '' });
    if (rows.length === 0) return c.json({ message: 'មិនមានទិន្នន័យក្នុងឯកសារ' }, 400);
    if (rows.length > 300) {
      return c.json({ message: 'អាច import បានត្រឹម 300 ជួរក្នុងមួយដង សូមបំបែកឯកសារ' }, 400);
    }

    // ── ទាញទិន្នន័យទាំងអស់ក្នុង 2 queries ប៉ុណ្ណោះ ─────────────
    // Cloudflare Workers កំណត់ចំនួន subrequest ក្នុង ១ invocation (~50)
    // ដូច្នេះមិនអាច query ក្នុងមួយជួរៗបានទេ (បើមិនដូច្នេះ ២០ ជួរ = ៦០ subrequests → error)
    const [existingUsers, classRows] = await Promise.all([
      sql`SELECT username, email FROM users`,
      sql`SELECT id, name FROM classes`,
    ]);

    const takenUsernames = new Set(existingUsers.map(u => String(u.username || '').trim().toLowerCase()));
    const takenEmails = new Set(existingUsers.map(u => String(u.email || '').trim().toLowerCase()));
    const classIdSet = new Set(classRows.map(cls => cls.id));
    const classIdByName = new Map(
      classRows.map(cls => [String(cls.name || '').trim().toLowerCase(), cls.id])
    );

    const results = { success: [], errors: [] };
    const pending = []; // ជួរត្រឹមត្រូវ រង់ចាំ insert ជា batch តែម្តង

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNumber = i + 2; // +2 ព្រោះជួរទី 1 ជា header

      const username = String(row.username ?? '').trim();
      const email = String(row.email ?? '').trim();
      const password = String(row.password ?? '').trim();
      const fullName = String(row.fullName ?? '').trim();
      const roleInput = String(row.role ?? '').trim().toLowerCase();
      const role = ['admin', 'teacher', 'student'].includes(roleInput) ? roleInput : 'student';
      const rawClassId = row.classId;
      const className = String(row.className ?? '').trim();
      const rawActive = row.isActive;

      // ── Validate required fields ───────────────────────
      if (!username || !email || !password || !fullName) {
        results.errors.push({ row: rowNumber, error: 'ខ្វះព័ត៌មានសំខាន់ (username, email, password, fullName)' });
        continue;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        results.errors.push({ row: rowNumber, error: `អ៊ីមែល "${email}" មិនត្រឹមត្រូវ` });
        continue;
      }
      if (password.length < 6) {
        results.errors.push({ row: rowNumber, error: 'ពាក្យសម្ងាត់ត្រូវមានយ៉ាងតិច 6 តួ' });
        continue;
      }

      // ── Check duplicates (in-memory, គ្មាន query) ──────
      const usernameKey = username.toLowerCase();
      const emailKey = email.toLowerCase();
      if (takenUsernames.has(usernameKey) || takenEmails.has(emailKey)) {
        results.errors.push({ row: rowNumber, error: 'ឈ្មោះអ្នកប្រើ ឬ អ៊ីមែល មានរួចហើយ' });
        continue;
      }

      // ── Resolve classId (classId ឬ className) ──────────
      let classId = null;
      if (role === 'student') {
        const hasClassId = rawClassId !== '' && rawClassId !== null && rawClassId !== undefined;
        if (hasClassId) {
          const cid = Number(rawClassId);
          if (!Number.isInteger(cid)) {
            results.errors.push({ row: rowNumber, error: `classId "${rawClassId}" មិនត្រឹមត្រូវ` });
            continue;
          }
          if (!classIdSet.has(cid)) {
            results.errors.push({ row: rowNumber, error: `classId "${rawClassId}" មិនមានក្នុងប្រព័ន្ធ` });
            continue;
          }
          classId = cid;
        } else if (className) {
          const foundId = classIdByName.get(className.toLowerCase());
          if (foundId === undefined) {
            results.errors.push({ row: rowNumber, error: `ថ្នាក់ "${className}" មិនមានក្នុងប្រព័ន្ធ` });
            continue;
          }
          classId = foundId;
        }
        // classId = null បើ student មិនមានថ្នាក់ (អនុញ្ញាត)
      }

      // ── បន្ថែមទៅ batch (insert ក្រោយ loop) ─────────────
      takenUsernames.add(usernameKey);
      takenEmails.add(emailKey);
      pending.push({
        rowNumber,
        username,
        email,
        password,
        fullName,
        role,
        classId,
        isActive: !(
          rawActive === 0 || rawActive === '0' || rawActive === false ||
          String(rawActive).toLowerCase() === 'false'
        ),
      });
    }

    // ── Hash ពាក្យសម្ងាត់ (cache: លេខសម្ងាត់ដូចគ្នា → hash តែម្តង) ──
    const hashCache = new Map();
    for (const item of pending) {
      if (!hashCache.has(item.password)) {
        hashCache.set(item.password, await bcryptjs.hash(item.password, 10));
      }
      item.hashedPassword = hashCache.get(item.password);
    }

    // ── Insert ទាំងអស់ក្នុង query តែមួយ (1 subrequest) ─────
    if (pending.length > 0) {
      const payload = JSON.stringify(pending.map(item => ({
        username: item.username,
        email: item.email,
        password: item.hashedPassword,
        fullName: item.fullName,
        role: item.role,
        classId: item.classId,
        isActive: item.isActive,
      })));

      let inserted = [];
      try {
        inserted = await sql`
          INSERT INTO users (username, email, password, "fullName", role, "classId", "isActive", "createdAt", "updatedAt")
          SELECT x.username, x.email, x.password, x."fullName", x.role, x."classId", x."isActive", NOW(), NOW()
          FROM jsonb_to_recordset(${payload}::jsonb)
            AS x(username text, email text, password text, "fullName" text, role text, "classId" int, "isActive" boolean)
          RETURNING id, username
        `;
      } catch (batchError) {
        // បើ batch បរាជ័យ (ឧ. duplicate កើតឡើងពីអ្នកផ្សេងក្នុងពេលតែមួយ) → សាកម្តងមួយជួរ
        console.error('Batch insert failed, falling back to per-row:', batchError.message);
        for (const item of pending) {
          try {
            const one = await sql`
              INSERT INTO users (username, email, password, "fullName", role, "classId", "isActive", "createdAt", "updatedAt")
              VALUES (${item.username}, ${item.email}, ${item.hashedPassword}, ${item.fullName}, ${item.role}, ${item.classId}, ${item.isActive}, NOW(), NOW())
              RETURNING id
            `;
            results.success.push({ row: item.rowNumber, id: one[0]?.id, username: item.username, email: item.email });
          } catch (rowError) {
            results.errors.push({ row: item.rowNumber, error: rowError.message });
          }
        }
      }

      if (inserted.length > 0) {
        const idByUsername = new Map(inserted.map(u => [u.username, u.id]));
        for (const item of pending) {
          results.success.push({
            row: item.rowNumber,
            id: idByUsername.get(item.username),
            username: item.username,
            email: item.email,
          });
        }
      }
    }

    // ✅ ភ្ជាប់ព័ត៌មានជួរដើម (username/email/fullName) ទៅ error ដើម្បីដឹងច្បាស់ថាបាត់សិស្សណា
    const failedRows = results.errors.map(err => {
      const raw = rows[err.row - 2] || {};
      return {
        row: err.row,
        username: String(raw.username ?? '').trim(),
        email: String(raw.email ?? '').trim(),
        fullName: String(raw.fullName ?? '').trim(),
        error: err.error,
      };
    });

    return c.json({
      message: `បានបញ្ចូលជោគជ័យ ${results.success.length} នាក់, បរាជ័យ ${failedRows.length}`,
      totalRows: rows.length,
      details: { success: results.success, errors: failedRows }
    });
  } catch (e) {
    console.error('Import users error:', e);
    return c.json({ message: e.message }, 500);
  }
});

adminRouter.get('/users/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const rows = await sql`
      SELECT u.id, u.username, u.email, u."fullName", u.role, u."isActive", u."classId",
             c.name as "className"
      FROM users u
      LEFT JOIN classes c ON u."classId" = c.id
      WHERE u.id = ${id}
    `;
    if (rows.length === 0) return c.json({ message: 'មិនឃើញអ្នកប្រើប្រាស់' }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.post('/users', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { username, email, password, fullName, role, classId, isActive } = await c.req.json();

    const existing = await sql`SELECT id FROM users WHERE email = ${email} OR username = ${username}`;
    if (existing.length > 0) return c.json({ message: 'អ្នកប្រើប្រាស់មានរួចហើយ' }, 400);

    const hashedPassword = await bcryptjs.hash(password || 'password123', 10);
    const finalClassId = classId || null;
    const finalActive = isActive !== undefined ? isActive : true;

    const rows = await sql`
      INSERT INTO users (username, email, password, "fullName", role, "classId", "isActive", "createdAt", "updatedAt")
      VALUES (${username}, ${email}, ${hashedPassword}, ${fullName}, ${role || 'student'}, ${finalClassId}, ${finalActive}, NOW(), NOW())
      RETURNING id, username, email, "fullName", role, "classId", "isActive"
    `;
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.put('/users/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const body = await c.req.json();
    const { username, email, fullName, role, classId, isActive, password } = body;

    // Check if user exists
    const existing = await sql`SELECT id FROM users WHERE id = ${id}`;
    if (existing.length === 0) return c.json({ message: 'មិនឃើញអ្នកប្រើប្រាស់' }, 404);

    if (password) {
      const hashed = await bcryptjs.hash(password, 10);
      await sql`
        UPDATE users SET
          username = COALESCE(${username}, username),
          email = COALESCE(${email}, email),
          "fullName" = COALESCE(${fullName}, "fullName"),
          role = COALESCE(${role}, role),
          "classId" = ${classId !== undefined ? classId : sql`"classId"`},
          "isActive" = COALESCE(${isActive}, "isActive"),
          password = ${hashed},
          "updatedAt" = NOW()
        WHERE id = ${id}
      `;
    } else {
      await sql`
        UPDATE users SET
          username = COALESCE(${username}, username),
          email = COALESCE(${email}, email),
          "fullName" = COALESCE(${fullName}, "fullName"),
          role = COALESCE(${role}, role),
          "classId" = ${classId !== undefined ? classId : sql`"classId"`},
          "isActive" = COALESCE(${isActive}, "isActive"),
          "updatedAt" = NOW()
        WHERE id = ${id}
      `;
    }

    const rows = await sql`SELECT id, username, email, "fullName", role, "classId", "isActive" FROM users WHERE id = ${id}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.delete('/users/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const rows = await sql`SELECT id FROM users WHERE id = ${id}`;
    if (rows.length === 0) return c.json({ message: 'មិនឃើញអ្នកប្រើប្រាស់' }, 404);
    await sql`DELETE FROM users WHERE id = ${id}`;
    return c.json({ message: 'លុបអ្នកប្រើប្រាស់បានជោគជ័យ' });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ═══════════════════════════════════════════════════════════════
// SUBJECTS
// ═══════════════════════════════════════════════════════════════

adminRouter.get('/subjects', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT * FROM subjects ORDER BY "createdAt" DESC`;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/subjects/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT * FROM subjects WHERE id = ${c.req.param('id')}`;
    if (rows.length === 0) return c.json({ message: 'មិនឃើញមុខវិជ្ជា' }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.post('/subjects', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { name, description, teacherId, isActive } = await c.req.json();
    if (!name) return c.json({ message: 'ឈ្មោះមុខវិជ្ជាត្រូវបានទាមទារ' }, 400);

    const ex = await sql`SELECT id FROM subjects WHERE name = ${name}`;
    if (ex.length > 0) return c.json({ message: 'មុខវិជ្ជានេះមានរួចហើយ' }, 400);

    const rows = await sql`
      INSERT INTO subjects (name, description, "teacherId", "isActive", "createdAt", "updatedAt")
      VALUES (${name}, ${description || ''}, ${teacherId || null}, ${isActive !== false}, NOW(), NOW())
      RETURNING *
    `;
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.put('/subjects/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const { name, description, teacherId, isActive } = await c.req.json();

    const ex = await sql`SELECT id FROM subjects WHERE id = ${id}`;
    if (ex.length === 0) return c.json({ message: 'មិនឃើញមុខវិជ្ជា' }, 404);

    await sql`
      UPDATE subjects SET
        name = COALESCE(${name}, name),
        description = COALESCE(${description}, description),
        "teacherId" = COALESCE(${teacherId}, "teacherId"),
        "isActive" = COALESCE(${isActive}, "isActive"),
        "updatedAt" = NOW()
      WHERE id = ${id}
    `;
    const rows = await sql`SELECT * FROM subjects WHERE id = ${id}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.delete('/subjects/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const ex = await sql`SELECT id FROM subjects WHERE id = ${id}`;
    if (ex.length === 0) return c.json({ message: 'មិនឃើញមុខវិជ្ជា' }, 404);
    await sql`DELETE FROM subjects WHERE id = ${id}`;
    return c.json({ message: 'លុបមុខវិជ្ជាបានជោគជ័យ' });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ═══════════════════════════════════════════════════════════════
// QUESTIONS
// ═══════════════════════════════════════════════════════════════

adminRouter.get('/questions', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { subjectId, difficulty, search } = c.req.query();

    let rows;
    if (subjectId && difficulty && search) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q."subjectId" = ${subjectId} AND q.difficulty = ${difficulty} AND q."questionText" ILIKE ${'%' + search + '%'} ORDER BY q."createdAt" DESC`;
    } else if (subjectId && difficulty) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q."subjectId" = ${subjectId} AND q.difficulty = ${difficulty} ORDER BY q."createdAt" DESC`;
    } else if (subjectId && search) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q."subjectId" = ${subjectId} AND q."questionText" ILIKE ${'%' + search + '%'} ORDER BY q."createdAt" DESC`;
    } else if (difficulty && search) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q.difficulty = ${difficulty} AND q."questionText" ILIKE ${'%' + search + '%'} ORDER BY q."createdAt" DESC`;
    } else if (subjectId) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q."subjectId" = ${subjectId} ORDER BY q."createdAt" DESC`;
    } else if (difficulty) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q.difficulty = ${difficulty} ORDER BY q."createdAt" DESC`;
    } else if (search) {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id WHERE q."questionText" ILIKE ${'%' + search + '%'} ORDER BY q."createdAt" DESC`;
    } else {
      rows = await sql`SELECT q.*, s.name as "subjectName" FROM questions q LEFT JOIN subjects s ON q."subjectId" = s.id ORDER BY q."createdAt" DESC`;
    }

    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/questions/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT * FROM questions WHERE id = ${c.req.param('id')}`;
    if (rows.length === 0) return c.json({ message: 'មិនឃើញសំណួរ' }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.post('/questions', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { subjectId, questionText, option_a, option_b, option_c, option_d, correctAnswer, explanation, difficulty, points, imageUrl } = await c.req.json();

    if (!subjectId) return c.json({ message: 'សូមជ្រើសរើសមុខវិជ្ជា' }, 400);
    if (!questionText) return c.json({ message: 'សូមបញ្ចូលសំណួរ' }, 400);
    if (!option_a || !option_b || !option_c || !option_d) return c.json({ message: 'សូមបញ្ចូលជម្រើសទាំងអស់' }, 400);
    if (!correctAnswer) return c.json({ message: 'សូមជ្រើសរើសចម្លើយត្រឹមត្រូវ' }, 400);

    const rows = await sql`
      INSERT INTO questions ("subjectId", "questionText", option_a, option_b, option_c, option_d, "correctAnswer", explanation, difficulty, points, "imageUrl", "createdAt", "updatedAt")
      VALUES (${parseInt(subjectId)}, ${questionText}, ${option_a}, ${option_b}, ${option_c}, ${option_d}, ${correctAnswer.toLowerCase()}, ${explanation || ''}, ${difficulty || 'medium'}, ${points || 1}, ${imageUrl || null}, NOW(), NOW())
      RETURNING *
    `;
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.put('/questions/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const body = await c.req.json();
    const { subjectId, questionText, option_a, option_b, option_c, option_d, correctAnswer, explanation, difficulty, points, imageUrl } = body;

    const ex = await sql`SELECT id FROM questions WHERE id = ${id}`;
    if (ex.length === 0) return c.json({ message: 'មិនឃើញសំណួរ' }, 404);

    await sql`
      UPDATE questions SET
        "subjectId" = COALESCE(${subjectId ? parseInt(subjectId) : null}, "subjectId"),
        "questionText" = COALESCE(${questionText}, "questionText"),
        option_a = COALESCE(${option_a}, option_a),
        option_b = COALESCE(${option_b}, option_b),
        option_c = COALESCE(${option_c}, option_c),
        option_d = COALESCE(${option_d}, option_d),
        "correctAnswer" = COALESCE(${correctAnswer ? correctAnswer.toLowerCase() : null}, "correctAnswer"),
        explanation = COALESCE(${explanation}, explanation),
        difficulty = COALESCE(${difficulty}, difficulty),
        points = COALESCE(${points}, points),
        "imageUrl" = ${imageUrl !== undefined ? imageUrl : sql`"imageUrl"`},
        "updatedAt" = NOW()
      WHERE id = ${id}
    `;
    const rows = await sql`SELECT * FROM questions WHERE id = ${id}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.delete('/questions/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const ex = await sql`SELECT id FROM questions WHERE id = ${id}`;
    if (ex.length === 0) return c.json({ message: 'មិនឃើញសំណួរ' }, 404);
    await sql`DELETE FROM questions WHERE id = ${id}`;
    return c.json({ message: 'លុបសំណួរបានជោគជ័យ' });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ═══════════════════════════════════════════════════════════════
// EXAMS
// ═══════════════════════════════════════════════════════════════

adminRouter.get('/exams', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT e.*, s.name as "subjectName"
      FROM exams e
      LEFT JOIN subjects s ON e."subjectId" = s.id
      ORDER BY e."createdAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/exams/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const exams = await sql`
      SELECT e.*, s.name as "subjectName"
      FROM exams e
      LEFT JOIN subjects s ON e."subjectId" = s.id
      WHERE e.id = ${id}
    `;
    if (exams.length === 0) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);

    const questions = await sql`
      SELECT q.*, eq."order"
      FROM exam_questions eq
      LEFT JOIN questions q ON eq."questionId" = q.id
      WHERE eq."examId" = ${id}
      ORDER BY eq."order" ASC
    `;
    return c.json({ ...exams[0], questions });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.post('/exams', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { title, subjectId, description, duration, startDate, endDate, questionIds, numberOfQuestions } = await c.req.json();

    if (!title) return c.json({ message: 'ត្រូវការចំណងជើងប្រឡង' }, 400);
    if (!subjectId) return c.json({ message: 'ត្រូវការមុខវិជ្ជា' }, 400);
    if (!duration) return c.json({ message: 'ត្រូវការរយៈពេល' }, 400);
    if (!startDate) return c.json({ message: 'ត្រូវការថ្ងៃចាប់ផ្តើម' }, 400);
    if (!endDate) return c.json({ message: 'ត្រូវការថ្ងៃបញ្ចប់' }, 400);

    let totalPoints = 0;
    let totalQuestions = 0;
    let finalQuestionIds = [];

    if (numberOfQuestions && numberOfQuestions > 0) {
      // Random mode
      const available = await sql`
        SELECT id, points FROM questions WHERE "subjectId" = ${subjectId} ORDER BY random() LIMIT ${numberOfQuestions}
      `;
      finalQuestionIds = available.map(q => q.id);
      totalQuestions = numberOfQuestions;
      totalPoints = numberOfQuestions;
    } else if (questionIds && questionIds.length > 0) {
      finalQuestionIds = questionIds;
      const pts = await sql`SELECT SUM(points) as total FROM questions WHERE id = ANY(${finalQuestionIds})`;
      totalPoints = parseInt(pts[0]?.total || finalQuestionIds.length);
      totalQuestions = finalQuestionIds.length;
    } else {
      return c.json({ message: 'ត្រូវការសំណួរ' }, 400);
    }

    const exams = await sql`
      INSERT INTO exams (title, "subjectId", description, duration, "startDate", "endDate", "totalPoints", "totalQuestions", "numberOfQuestions", "isActive", "createdAt", "updatedAt")
      VALUES (${title}, ${subjectId}, ${description || ''}, ${duration}, ${startDate}, ${endDate}, ${totalPoints}, ${totalQuestions}, ${numberOfQuestions || 0}, TRUE, NOW(), NOW())
      RETURNING *
    `;
    const exam = exams[0];

    // Insert exam_questions
    for (let i = 0; i < finalQuestionIds.length; i++) {
      await sql`
        INSERT INTO exam_questions ("examId", "questionId", "order", "createdAt", "updatedAt")
        VALUES (${exam.id}, ${finalQuestionIds[i]}, ${i + 1}, NOW(), NOW())
      `;
    }

    return c.json({ ...exam, questions: finalQuestionIds }, 201);
  } catch (e) {
    console.error('createExam error:', e);
    return c.json({ message: e.message }, 500);
  }
});

adminRouter.put('/exams/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const { title, description, duration, startDate, endDate, isActive } = await c.req.json();

    const ex = await sql`SELECT id FROM exams WHERE id = ${id}`;
    if (ex.length === 0) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);

    await sql`
      UPDATE exams SET
        title = COALESCE(${title}, title),
        description = COALESCE(${description}, description),
        duration = COALESCE(${duration}, duration),
        "startDate" = COALESCE(${startDate}, "startDate"),
        "endDate" = COALESCE(${endDate}, "endDate"),
        "isActive" = COALESCE(${isActive}, "isActive"),
        "updatedAt" = NOW()
      WHERE id = ${id}
    `;
    const rows = await sql`SELECT e.*, s.name as "subjectName" FROM exams e LEFT JOIN subjects s ON e."subjectId" = s.id WHERE e.id = ${id}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.delete('/exams/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const ex = await sql`SELECT id FROM exams WHERE id = ${id}`;
    if (ex.length === 0) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);
    await sql`DELETE FROM exam_questions WHERE "examId" = ${id}`;
    await sql`DELETE FROM exams WHERE id = ${id}`;
    return c.json({ message: 'លុបការប្រឡងបានជោគជ័យ' });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ═══════════════════════════════════════════════════════════════
// RETAKE (ប្រឡងសា) — Admin អនុញ្ញាតឱ្យសិស្សប្រឡងឡើងវិញ
// ═══════════════════════════════════════════════════════════════

let retakesReady = false;

const ensureRetakes = async (sql) => {
  if (retakesReady) return;
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS "exam_retakes" (
        "id" integer GENERATED BY DEFAULT AS IDENTITY,
        "examId" integer NOT NULL,
        "studentId" integer NOT NULL,
        "grantedBy" integer,
        "reason" text,
        "expiresAt" timestamp,
        "usedAt" timestamp,
        "startedAt" timestamp,
        "resultId" integer,
        "createdAt" timestamp NOT NULL DEFAULT NOW(),
        "updatedAt" timestamp NOT NULL DEFAULT NOW(),
        CONSTRAINT "exam_retakes_pkey" PRIMARY KEY ("id")
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS "exam_retakes_exam_student_idx" ON "exam_retakes" ("examId", "studentId")`;
    retakesReady = true;
  } catch (e) {
    console.error('ensureRetakes:', e.message);
  }
};

// ── GET /api/admin/exams/:id/retakes — បញ្ជីសិស្ស + ស្ថានភាពប្រឡងសា ──
adminRouter.get('/exams/:id/retakes', async (c) => {
  try {
    const sql = getSQL(c.env);
    const examId = c.req.param('id');
    await ensureRetakes(sql);

    const exams = await sql`
      SELECT e.id, e.title, e."subjectId", e."totalPoints", e."startDate", e."endDate", e.duration
      FROM exams e WHERE e.id = ${examId}
    `;
    if (!exams.length) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);
    const exam = exams[0];

    // សិស្សទាំងអស់នៃថ្នាក់ដែលរៀនមុខវិជ្ជានេះ
    const students = await sql`
      SELECT DISTINCT u.id, u."fullName", u.username, u."classId", c.name AS "className"
      FROM users u
      JOIN class_subjects cs ON cs."classId" = u."classId"
      LEFT JOIN classes c ON u."classId" = c.id
      WHERE u.role = 'student' AND cs."subjectId" = ${exam.subjectId}
      ORDER BY c.name ASC, u."fullName" ASC
    `;

    const results = await sql`
      SELECT DISTINCT ON ("studentId")
             "studentId", id AS "resultId", "totalScore", percentage, "submittedAt"
      FROM exam_results
      WHERE "examId" = ${examId} AND status = 'completed'
      ORDER BY "studentId", "submittedAt" DESC
    `;

    const attemptCounts = await sql`
      SELECT "studentId", COUNT(*) AS attempts
      FROM exam_results
      WHERE "examId" = ${examId} AND status = 'completed'
      GROUP BY "studentId"
    `;

    const grants = await sql`
      SELECT id, "studentId", "grantedBy", reason, "expiresAt", "usedAt", "startedAt", "resultId", "createdAt",
             CASE WHEN "usedAt" IS NULL
                       AND ("expiresAt" IS NULL OR "expiresAt" >= NOW())
                  THEN 1 ELSE 0 END AS "isOpen"
      FROM exam_retakes
      WHERE "examId" = ${examId}
      ORDER BY "createdAt" DESC
    `;

    const resultMap = new Map(results.map((r) => [Number(r.studentId), r]));
    const attemptMap = new Map(attemptCounts.map((r) => [Number(r.studentId), Number(r.attempts)]));

    const merged = students.map((s) => {
      const myGrants = grants.filter((g) => Number(g.studentId) === Number(s.id));
      // ✅ "ប្រើបាន" = មិនទាន់ប្រើ ហើយមិនទាន់ផុតកំណត់ (គណនាតាម SQL NOW())
      const openGrants = myGrants.filter((g) => Number(g.isOpen) === 1);
      const r = resultMap.get(Number(s.id)) || null;
      return {
        ...s,
        resultId: r ? r.resultId : null,
        totalScore: r ? r.totalScore : null,
        percentage: r && r.percentage != null ? Number(r.percentage) : null,
        submittedAt: r ? r.submittedAt : null,
        attempts: attemptMap.get(Number(s.id)) || 0,
        grantsTotal: myGrants.length,
        grantsUsed: myGrants.length - openGrants.length,
        grantsOpen: openGrants.length,
        openGrantId: openGrants.length ? openGrants[0].id : null,
        openUntil: openGrants.length ? openGrants[0].expiresAt : null
      };
    });

    return c.json({ exam, students: merged, grants });
  } catch (e) {
    console.error('Error in getExamRetakes:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── POST /api/admin/exams/:id/retakes — អនុញ្ញាតប្រឡងសា ────────
adminRouter.post('/exams/:id/retakes', async (c) => {
  try {
    const sql = getSQL(c.env);
    const examId = c.req.param('id');
    const adminId = c.get('user')?.id || null;
    const body = await c.req.json().catch(() => ({}));
    const { studentId, reason, days } = body;

    if (!studentId) return c.json({ message: 'ត្រូវការសិស្ស' }, 400);

    const exams = await sql`SELECT id FROM exams WHERE id = ${examId}`;
    if (!exams.length) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);

    const students = await sql`SELECT id, "fullName" FROM users WHERE id = ${studentId} AND role = 'student'`;
    if (!students.length) return c.json({ message: 'មិនឃើញសិស្ស' }, 404);

    await ensureRetakes(sql);

    // មិនឱ្យអនុញ្ញាតស្ទួន (បើមានការអនុញ្ញាតដែលមិនទាន់ប្រើ ហើយមិនទាន់ផុតកំណត់)
    const open = await sql`
      SELECT id FROM exam_retakes
      WHERE "examId" = ${examId} AND "studentId" = ${studentId} AND "usedAt" IS NULL
        AND ("expiresAt" IS NULL OR "expiresAt" >= NOW())
      LIMIT 1
    `;
    if (open.length > 0) {
      return c.json({ message: 'សិស្សនេះមានការអនុញ្ញាតប្រឡងសាដែលមិនទាន់ប្រើរួចហើយ' }, 400);
    }

    // ចំនួនថ្ងៃផុតកំណត់ (0 ឬទទេ = គ្មានកំណត់)
    // ✅ គណនានៅខាង SQL (NOW() របស់ DB) → មិនប្រើនាឡិកា JS
    const d = Number(days ?? 7);
    const retakeDays = Number.isFinite(d) && d > 0 ? Math.floor(d) : 0;

    const rows = await sql`
      INSERT INTO exam_retakes ("examId", "studentId", "grantedBy", reason, "expiresAt", "createdAt", "updatedAt")
      VALUES (${examId}, ${studentId}, ${adminId}, ${reason || null},
              CASE WHEN ${retakeDays}::int > 0 THEN NOW() + make_interval(days => ${retakeDays}::int) ELSE NULL END,
              NOW(), NOW())
      RETURNING *
    `;

    return c.json({
      message: `បានអនុញ្ញាតឱ្យ ${students[0].fullName} ប្រឡងសាដោយជោគជ័យ`,
      retake: rows[0]
    }, 201);
  } catch (e) {
    console.error('Error in grantRetake:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── DELETE /api/admin/retakes/:id — ដកការអនុញ្ញាតវិញ ────────────
adminRouter.delete('/retakes/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    await ensureRetakes(sql);

    const rows = await sql`SELECT id, "usedAt" FROM exam_retakes WHERE id = ${id}`;
    if (!rows.length) return c.json({ message: 'មិនឃើញការអនុញ្ញាត' }, 404);
    if (rows[0].usedAt) {
      return c.json({ message: 'មិនអាចដកវិញបានទេ — សិស្សបានចាប់ផ្តើមប្រឡងសារួចហើយ' }, 400);
    }

    await sql`DELETE FROM exam_retakes WHERE id = ${id}`;
    return c.json({ message: 'ដកការអនុញ្ញាតប្រឡងសាបានជោគជ័យ' });
  } catch (e) {
    console.error('Error in revokeRetake:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ═══════════════════════════════════════════════════════════════
// CLASS-SUBJECT MANAGEMENT
// ═══════════════════════════════════════════════════════════════

adminRouter.get('/classes-subjects', async (c) => {
  try {
    const sql = getSQL(c.env);
    const classes = await sql`SELECT id, name FROM classes ORDER BY name ASC`;
    const result = [];
    for (const cls of classes) {
      const subjects = await sql`
        SELECT s.* FROM subjects s
        JOIN class_subjects cs ON cs."subjectId" = s.id
        WHERE cs."classId" = ${cls.id}
      `;
      result.push({ ...cls, Subjects: subjects });
    }
    return c.json(result);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/classes/:classId/subjects', async (c) => {
  try {
    const sql = getSQL(c.env);
    const classId = c.req.param('classId');
    const cls = await sql`SELECT id FROM classes WHERE id = ${classId}`;
    if (cls.length === 0) return c.json({ message: 'ថ្នាក់មិនមាន' }, 404);

    const subjects = await sql`
      SELECT s.* FROM subjects s
      JOIN class_subjects cs ON cs."subjectId" = s.id
      WHERE cs."classId" = ${classId}
    `;
    return c.json(subjects);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.put('/classes/:classId/subjects', async (c) => {
  try {
    const sql = getSQL(c.env);
    const classId = Number(c.req.param('classId'));
    if (!Number.isInteger(classId)) {
      return c.json({ message: 'classId មិនត្រឹមត្រូវ' }, 400);
    }

    const body = await c.req.json().catch(() => ({}));
    // ✅ Dedupe + ត្រឹមត្រូវជា integer ប៉ុណ្ណោះ
    const subjectIds = Array.isArray(body.subjectIds)
      ? [...new Set(body.subjectIds.map(Number).filter(Number.isInteger))]
      : [];

    const cls = await sql`SELECT id FROM classes WHERE id = ${classId}`;
    if (cls.length === 0) return c.json({ message: 'ថ្នាក់មិនមាន' }, 404);

    // Delete existing assignments
    await sql`DELETE FROM class_subjects WHERE "classId" = ${classId}`;

    // Insert new ones
    // ⚠️ class_subjects មានតែ classId, subjectId, createdAt
    //    (តារាងពិតមិនមាន "updatedAt" ទេ → បញ្ចូល "updatedAt" ធ្វើឱ្យ 500)
    for (const sid of subjectIds) {
      await sql`
        INSERT INTO class_subjects ("classId", "subjectId")
        SELECT ${classId}::int, ${sid}::int
        WHERE EXISTS (SELECT 1 FROM subjects WHERE id = ${sid}::int)
        ON CONFLICT DO NOTHING
      `;
    }

    const saved = await sql`
      SELECT "subjectId" FROM class_subjects WHERE "classId" = ${classId}
    `;

    return c.json({
      message: 'បានកំណត់មុខវិជ្ជាដល់ថ្នាក់ដោយជោគជ័យ',
      count: saved.length,
      subjectIds: saved.map(r => r.subjectId)
    });
  } catch (e) {
    console.error('Assign subjects error:', e);
    return c.json({ message: e.message }, 500);
  }
});


// ═══════════════════════════════════════════════════════════════
// REPORTS
// ═══════════════════════════════════════════════════════════════

adminRouter.get('/reports/statistics', async (c) => {
  try {
    const sql = getSQL(c.env);
    const [students, teachers, subjects, questions, exams, completed, avg] = await Promise.all([
      sql`SELECT COUNT(*) as count FROM users WHERE role = 'student'`,
      sql`SELECT COUNT(*) as count FROM users WHERE role = 'teacher'`,
      sql`SELECT COUNT(*) as count FROM subjects WHERE "isActive" = TRUE`,
      sql`SELECT COUNT(*) as count FROM questions`,
      sql`SELECT COUNT(*) as count FROM exams`,
      sql`SELECT COUNT(*) as count FROM exam_results WHERE status = 'completed'`,
      sql`SELECT AVG(percentage) as average FROM exam_results WHERE status = 'completed'`
    ]);
    return c.json({
      totalStudents:       parseInt(students[0]?.count  || 0),
      totalTeachers:       parseInt(teachers[0]?.count  || 0),
      totalSubjects:       parseInt(subjects[0]?.count  || 0),
      totalQuestions:      parseInt(questions[0]?.count || 0),
      totalExams:          parseInt(exams[0]?.count     || 0),
      totalCompletedExams: parseInt(completed[0]?.count || 0),
      averageScore: parseFloat(avg[0]?.average || 0).toFixed(2)
    });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/class-statistics', async (c) => {
  try {
    const sql = getSQL(c.env);
    const studentStats = await sql`
      SELECT c.id AS "classId", c.name AS "className", COUNT(u.id) AS "totalStudents"
      FROM classes c
      LEFT JOIN users u ON u."classId" = c.id AND u.role = 'student'
      GROUP BY c.id, c.name ORDER BY c.name ASC
    `;
    const subjectStats = await sql`
      SELECT cs."classId", string_agg(s.name, ', ' ORDER BY s.name) AS subjects
      FROM class_subjects cs
      JOIN subjects s ON cs."subjectId" = s.id
      GROUP BY cs."classId"
    `;
    const examStats = await sql`
      SELECT u."classId",
        COUNT(DISTINCT er.id) AS "totalExams",
        COUNT(DISTINCT er."studentId") AS "studentsExamined",
        SUM(CASE WHEN er.percentage >= 70 THEN 1 ELSE 0 END) AS passed,
        SUM(CASE WHEN er.percentage >= 50 AND er.percentage < 70 THEN 1 ELSE 0 END) AS average,
        SUM(CASE WHEN er.percentage < 50 THEN 1 ELSE 0 END) AS failed,
        ROUND(AVG(er.percentage), 1) AS "avgScore"
      FROM exam_results er
      JOIN users u ON er."studentId" = u.id
      WHERE er.status = 'completed' AND u."classId" IS NOT NULL
      GROUP BY u."classId"
    `;
    const upcomingExams = await sql`
      SELECT cs."classId", e.title, e."startDate", e."endDate", s.name AS "subjectName"
      FROM exams e
      JOIN subjects s ON e."subjectId" = s.id
      JOIN class_subjects cs ON cs."subjectId" = s.id
      WHERE e."isActive" = TRUE AND e."endDate" >= NOW()
      ORDER BY e."startDate" ASC
    `;

    const subjectMap = {};
    for (const s of subjectStats) subjectMap[s.classId] = s.subjects;
    const examMap = {};
    for (const e of examStats) examMap[e.classId] = e;
    const upcomingMap = {};
    for (const u of upcomingExams) {
      if (!upcomingMap[u.classId]) upcomingMap[u.classId] = [];
      upcomingMap[u.classId].push(u);
    }

    const result = studentStats.map(cls => ({
      ...cls,
      subjects: subjectMap[cls.classId] || '',
      ...(examMap[cls.classId] || {}),
      upcomingExams: upcomingMap[cls.classId] || []
    }));

    return c.json(result);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── 🎓 GET /reports/class-students — បញ្ជីសិស្សតាមថ្នាក់ (ត្រួតពិនិត្យពេល import) ──
adminRouter.get('/reports/class-students', async (c) => {
  try {
    const sql = getSQL(c.env);
    const [classRows, students] = await Promise.all([
      sql`
        SELECT c.id, c.name,
               COUNT(u.id) FILTER (WHERE u.role = 'student') AS "totalStudents"
        FROM classes c
        LEFT JOIN users u ON u."classId" = c.id
        GROUP BY c.id, c.name
        ORDER BY c.name ASC
      `,
      sql`
        SELECT id, username, email, "fullName", "classId", "isActive", "createdAt"
        FROM users
        WHERE role = 'student'
        ORDER BY "classId" ASC NULLS FIRST, "fullName" ASC
      `,
    ]);

    return c.json({
      classes: classRows.map(cls => ({
        id: cls.id,
        name: cls.name,
        totalStudents: Number(cls.totalStudents || 0),
      })),
      students,
      totalStudents: students.length,
      noClass: students.filter(s => !s.classId).length,
    });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/exam-results', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT er.*, u."fullName" as "studentName", u.email as "studentEmail",
             c.name as "className", e.title as "examTitle", e."totalPoints"
      FROM exam_results er
      JOIN users u ON er."studentId" = u.id
      LEFT JOIN classes c ON u."classId" = c.id
      JOIN exams e ON er."examId" = e.id
      ORDER BY er."submittedAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/student-performance', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT u.id, u."fullName", u.email, c.name as "className",
             COUNT(er.id) as "totalExamsTaken",
             SUM(er."totalScore") as "totalScore",
             SUM(e."totalPoints") as "totalPossible",
             AVG(er.percentage) as "averagePercentage"
      FROM users u
      LEFT JOIN classes c ON u."classId" = c.id
      LEFT JOIN exam_results er ON u.id = er."studentId" AND er.status = 'completed'
      LEFT JOIN exams e ON er."examId" = e.id
      WHERE u.role = 'student'
      GROUP BY u.id, u."fullName", u.email, c.name
      ORDER BY "averagePercentage" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/subject-performance', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT s.id, s.name as "subjectName",
             COUNT(DISTINCT er.id) as "totalExams",
             COUNT(DISTINCT er."studentId") as "totalStudents",
             AVG(er.percentage) as "averageScore"
      FROM subjects s
      LEFT JOIN exams e ON s.id = e."subjectId"
      LEFT JOIN exam_results er ON e.id = er."examId" AND er.status = 'completed'
      GROUP BY s.id, s.name
      ORDER BY "averageScore" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/exam-analytics', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT e.id, e.title, s.name as "subjectName",
             COUNT(er.id) as "totalAttempts",
             AVG(er.percentage) as "averageScore",
             MAX(er.percentage) as "highestScore",
             MIN(er.percentage) as "lowestScore"
      FROM exams e
      LEFT JOIN subjects s ON e."subjectId" = s.id
      LEFT JOIN exam_results er ON e.id = er."examId" AND er.status = 'completed'
      GROUP BY e.id, e.title, s.name
      ORDER BY "totalAttempts" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/top-students', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT u.id, u."fullName", u.email, c.name as "className",
             AVG(er.percentage) as "averageScore",
             COUNT(er.id) as "totalExams"
      FROM users u
      LEFT JOIN classes c ON u."classId" = c.id
      JOIN exam_results er ON u.id = er."studentId" AND er.status = 'completed'
      WHERE u.role = 'student'
      GROUP BY u.id, u."fullName", u.email, c.name
      ORDER BY "averageScore" DESC
      LIMIT 10
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

adminRouter.get('/reports/recent-activities', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`
      SELECT er.id, er.percentage, er."submittedAt", er.status,
             u."fullName" as "studentName",
             e.title as "examTitle"
      FROM exam_results er
      JOIN users u ON er."studentId" = u.id
      JOIN exams e ON er."examId" = e.id
      ORDER BY er."submittedAt" DESC
      LIMIT 20
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ═══════════════════════════════════════════════════════════════
// EXPORT (Excel via SheetJS, PDF via pdf-lib)
// ═══════════════════════════════════════════════════════════════

// ── Export Exam Results (Excel) ───────────────────────────────
adminRouter.get('/export/exam-results', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { examId } = c.req.query();

    let results;
    if (examId) {
      results = await sql`
        SELECT er.*, u."fullName" as "studentName", u.email as "studentEmail",
               c.name as "className", e.title as "examTitle", e."totalPoints"
        FROM exam_results er
        JOIN users u ON er."studentId" = u.id
        LEFT JOIN classes c ON u."classId" = c.id
        JOIN exams e ON er."examId" = e.id
        WHERE er."examId" = ${examId}
        ORDER BY er."submittedAt" DESC
      `;
    } else {
      results = await sql`
        SELECT er.*, u."fullName" as "studentName", u.email as "studentEmail",
               c.name as "className", e.title as "examTitle", e."totalPoints"
        FROM exam_results er
        JOIN users u ON er."studentId" = u.id
        LEFT JOIN classes c ON u."classId" = c.id
        JOIN exams e ON er."examId" = e.id
        ORDER BY er."submittedAt" DESC
      `;
    }

    const { utils, write } = await import('xlsx');
    const wsData = [
      ['លេខរៀង', 'ឈ្មោះសិស្ស', 'អ៊ីមែល', 'ថ្នាក់', 'ការប្រឡង', 'ពិន្ទុ', 'ពិន្ទុសរុប', 'ភាគរយ', 'លទ្ធផល', 'ថ្ងៃប្រឡង'],
      ...results.map((r, i) => {
        const pct = parseFloat(r.percentage).toFixed(2);
        const status = pct >= 70 ? 'ជាប់' : pct >= 50 ? 'មធ្យម' : 'ធ្លាក់';
        return [i + 1, r.studentName, r.studentEmail, r.className || '—', r.examTitle, r.totalScore, r.totalPoints, `${pct}%`, status, new Date(r.submittedAt).toLocaleString('km-KH')];
      })
    ];

    const wb = utils.book_new();
    const ws = utils.aoa_to_sheet(wsData);
    utils.book_append_sheet(wb, ws, 'លទ្ធផលប្រឡង');
    const buf = write(wb, { type: 'buffer', bookType: 'xlsx' });

    return new Response(buf, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename=exam_results_${Date.now()}.xlsx`
      }
    });
  } catch (e) {
    console.error('Export exam results error:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── Export Student Performance (Excel) ────────────────────────
adminRouter.get('/export/student-performance', async (c) => {
  try {
    const sql = getSQL(c.env);
    const results = await sql`
      SELECT u.id, u."fullName", u.email, c.name as "className",
             COUNT(er.id) as "totalExamsTaken",
             SUM(er."totalScore") as "totalScore",
             SUM(e."totalPoints") as "totalPossible",
             AVG(er.percentage) as "averagePercentage"
      FROM users u
      LEFT JOIN classes c ON u."classId" = c.id
      LEFT JOIN exam_results er ON u.id = er."studentId" AND er.status = 'completed'
      LEFT JOIN exams e ON er."examId" = e.id
      WHERE u.role = 'student'
      GROUP BY u.id, u."fullName", u.email, c.name
      ORDER BY "averagePercentage" DESC
    `;

    const { utils, write } = await import('xlsx');
    const wsData = [
      ['លេខរៀង', 'ឈ្មោះសិស្ស', 'អ៊ីមែល', 'ថ្នាក់', 'ចំនួនប្រឡង', 'ពិន្ទុសរុប', 'ពិន្ទុអាចបាន', 'មធ្យមភាគរយ', 'កម្រិត'],
      ...results.map((s, i) => {
        const avg = parseFloat(s.averagePercentage) || 0;
        const level = avg >= 70 ? 'ពូកែ' : avg >= 50 ? 'ល្អ' : 'ត្រូវការកែលម្អ';
        return [i + 1, s.fullName, s.email, s.className || '—', s.totalExamsTaken || 0, s.totalScore || 0, s.totalPossible || 0, `${avg.toFixed(2)}%`, level];
      })
    ];

    const wb = utils.book_new();
    utils.book_append_sheet(wb, utils.aoa_to_sheet(wsData), 'ដំណើរការសិស្ស');
    const buf = write(wb, { type: 'buffer', bookType: 'xlsx' });

    return new Response(buf, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename=student_performance_${Date.now()}.xlsx`
      }
    });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── Export Subject Performance (Excel) ────────────────────────
adminRouter.get('/export/subject-performance', async (c) => {
  try {
    const sql = getSQL(c.env);
    const results = await sql`
      SELECT s.id, s.name as "subjectName",
             COUNT(DISTINCT er.id) as "totalExams",
             COUNT(DISTINCT er."studentId") as "totalStudents",
             AVG(er.percentage) as "averageScore"
      FROM subjects s
      LEFT JOIN exams e ON s.id = e."subjectId"
      LEFT JOIN exam_results er ON e.id = er."examId" AND er.status = 'completed'
      GROUP BY s.id, s.name
      ORDER BY "averageScore" DESC
    `;

    const { utils, write } = await import('xlsx');
    const wsData = [
      ['លេខរៀង', 'មុខវិជ្ជា', 'ចំនួនការប្រឡង', 'ចំនួនសិស្ស', 'ពិន្ទុមធ្យម'],
      ...results.map((s, i) => [i + 1, s.subjectName, s.totalExams || 0, s.totalStudents || 0, `${(parseFloat(s.averageScore) || 0).toFixed(2)}%`])
    ];

    const wb = utils.book_new();
    utils.book_append_sheet(wb, utils.aoa_to_sheet(wsData), 'ដំណើរការមុខវិជ្ជា');
    const buf = write(wb, { type: 'buffer', bookType: 'xlsx' });

    return new Response(buf, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename=subject_performance_${Date.now()}.xlsx`
      }
    });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── Export Result as PDF (ទិន្នន័យ JSON) ──────────────────────────
// ⚠️ IMPORTANT: path នេះបញ្ចប់ដោយ `/pdf` ប៉ុន្តែវា **មិនផ្ញើ PDF** — វាផ្ញើ JSON
//    ({ result, answers }) ទៅ frontend វិញ។
//    មូលហេតុ: pdf-lib មិនគាំទ្រការតម្រៀបអក្សរខ្មែរ (complex script shaping)
//    ហើយ pdfkit មិនដំណើរការលើ Workers (ត្រូវការ `fs` + Node streams)។
//    Frontend (`src/utils/examResultReport.js`) យក JSON នេះទៅបង្ហាញជា A4
//    រួចប្រើ browser "Print → Save as PDF" → អក្សរខ្មែរត្រឹមត្រូវ ១០០%។
adminRouter.get('/export/result/:resultId/pdf', async (c) => {
  try {
    const sql = getSQL(c.env);
    const resultId = c.req.param('resultId');

    const result = await sql`
      SELECT er.*,
             u."fullName" as "studentName", u.email as "studentEmail", u.username,
             c.name as "className",
             e.title as "examTitle", e."totalPoints", e.duration,
             s.name as "subjectName"
      FROM exam_results er
      JOIN users u ON er."studentId" = u.id
      LEFT JOIN classes c ON u."classId" = c.id
      JOIN exams e ON er."examId" = e.id
      JOIN subjects s ON e."subjectId" = s.id
      WHERE er.id = ${resultId}
    `;

    if (!result || result.length === 0) return c.json({ message: 'Result not found' }, 404);

    const answers = await sql`
      SELECT sa."selectedOption", sa."isCorrect", sa."pointsEarned",
             q."questionText", q."correctAnswer", q.points,
             q.option_a, q.option_b, q.option_c, q.option_d,
             q."imageUrl"
      FROM student_answers sa
      JOIN questions q ON sa."questionId" = q.id
      WHERE sa."resultId" = ${resultId}
      ORDER BY sa.id ASC
    `;

    // JSON ទៅ frontend → បង្ហាញ A4 រួច "Print → Save as PDF"
    return c.json({ result: result[0], answers });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ═══════════════════════════════════════════════════════════════
// SYSTEM SETTINGS (ការកំណត់ប្រព័ន្ធ)
// ═══════════════════════════════════════════════════════════════

// ── GET /api/admin/settings/registration — ពិនិត្យស្ថានភាពចុះឈ្មោះ ─
adminRouter.get('/settings/registration', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT value FROM system_settings WHERE key = 'allow_registration'`;
    const allow = rows.length > 0 ? rows[0].value === 'true' : true;
    return c.json({ allowRegistration: allow });
  } catch (e) {
    console.error('Error fetching registration setting:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── PUT /api/admin/settings/registration — បើក ឬ បិទការចុះឈ្មោះ ──
adminRouter.put('/settings/registration', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { allowRegistration } = await c.req.json();
    const val = allowRegistration ? 'true' : 'false';

    await sql`
      INSERT INTO system_settings (key, value, "updatedAt")
      VALUES ('allow_registration', ${val}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = ${val}, "updatedAt" = NOW()
    `;

    return c.json({
      allowRegistration: !!allowRegistration,
      message: allowRegistration ? 'បានបើកការចុះឈ្មោះសិស្សដោយជោគជ័យ' : 'បានបិទការចុះឈ្មោះសិស្សដោយជោគជ័យ'
    });
  } catch (e) {
    console.error('Error updating registration setting:', e);
    return c.json({ message: e.message }, 500);
  }
});

export default adminRouter;


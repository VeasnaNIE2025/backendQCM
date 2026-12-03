// src/routes/teacher.js — Teacher routes for Cloudflare Workers (Hono)
// ✅ Replaces: controllers/teacherController.js + routes/teacherRoutes.js

import { Hono } from 'hono';
import { getSQL } from '../db.js';
import { protect } from '../middleware/auth.js';

const teacher = new Hono();

// ── All routes require auth ────────────────────────────────────
teacher.use('/*', protect);

// ── GET /api/teacher/subjects — មុខវិជ្ជារបស់គ្រូ ──────────────
teacher.get('/subjects', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const rows = await sql`
      SELECT * FROM subjects WHERE "teacherId" = ${teacherId} AND "isActive" = TRUE
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── GET /api/teacher/stats ─────────────────────────────────────
teacher.get('/stats', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const [q, s] = await Promise.all([
      sql`SELECT COUNT(q.id) as "totalQuestions" FROM questions q JOIN subjects s ON q."subjectId" = s.id WHERE s."teacherId" = ${teacherId}`,
      sql`SELECT COUNT(DISTINCT er."studentId") as "totalStudents" FROM exam_results er JOIN exams e ON er."examId" = e.id JOIN subjects s ON e."subjectId" = s.id WHERE s."teacherId" = ${teacherId} AND er.status = 'completed'`
    ]);
    return c.json({
      totalQuestions: parseInt(q[0]?.totalQuestions || 0),
      totalStudents: parseInt(s[0]?.totalStudents || 0)
    });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── GET /api/teacher/questions ─────────────────────────────────
teacher.get('/questions', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const { subjectId, search } = c.req.query();

    let rows;
    if (subjectId && search) {
      rows = await sql`
        SELECT q.*, s.name as "subjectName"
        FROM questions q JOIN subjects s ON q."subjectId" = s.id
        WHERE s."teacherId" = ${teacherId} AND q."subjectId" = ${subjectId}
        AND q."questionText" ILIKE ${'%' + search + '%'}
        ORDER BY q."createdAt" DESC
      `;
    } else if (subjectId) {
      rows = await sql`
        SELECT q.*, s.name as "subjectName"
        FROM questions q JOIN subjects s ON q."subjectId" = s.id
        WHERE s."teacherId" = ${teacherId} AND q."subjectId" = ${subjectId}
        ORDER BY q."createdAt" DESC
      `;
    } else if (search) {
      rows = await sql`
        SELECT q.*, s.name as "subjectName"
        FROM questions q JOIN subjects s ON q."subjectId" = s.id
        WHERE s."teacherId" = ${teacherId} AND q."questionText" ILIKE ${'%' + search + '%'}
        ORDER BY q."createdAt" DESC
      `;
    } else {
      rows = await sql`
        SELECT q.*, s.name as "subjectName"
        FROM questions q JOIN subjects s ON q."subjectId" = s.id
        WHERE s."teacherId" = ${teacherId}
        ORDER BY q."createdAt" DESC
      `;
    }
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── POST /api/teacher/questions ────────────────────────────────
teacher.post('/questions', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const { subjectId, questionText, option_a, option_b, option_c, option_d, correctAnswer, explanation, difficulty, points, imageUrl } = await c.req.json();

    // Verify subject belongs to this teacher
    const subject = await sql`SELECT id FROM subjects WHERE id = ${subjectId} AND "teacherId" = ${teacherId}`;
    if (!subject.length) return c.json({ message: 'អ្នកមិនមានសិទ្ធិបន្ថែមសំណួរទៅមុខវិជ្ជានេះទេ' }, 403);

    const rows = await sql`
      INSERT INTO questions ("subjectId", "questionText", option_a, option_b, option_c, option_d, "correctAnswer", explanation, difficulty, points, "imageUrl", "createdAt", "updatedAt")
      VALUES (${subjectId}, ${questionText}, ${option_a}, ${option_b}, ${option_c}, ${option_d}, ${correctAnswer}, ${explanation || ''}, ${difficulty || 'medium'}, ${points || 1}, ${imageUrl || null}, NOW(), NOW())
      RETURNING *
    `;
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── PUT /api/teacher/questions/:id ────────────────────────────
teacher.put('/questions/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const questionId = c.req.param('id');
    const { questionText, option_a, option_b, option_c, option_d, correctAnswer, explanation, difficulty, points, imageUrl } = await c.req.json();

    const check = await sql`
      SELECT q.id FROM questions q JOIN subjects s ON q."subjectId" = s.id
      WHERE q.id = ${questionId} AND s."teacherId" = ${teacherId}
    `;
    if (!check.length) return c.json({ message: 'អ្នកមិនមានសិទ្ធិកែប្រែសំណួរនេះទេ' }, 403);

    await sql`
      UPDATE questions SET
        "questionText" = COALESCE(${questionText}, "questionText"),
        option_a = COALESCE(${option_a}, option_a),
        option_b = COALESCE(${option_b}, option_b),
        option_c = COALESCE(${option_c}, option_c),
        option_d = COALESCE(${option_d}, option_d),
        "correctAnswer" = COALESCE(${correctAnswer}, "correctAnswer"),
        explanation = COALESCE(${explanation}, explanation),
        difficulty = COALESCE(${difficulty}, difficulty),
        points = COALESCE(${points}, points),
        "imageUrl" = ${imageUrl !== undefined ? imageUrl : sql`"imageUrl"`},
        "updatedAt" = NOW()
      WHERE id = ${questionId}
    `;
    const rows = await sql`SELECT * FROM questions WHERE id = ${questionId}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── DELETE /api/teacher/questions/:id ─────────────────────────
teacher.delete('/questions/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const questionId = c.req.param('id');

    const check = await sql`
      SELECT q.id FROM questions q JOIN subjects s ON q."subjectId" = s.id
      WHERE q.id = ${questionId} AND s."teacherId" = ${teacherId}
    `;
    if (!check.length) return c.json({ message: 'អ្នកមិនមានសិទ្ធិលុបសំណួរនេះទេ' }, 403);
    await sql`DELETE FROM questions WHERE id = ${questionId}`;
    return c.json({ message: 'លុបសំណួរបានជោគជ័យ' });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── GET /api/teacher/reports ───────────────────────────────────
teacher.get('/reports', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const rows = await sql`
      SELECT er.*, u."fullName" as "studentName", u.email as "studentEmail",
             e.title as "examTitle", e."totalPoints",
             s.name as "subjectName", c.name as "className"
      FROM exam_results er
      JOIN exams e ON er."examId" = e.id
      JOIN subjects s ON e."subjectId" = s.id
      JOIN users u ON er."studentId" = u.id
      LEFT JOIN classes c ON u."classId" = c.id
      WHERE s."teacherId" = ${teacherId} AND er.status = 'completed'
      ORDER BY er."submittedAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── GET /api/teacher/classes ───────────────────────────────────
teacher.get('/classes', async (c) => {
  try {
    const sql = getSQL(c.env);
    const rows = await sql`SELECT id, name FROM classes ORDER BY name ASC`;
    return c.json({ classes: rows });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── Assignment routes ──────────────────────────────────────────
teacher.get('/assignments', async (c) => {
  try {
    const sql = getSQL(c.env);
    const teacherId = c.get('user').id;
    const rows = await sql`
      SELECT a.*, s.name as "subjectName"
      FROM assignments a
      JOIN subjects s ON a."subjectId" = s.id
      WHERE s."teacherId" = ${teacherId}
      ORDER BY a."createdAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

teacher.get('/assignments/:subjectId', async (c) => {
  try {
    const sql = getSQL(c.env);
    const subjectId = c.req.param('subjectId');
    const rows = await sql`
      SELECT a.*, s.name as "subjectName"
      FROM assignments a
      JOIN subjects s ON a."subjectId" = s.id
      WHERE a."subjectId" = ${subjectId}
      ORDER BY a."createdAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

teacher.post('/assignments', async (c) => {
  try {
    const sql = getSQL(c.env);
    const { subjectId, title, description, dueDate, totalPoints, maxScore, classId } = await c.req.json();
    const teacherId = c.get('user').id;
    const points = Number(totalPoints ?? maxScore ?? 100);

    if (!subjectId) return c.json({ message: 'សូមជ្រើសរើសមុខវិជ្ជា' }, 400);
    if (!classId)   return c.json({ message: 'សូមជ្រើសរើសថ្នាក់' }, 400);
    if (!dueDate)   return c.json({ message: 'សូមបញ្ចូលកាលបរិច្ឆេទផុតកំណត់' }, 400);

    const rows = await sql`
      INSERT INTO assignments ("subjectId", title, description, "dueDate", "totalPoints", "classId", "createdBy", "createdAt", "updatedAt")
      VALUES (${Number(subjectId)}, ${title}, ${description || ''}, ${dueDate}, ${points}, ${Number(classId)}, ${Number(teacherId)}, NOW(), NOW())
      RETURNING *
    `;
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

teacher.put('/assignments/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const id = c.req.param('id');
    const { title, description, dueDate, totalPoints, maxScore, classId } = await c.req.json();
    const points = totalPoints ?? maxScore;
    await sql`
      UPDATE assignments SET
        title = COALESCE(${title}, title),
        description = COALESCE(${description}, description),
        "dueDate" = COALESCE(${dueDate}, "dueDate"),
        "totalPoints" = COALESCE(${points !== undefined && points !== null && points !== '' ? Number(points) : null}, "totalPoints"),
        "classId" = COALESCE(${classId ? Number(classId) : null}, "classId"),
        "updatedAt" = NOW()
      WHERE id = ${id}
    `;
    const rows = await sql`SELECT * FROM assignments WHERE id = ${id}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

teacher.delete('/assignments/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    await sql`DELETE FROM assignments WHERE id = ${c.req.param('id')}`;
    return c.json({ message: 'លុបបានជោគជ័យ' });
  } catch (e) { return c.json({ message: e.message }, 500); }
});

teacher.get('/submissions/:assignmentId', async (c) => {
  try {
    const sql = getSQL(c.env);
    const assignmentId = c.req.param('assignmentId');
    const rows = await sql`
      SELECT sub.*, u."fullName" as "studentName"
      FROM submissions sub
      JOIN users u ON sub."studentId" = u.id
      WHERE sub."assignmentId" = ${assignmentId}
      ORDER BY sub."createdAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

teacher.put('/submissions/:submissionId/grade', async (c) => {
  try {
    const sql = getSQL(c.env);
    const submissionId = c.req.param('submissionId');
    const { grade, feedback } = await c.req.json();
    await sql`
      UPDATE submissions SET
        grade = ${grade},
        feedback = ${feedback || null},
        status = 'graded',
        "gradedAt" = NOW(),
        "updatedAt" = NOW()
      WHERE id = ${submissionId}
    `;
    const rows = await sql`SELECT * FROM submissions WHERE id = ${submissionId}`;
    return c.json(rows[0]);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

export default teacher;


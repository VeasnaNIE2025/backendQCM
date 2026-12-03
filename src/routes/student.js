// src/routes/student.js — Student routes for Cloudflare Workers (Hono)
// ✅ Replaces: controllers/studentExamController.js + routes/studentRoutes.js

import { Hono } from 'hono';
import { getSQL } from '../db.js';
import { protect } from '../middleware/auth.js';

const student = new Hono();

// ── All routes require auth ────────────────────────────────────
student.use('/*', protect);

// ── Helper: Parse DB date as UTC ──────────────────────────────
const parseUTC = (str) => {
  if (!str) return null;
  if (str instanceof Date) return str;
  const s = str.toString().trim();
  return new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
};

// ── GET /api/student/exams — ទាញការប្រឡងដែលអាចធ្វើ ───────────
student.get('/exams', async (c) => {
  try {
    const sql = getSQL(c.env);
    const studentId = c.get('user').id;

    const users = await sql`SELECT "classId" FROM users WHERE id = ${studentId}`;
    if (!users.length) return c.json({ message: 'Student not found' }, 404);
    const classId = users[0].classId;

    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

    const exams = await sql`
      SELECT e.*, s.name as "subjectName"
      FROM exams e
      JOIN subjects s ON e."subjectId" = s.id
      JOIN class_subjects cs ON cs."subjectId" = s.id
      WHERE cs."classId" = ${classId}
      AND e."isActive" = TRUE
      AND e."endDate" >= ${now}
      ORDER BY e."startDate" ASC
    `;
    return c.json(exams);
  } catch (e) {
    console.error('Error in getAvailableExams:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── GET /api/student/exams/:id — ទាញព័ត៌មានការប្រឡង ─────────
student.get('/exams/:id', async (c) => {
  try {
    const sql = getSQL(c.env);
    const examId = c.req.param('id');
    const studentId = c.get('user').id;

    const exams = await sql`
      SELECT e.*, s.name as "subjectName"
      FROM exams e
      LEFT JOIN subjects s ON e."subjectId" = s.id
      WHERE e.id = ${examId}
    `;
    if (!exams.length) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);

    const examData = exams[0];
    const isRandomMode = examData.numberOfQuestions && examData.numberOfQuestions > 0;

    const now = new Date();
    const startDate = parseUTC(examData.startDate);
    const endDate = parseUTC(examData.endDate);

    if (now < startDate) return c.json({ message: 'ការប្រឡងមិនទាន់ចាប់ផ្តើម' }, 400);
    if (now > endDate) return c.json({ message: 'ការប្រឡងបានបញ្ចប់ហើយ' }, 400);

    // Check if already completed
    const existing = await sql`
      SELECT id FROM exam_results WHERE "examId" = ${examId} AND "studentId" = ${studentId} AND status = 'completed'
    `;
    if (existing.length > 0) return c.json({ message: 'អ្នកបានធ្វើការប្រឡងនេះរួចហើយ' }, 400);

    // Check for existing student_exam_questions assignment
    let studentQuestions = await sql`
      SELECT * FROM student_exam_questions WHERE "examId" = ${examId} AND "studentId" = ${studentId}
    `;

    let questions = [];

    if (studentQuestions.length === 0) {
      let rows;

      if (isRandomMode) {
        const available = await sql`
          SELECT q.* FROM exam_questions eq
          LEFT JOIN questions q ON eq."questionId" = q.id
          WHERE eq."examId" = ${examId}
          ORDER BY random()
          LIMIT ${examData.numberOfQuestions}
        `;
        rows = available.filter(q => q && q.id != null).map((q, i) => ({ questionId: q.id, order: i }));
        questions = available.map(q => ({ ...q, points: 1 }));
      } else {
        const manual = await sql`
          SELECT q.*, eq."order"
          FROM exam_questions eq
          LEFT JOIN questions q ON eq."questionId" = q.id
          WHERE eq."examId" = ${examId}
          ORDER BY eq."order" ASC
        `;
        rows = manual.filter(q => q && q.id != null).map((q, i) => ({ questionId: q.id, order: i }));
        questions = manual;
      }

      // Insert តែ 1 query (table ពិតគ្មាន column "updatedAt")
      if (rows.length > 0) {
        await sql`
          INSERT INTO student_exam_questions ("examId", "studentId", "questionId", "order", "createdAt")
          SELECT ${Number(examId)}::int, ${Number(studentId)}::int, x."questionId", x."order", NOW()
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x("questionId" int, "order" int)
        `;
      }
    } else {
      questions = await sql`
        SELECT q.*, seq."order"
        FROM student_exam_questions seq
        LEFT JOIN questions q ON seq."questionId" = q.id
        WHERE seq."examId" = ${examId} AND seq."studentId" = ${studentId}
        ORDER BY seq."order" ASC
      `;
      if (isRandomMode) questions = questions.map(q => ({ ...q, points: 1 }));
    }

    return c.json({ ...examData, Questions: questions });
  } catch (e) {
    console.error('Error in getExamDetails:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── POST /api/student/exams/:id/submit ─────────────────────────
student.post('/exams/:id/submit', async (c) => {
  try {
    const sql = getSQL(c.env);
    const examId = c.req.param('id');
    const studentId = c.get('user').id;

    let { answers } = await c.req.json();

    console.log('========== SUBMIT EXAM ==========');
    console.log('ExamId:', examId, '| StudentId:', studentId);

    if (!answers) {
      answers = [];
    } else if (!Array.isArray(answers)) {
      const maxIdx = Math.max(...Object.keys(answers).map(Number));
      answers = Array.from({ length: maxIdx + 1 }, (_, i) => answers[i] || '');
    }

    const exams = await sql`
      SELECT e.*, s.name as "subjectName"
      FROM exams e
      LEFT JOIN subjects s ON e."subjectId" = s.id
      WHERE e.id = ${examId}
    `;
    if (!exams.length) return c.json({ message: 'មិនឃើញការប្រឡង' }, 404);

    const examData = exams[0];
    const isRandomMode = examData.numberOfQuestions && examData.numberOfQuestions > 0;

    const existingResult = await sql`
      SELECT id FROM exam_results WHERE "examId" = ${examId} AND "studentId" = ${studentId} AND status = 'completed'
    `;
    if (existingResult.length > 0) return c.json({ message: 'អ្នកបានបញ្ជូនចម្លើយរួចហើយ' }, 400);

    // Get questions for this student
    let questions = await sql`
      SELECT q.id, q.points, q."correctAnswer", seq."order"
      FROM student_exam_questions seq
      LEFT JOIN questions q ON seq."questionId" = q.id
      WHERE seq."examId" = ${examId} AND seq."studentId" = ${studentId}
      ORDER BY seq."order" ASC
    `;

    if (questions.length === 0) {
      questions = await sql`
        SELECT q.id, q.points, q."correctAnswer", eq."order"
        FROM exam_questions eq
        LEFT JOIN questions q ON eq."questionId" = q.id
        WHERE eq."examId" = ${examId}
        ORDER BY eq."order" ASC
      `;
    }

    if (questions.length === 0) return c.json({ message: 'មិនឃើញសំណួរ' }, 404);
    if (isRandomMode) questions = questions.map(q => ({ ...q, points: 1 }));

    let totalScore = 0;
    const studentAnswers = [];

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const userAnswer = (answers[i] || '').toString().toLowerCase().trim();
      const correctAnswer = (q.correctAnswer || '').toString().toLowerCase().trim();
      const isCorrect = userAnswer !== '' && userAnswer === correctAnswer;
      const pointsEarned = isCorrect ? (q.points || 1) : 0;
      totalScore += pointsEarned;
      studentAnswers.push({ questionId: q.id, selectedOption: userAnswer, isCorrect, pointsEarned });
    }

    const actualTotalPoints = questions.reduce((sum, q) => sum + (q.points || 1), 0);
    const percentage = actualTotalPoints > 0 ? (totalScore / actualTotalPoints) * 100 : 0;

    // Save result
    const resultRows = await sql`
      INSERT INTO exam_results ("examId", "studentId", "totalScore", percentage, "submittedAt", status, "createdAt", "updatedAt")
      VALUES (${examId}, ${studentId}, ${totalScore}, ${percentage}, NOW(), 'completed', NOW(), NOW())
      RETURNING id
    `;
    const resultId = resultRows[0].id;

    // Save student answers
    for (const ans of studentAnswers) {
      await sql`
        INSERT INTO student_answers ("resultId", "questionId", "selectedOption", "isCorrect", "pointsEarned", "createdAt", "updatedAt")
        VALUES (${resultId}, ${ans.questionId}, ${ans.selectedOption}, ${ans.isCorrect}, ${ans.pointsEarned}, NOW(), NOW())
      `;
    }

    return c.json({
      resultId,
      totalScore,
      totalPoints: actualTotalPoints,
      percentage: parseFloat(percentage.toFixed(2)),
      answers: studentAnswers
    });
  } catch (e) {
    console.error('ERROR in submitExam:', e);
    return c.json({ message: 'កំហុសប្រព័ន្ធ', error: e.message }, 500);
  }
});

// ── GET /api/student/results — លទ្ធផលទាំងអស់ ──────────────────
student.get('/results', async (c) => {
  try {
    const sql = getSQL(c.env);
    const studentId = c.get('user').id;
    const rows = await sql`
      SELECT er.*, e.title as "examTitle", e."totalPoints", e.id as "examId",
             s.name as "subjectName"
      FROM exam_results er
      LEFT JOIN exams e ON er."examId" = e.id
      LEFT JOIN subjects s ON e."subjectId" = s.id
      WHERE er."studentId" = ${studentId} AND er.status = 'completed'
      ORDER BY er."submittedAt" DESC
    `;
    return c.json(rows);
  } catch (e) {
    console.error('Error in getMyResults:', e);
    return c.json({ message: e.message }, 500);
  }
});

// ── Assignment routes (placeholder — if used) ─────────────────
student.get('/assignments', async (c) => {
  try {
    const sql = getSQL(c.env);
    const user = c.get('user');
    const rows = await sql`
      SELECT a.*, s.name as "subjectName",
             sub.id as "submissionId", sub.status as "submissionStatus",
             sub.grade, sub.feedback, sub."fileUrl", sub."submittedAt"
      FROM assignments a
      JOIN subjects s ON a."subjectId" = s.id
      LEFT JOIN submissions sub ON sub."assignmentId" = a.id AND sub."studentId" = ${user.id}
      WHERE a."classId" = ${user.classId}
      ORDER BY a."dueDate" ASC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

// ── POST /api/student/assignments/:id/submit — ដាក់ស្នាដៃ ────
student.post('/assignments/:id/submit', async (c) => {
  try {
    const sql = getSQL(c.env);
    const assignmentId = c.req.param('id');
    const user = c.get('user');
    const studentId = user.id;

    const found = await sql`
      SELECT id, "classId", "dueDate" FROM assignments WHERE id = ${assignmentId}
    `;
    if (!found.length) return c.json({ message: 'មិនឃើញកិច្ចការ' }, 404);

    const assignment = found[0];
    if (assignment.classId && user.classId && Number(assignment.classId) !== Number(user.classId)) {
      return c.json({ message: 'កិច្ចការនេះមិនមែនសម្រាប់ថ្នាក់របស់អ្នក' }, 403);
    }
    if (assignment.dueDate && new Date() > parseUTC(assignment.dueDate)) {
      return c.json({ message: 'កិច្ចការនេះផុតកំណត់ហើយ' }, 400);
    }

    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!file || typeof file === 'string') return c.json({ message: 'សូមជ្រើសរើសឯកសារ' }, 400);

    // ── Upload ទៅ Cloudinary (auto: pdf/doc/xlsx) ─────────────
    const cloudName = c.env.CLOUDINARY_CLOUD_NAME;
    const apiKey    = c.env.CLOUDINARY_API_KEY;
    const apiSecret = c.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      return c.json({ message: 'Cloudinary មិនបានកំណត់' }, 500);
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const msgBuffer = new TextEncoder().encode(`timestamp=${timestamp}${apiSecret}`);
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgBuffer);
    const signature = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

    const uploadForm = new FormData();
    uploadForm.append('file', file);
    uploadForm.append('api_key', apiKey);
    uploadForm.append('timestamp', timestamp.toString());
    uploadForm.append('signature', signature);

    const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/auto/upload`, {
      method: 'POST',
      body: uploadForm
    });
    const uploaded = await response.json();
    if (!response.ok) return c.json({ message: uploaded.error?.message || 'Upload បរាជ័យ' }, 400);

    const meta = {
      fileUrl: uploaded.secure_url,
      fileName: file.name || 'file',
      fileType: file.type || null,
      fileSize: typeof file.size === 'number' ? file.size : null,
    };

    const existing = await sql`
      SELECT id FROM submissions WHERE "assignmentId" = ${assignmentId} AND "studentId" = ${studentId}
    `;

    let rows;
    if (existing.length > 0) {
      rows = await sql`
        UPDATE submissions SET
          "fileUrl" = ${meta.fileUrl},
          "fileName" = ${meta.fileName},
          "fileType" = ${meta.fileType},
          "fileSize" = ${meta.fileSize},
          status = 'submitted',
          "submittedAt" = NOW(),
          grade = NULL,
          feedback = NULL,
          "gradedAt" = NULL,
          "updatedAt" = NOW()
        WHERE id = ${existing[0].id}
        RETURNING *
      `;
    } else {
      rows = await sql`
        INSERT INTO submissions ("assignmentId", "studentId", "fileUrl", "fileName", "fileType", "fileSize", status, "submittedAt", "createdAt", "updatedAt")
        VALUES (${Number(assignmentId)}, ${Number(studentId)}, ${meta.fileUrl}, ${meta.fileName}, ${meta.fileType}, ${meta.fileSize}, 'submitted', NOW(), NOW(), NOW())
        RETURNING *
      `;
    }

    return c.json({ message: 'ដាក់ស្នាដៃដោយជោគជ័យ', submission: rows[0] }, 201);
  } catch (e) {
    console.error('Error in submitAssignment:', e);
    return c.json({ message: e.message }, 500);
  }
});

student.get('/my-submissions', async (c) => {
  try {
    const sql = getSQL(c.env);
    const studentId = c.get('user').id;
    const rows = await sql`
      SELECT sub.*, a.title as "assignmentTitle"
      FROM submissions sub
      JOIN assignments a ON sub."assignmentId" = a.id
      WHERE sub."studentId" = ${studentId}
      ORDER BY sub."createdAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

export default student;


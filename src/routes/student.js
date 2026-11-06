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
      if (isRandomMode) {
        const available = await sql`
          SELECT q.* FROM exam_questions eq
          LEFT JOIN questions q ON eq."questionId" = q.id
          WHERE eq."examId" = ${examId}
          ORDER BY random()
          LIMIT ${examData.numberOfQuestions}
        `;
        for (let i = 0; i < available.length; i++) {
          await sql`
            INSERT INTO student_exam_questions ("examId", "studentId", "questionId", "order", "createdAt", "updatedAt")
            VALUES (${examId}, ${studentId}, ${available[i].id}, ${i}, NOW(), NOW())
          `;
        }
        questions = available.map(q => ({ ...q, points: 1 }));
      } else {
        const manual = await sql`
          SELECT q.*, eq."order"
          FROM exam_questions eq
          LEFT JOIN questions q ON eq."questionId" = q.id
          WHERE eq."examId" = ${examId}
          ORDER BY eq."order" ASC
        `;
        for (let i = 0; i < manual.length; i++) {
          await sql`
            INSERT INTO student_exam_questions ("examId", "studentId", "questionId", "order", "createdAt", "updatedAt")
            VALUES (${examId}, ${studentId}, ${manual[i].id}, ${i}, NOW(), NOW())
          `;
        }
        questions = manual;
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
      SELECT a.*, s.name as "subjectName"
      FROM assignments a
      JOIN subjects s ON a."subjectId" = s.id
      JOIN class_subjects cs ON cs."subjectId" = s.id
      WHERE cs."classId" = ${user.classId}
      ORDER BY a."dueDate" ASC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

student.get('/my-submissions', async (c) => {
  try {
    const sql = getSQL(c.env);
    const studentId = c.get('user').id;
    const rows = await sql`
      SELECT sub.*, a.title as "assignmentTitle"
      FROM assignment_submissions sub
      JOIN assignments a ON sub."assignmentId" = a.id
      WHERE sub."studentId" = ${studentId}
      ORDER BY sub."createdAt" DESC
    `;
    return c.json(rows);
  } catch (e) { return c.json({ message: e.message }, 500); }
});

export default student;


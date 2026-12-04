# QCM Exam System — Backend

> ឯកសារនេះពន្យល់ពី **ដំណើរការ** របស់ backend៖ សំណួរធ្វើដំណើរយ៉ាងណាពី browser មកដល់ DB,
> លំហូរនៃការប្រឡង, និង **ការប្រឡងសា (retake)** ដែល Admin អនុញ្ញាត។
> ឯកសារនេះផ្អែកលើ **code ពិត** ក្នុង `backend/` (ធ្វើបច្ចុប្បន្នភាព 2026-12-04)។
> បញ្ជី endpoint/បន្ទាត់ អាចផ្លាស់ប្តូរ បើ code កែបន្ត។

---

## 1. ទិដ្ឋភាពទូទៅ

Backend មាន **implementation ២** ដែលរត់លើ database តែមួយ (Neon PostgreSQL ឬ MySQL)៖

| | **Express (Node)** | **Hono (Cloudflare Workers)** |
| --- | --- | --- |
| Entry | `server.js` | `src/index.js` |
| ដំណើរការ | `npm run dev` / `npm start` | `npm run dev:worker` / `npm run deploy` |
| Routes | `routes/*Routes.js` | `src/routes/*.js` |
| Logic | `controllers/*.js` | សរសេរក្នុង route ផ្ទាល់ |
| DB driver | Sequelize (`config/db.js`) — MySQL `DB_*` ឬ Postgres `DATABASE_URL` | `@neondatabase/serverless` (`src/db.js`) |
| Auth | `middleware/authMiddleware.js` → `protect`, `admin` | `src/middleware/auth.js` → `protect`, `admin`, `teacher` |
| Mount | `/api/{auth,admin,student,teacher,classes}` | ដូចគ្នា ១០០% |

> ⚠️ **ក្បួនមាស**: រាល់ការកែ logic ត្រូវធ្វើនៅ **ទាំងពីរ** (`controllers/` + `src/routes/`)។
> បើខ្វះមួយ សិស្ស/Admin នឹងឃើញឥរិយាបថខុសគ្នា អាស្រ័យលើ backend ណាដែល deploy។

```text
Browser (React — Vercel)
   │  fetch("/api/…", { Authorization: "Bearer <JWT>" })
   ▼
CORS (allow localhost:5173, *.vercel.app, qcm.salacode.site)
   ▼
Route group  /api/auth · /api/admin · /api/student · /api/teacher · /api/classes
   ▼
protect  ─ verify JWT → req.user / c.get('user')  = { id, role }
   ▼  (admin / teacher guard តាមក្រុម)
Controller (Express)  ឬ  Handler (Hono)
   ▼
SQL ── Sequelize / Neon ──► Database
   ▼
JSON response  { message } | { …data }
```

---

## 2. ការដំណើរការក្នុងម៉ាស៊ីន (local)

### 2.1 Express (ធម្មតា)

```bash
cd backend
npm install
npm run dev          # nodemon server.js  → http://localhost:8080
```

```bash
curl http://localhost:8080/api/test        # {"message":"API is working!"}
```

Port: `PORT` (default `8080`). `server.js` កំណត់ `process.env.TZ = 'Asia/Phnom_Penh'` មុន `dotenv`។

### 2.2 Hono (Cloudflare Workers)

```bash
cd backend
npm run dev:worker   # wrangler dev
npm run deploy       # wrangler deploy
```

Env សម្រាប់ Workers: `.dev.vars` (local) និង `npx wrangler secret put …` (production)។

### 2.3 Environment variables

| Var | ប្រើដោយ | អត្ថន័យ |
| --- | --- | --- |
| `DATABASE_URL` | ទាំងពីរ | `postgresql://…neon.tech/neondb?sslmode=require` — បើមាន គឺ Postgres |
| `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` / `DB_DIALECT` | Express | MySQL (XAMPP) ពេលគ្មាន `DATABASE_URL` |
| `JWT_SECRET` | ទាំងពីរ | ត្រូវដូចគ្នា បើមិនដូច token ចាស់ផុត |
| `PORT` | Express | default `8080` |
| `TZ` | Express | `Asia/Phnom_Penh` |
| `CLOUDINARY_*` | ទាំងពីរ | រូបភាព/ឯកសារ (upload) |

---

## 3. ដំណើរការប្រឡងធម្មតា (Student)

```text
GET /api/student/exams
   → បញ្ជីការប្រឡងដែល isActive, ក្នុង class/subject របស់សិស្ស
   → បន្ថែម retakeAvailable (true = មានការអនុញ្ញាតប្រឡងសាដែលប្រើបាន)

GET /api/student/exams/:id            ← ចុច "ចាប់ផ្តើមប្រឡង"
   1. ពិនិត្យវេនប្រឡង (startDate / endDate) — លើកលែងករណីប្រឡងសា
   2. ពិនិត្យថាបានធ្វើរួចហើយឬនៅ (exam_results)
   3. បង្កើតសំណួរសម្រាប់ session នេះ → student_exam_questions
      (random mode បើ exams.numberOfQuestions > 0, បើអត់ → យកតាម exam_questions)
   4. ត្រឡប់ សំណួរ + isRetake / attemptNumber / previousScore / retakeOpenUntil

POST /api/student/exams/:id/submit     body { answers: [ "a", "b", … ] }
   1. findSessionSubmission() — session នេះបានបញ្ជូនរួច? → ត្រឡប់លទ្ធផលចាស់ (idempotent)
   2. គណនាពិន្ទុពី correctAnswer (random mode: ១ ពិន្ទុ/សំណួរ)
   3. ការពារ race: ពិនិត្យម្តងទៀត មុន INSERT
   4. INSERT exam_results (status = 'completed', submittedAt = NOW())
   5. បើជាប្រឡងសា → UPDATE exam_retakes SET resultId = …

GET /api/student/results               → លទ្ធផលទាំងអស់របស់សិស្ស
```

តារាងពាក់ព័ន្ធ: `exams`, `exam_questions`, `questions`, `student_exam_questions`, `exam_results`, `exam_retakes`។

> ចំណាំ: `student_exam_questions` មាន column `"order"` (quoted) និង **គ្មាន** `updatedAt`។
> `exam_questions` ក៏ប្រើ `"order"` ដែរ។

---

## 4. ដំណើរការប្រឡងសា (retake) — Admin អនុញ្ញាត

### 4.1 ស្ថានភាពនៃការអនុញ្ញាត (state machine)

ការអនុញ្ញាតមួយ = ១ ជួរក្នុង `exam_retakes`។ ស្ថានភាពគណនា **នៅក្នុង SQL** ជានិច្ច
(`usedAt`, `expiresAt`, `NOW()`) — មិនគណនាដោយនាឡិកា JS ទេ៖

| ស្ថានភាព | លក្ខខណ្ឌ (SQL) | អត្ថន័យ |
| --- | --- | --- |
| **open** (ប្រើបាន) | `usedAt IS NULL AND (expiresAt IS NULL OR expiresAt >= NOW())` | សិស្សអាចចាប់ផ្តើមប្រឡងសាបាន |
| **used** (ប្រើហើយ) | `usedAt IS NOT NULL` | ចាប់ផ្តើមរួច — មិនអាចដកវិញ, មិនអាចប្រើម្តងទៀត |
| **expired** (ផុតកំណត់) | `usedAt IS NULL AND expiresAt < NOW()` | ប្រើលែងបាន, App មិនបង្ហាញ, **មិនរារាំង** Admin ឲ្យអនុញ្ញាតថ្មី |
| គ្មាន | គ្មានជួរ | ប្រឡងធម្មតាប៉ុណ្ណោះ |

`expiresAt = NULL` → **គ្មានកំណត់ពេល** (Admin បញ្ជូន `days = 0` ឬទទេ)។

### 4.2 ជំហានពេញលេញ (end-to-end)

```text
① Admin បើក modal "ប្រឡងសា" លើការប្រឡងមួយ
   GET /api/admin/exams/:id/retakes
   ← { exam, students[], grants[] }
     students[i] = { id, fullName, attempts, totalScore, percentage, submittedAt,
                     grantsTotal, grantsUsed, grantsOpen, openGrantId, openUntil }
     (grantsOpen រាប់តែ grant ដែល open — expired មិនរាប់)

② Admin ចុច "អនុញ្ញាត" → POST /api/admin/exams/:id/retakes
   body { studentId, days = 7, reason }
   • បដិសេធ 400 បើសិស្សមាន grant ដែល open រួចហើយ
   • INSERT exam_retakes (expiresAt = CASE WHEN days > 0
        THEN NOW() + make_interval(days => days) ELSE NULL END)   ← គណនាដោយ DB
   ← 201 { message, retakeId }

③ សិស្សឃើញនៅ Dashboard
   GET /api/student/exams → retakeAvailable: true
   (បង្ហាញបាន ទោះការប្រឡងហួស endDate ហើយក៏ដោយ — ព្រោះជាការអនុញ្ញាតពិសេស)

④ សិស្សចុច "ប្រឡងសា" → GET /api/student/exams/:id
   • isRetake = មាន exam_results ពីមុន
   • inRetakeSession = MIN(student_exam_questions.createdAt) > submittedAt ចាស់
   • canStartNewRetake = retake.available > 0   (open grants រាប់ក្នុង SQL)
   • បើចាប់ផ្តើមថ្មី: DELETE student_exam_questions ចាស់ → INSERT សំណួរថ្មី
   • ប្រើ grant: UPDATE exam_retakes SET usedAt = NOW()
        WHERE id = (… open grant តាម examId+studentId
                    AND (expiresAt IS NULL OR expiresAt >= NOW()) …)
   ← { questions[], isRetake: true, attemptNumber: 2, previousScore, retakeOpenUntil }

⑤ សិស្សបញ្ជូន → POST /api/student/exams/:id/submit
   • findSessionSubmission(examId, studentId): exam_results.submittedAt >=
        (SELECT MIN(createdAt) FROM student_exam_questions …)   ← SQL សុទ្ធ
     → session ថ្មីមិនត្រូវរារាំងដោយលទ្ធផលចាស់
   • INSERT exam_results ថ្មី (ជាលទ្ធផលទី ២ — លទ្ធផលចាស់មិនលុប)
   • UPDATE exam_retakes SET resultId = <resultId>
        WHERE usedAt IS NOT NULL AND resultId IS NULL  (grant ដែលទើបប្រើ)

⑥ Admin អាចដកវិញ → DELETE /api/admin/retakes/:id
   • 404 បើគ្មាន
   • 400 បើ usedAt IS NOT NULL ("សិស្សបានចាប់ផ្តើមប្រឡងសារួចហើយ")
   • DELETE បើនៅ open/expired
```

### 4.3 Endpoint របស់ប្រឡងសា

| Method | Path | អ្នកប្រើ | ការងារ |
| --- | --- | --- | --- |
| `GET` | `/api/admin/exams/:id/retakes` | Admin | បញ្ជីសិស្ស + ពិន្ទុ + ស្ថានភាព grant |
| `POST` | `/api/admin/exams/:id/retakes` | Admin | អនុញ្ញាត (`studentId`, `days`, `reason`) |
| `DELETE` | `/api/admin/retakes/:id` | Admin | ដកការអនុញ្ញាត (តែពេលមិនទាន់ប្រើ) |
| `GET` | `/api/student/exams` | Student | `retakeAvailable` ក្នុងបញ្ជី |
| `GET` | `/api/student/exams/:id` | Student | ចាប់ផ្តើម/បន្ត session (រួមប្រឡងសា) |
| `POST` | `/api/student/exams/:id/submit` | Student | គណនាពិន្ទុ + ភ្ជាប់ `resultId` |

### 4.4 តារាង `exam_retakes`

```sql
"id" integer IDENTITY PK
"examId"    integer NOT NULL
"studentId" integer NOT NULL
"grantedBy" integer            -- Admin ដែលអនុញ្ញាត
"reason"    text               -- មូលហេតុ (ស្រេចចិត្ត)
"expiresAt" timestamp          -- NULL = គ្មានកំណត់
"usedAt"    timestamp          -- NULL = មិនទាន់ប្រើ (បំពេញពេលចាប់ផ្តើម)
"startedAt" timestamp          -- ពេលចាប់ផ្តើម session ប្រឡងសា
"resultId"  integer            -- លទ្ធផលនៃការប្រឡងសា (បំពេញពេល submit)
"createdAt" / "updatedAt" timestamp NOT NULL DEFAULT NOW()
```

បង្កើតតារាង:
- ស្វ័យប្រវត្តិ — backend ហៅ `ensureRetakesTable()` (`CREATE TABLE IF NOT EXISTS`) ពេលប្រើដំបូង
- ដោយដៃ — `psql "$DATABASE_URL" -f migrations/2026-12-04-exam-retakes.sql`

---

## 5. គោលការណ៍បច្ចេកទេស ៥ ចំណុច (កុំបំផ្លាញពេលកែ code)

1. **ម៉ោងគណនាតែក្នុង DB** — `NOW()`, `MIN(createdAt)`, `make_interval()`។
   ហេតុអ្វី: `TZ=Asia/Phnom_Penh` ខាង Node ធ្វើឲ្យ `new Date()` ខុស ៧ ម៉ោងពី `NOW()` របស់ Neon
   → grant ថ្មីៗអាចហាក់ថា "ផុតកំណត់" ឬ "មិនទាន់ប្រើ" ខុស។
2. **Alias camelCase ត្រូវ quote** — Postgres បន្ថយអក្សរធំទៅតូច បើមិន quote:
   `AS "sessionStart"` / `q('expiresAt')`។ បើភ្លេច → JavaScript អានបាន `undefined` (មិន error)។
3. **Submit ត្រូវ idempotent** — `findSessionSubmission()` ត្រឡប់ `{ alreadySubmitted: true, resultId, … }`
   ជំនួសការ error ពេលសិស្សចុច ២ ដង (network យឺត / refresh)។
4. **ការពារ race** — ពិនិត្យម្តងទៀតមុន `INSERT` (Express), និង `INSERT … WHERE NOT EXISTS` (Hono — atomic)។
5. **Grant ត្រូវគិតដល់ expiry គ្រប់កន្លែង** — បញ្ជី, count, ការប្រើ, ការដកវិញ, ការត្រួតពិនិត្យស្ទួន។

---

## 6. សាកល្បងដំណើរការ (manual smoke test)

```bash
BASE=http://localhost:8080/api
ADMIN=$(curl -s -X POST $BASE/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@…","password":"…"}' | jq -r .token)
STU=$(curl -s -X POST $BASE/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"student@…","password":"…"}' | jq -r .token)

# 1) សិស្សធ្វើប្រឡងធម្មតា
curl -s "$BASE/student/exams" -H "Authorization: Bearer $STU"                      # retakeAvailable: false
curl -s "$BASE/student/exams/12" -H "Authorization: Bearer $STU"                   # questions[]
curl -s -X POST "$BASE/student/exams/12/submit" -H "Authorization: Bearer $STU" \
  -H 'Content-Type: application/json' -d '{"answers":["a","b","c","d"]}'           # resultId

# 2) ចូលម្តងទៀត → ត្រូវបដិសេធ
curl -s "$BASE/student/exams/12" -H "Authorization: Bearer $STU"                   # 400 "អ្នកបានធ្វើ…រួចហើយ"

# 3) Admin អនុញ្ញាត ៧ ថ្ងៃ
curl -s "$BASE/admin/exams/12/retakes" -H "Authorization: Bearer $ADMIN"           # students[].grantsOpen = 0
curl -s -X POST "$BASE/admin/exams/12/retakes" -H "Authorization: Bearer $ADMIN" \
  -H 'Content-Type: application/json' -d '{"studentId":42,"days":7,"reason":"ឈឺ"}'
curl -s -X POST "$BASE/admin/exams/12/retakes" -H "Authorization: Bearer $ADMIN" \
  -H 'Content-Type: application/json' -d '{"studentId":42,"days":7}'               # 400 ស្ទួន

# 4) សិស្សឃើញ និងចាប់ផ្តើមប្រឡងសា
curl -s "$BASE/student/exams" -H "Authorization: Bearer $STU"                      # retakeAvailable: true
curl -s "$BASE/student/exams/12" -H "Authorization: Bearer $STU"                   # isRetake:true, attemptNumber:2
curl -s "$BASE/admin/exams/12/retakes" -H "Authorization: Bearer $ADMIN"           # grantsUsed = 1

# 5) បញ្ជូនប្រឡងសា → លទ្ធផលទី ២ + resultId ភ្ជាប់
curl -s -X POST "$BASE/student/exams/12/submit" -H "Authorization: Bearer $STU" \
  -H 'Content-Type: application/json' -d '{"answers":["a","b","c","d"]}'
curl -s "$BASE/admin/exams/12/retakes" -H "Authorization: Bearer $ADMIN"           # attempts = 2

# 6) ដកការអនុញ្ញាតដែលប្រើហើយ → ត្រូវបដិសេធ
curl -s -X DELETE "$BASE/admin/retakes/<id>" -H "Authorization: Bearer $ADMIN"     # 400
```

លទ្ធផលរំពឹងទុក (checklist)៖

- [ ] ប្រឡងធម្មតា → `alreadySubmitted` ពេលចុច ២ ដង (មិនបង្កើតលទ្ធផលស្ទួន)
- [ ] Admin grant → `grantsOpen = 1`, `openUntil` ត្រូវនឹង +7 ថ្ងៃ (ម៉ោង DB)
- [ ] សិស្សចាប់ផ្តើមប្រឡងសា → `grantsUsed = 1` (`usedAt` បំពេញ)
- [ ] បញ្ជូនប្រឡងសា → `resultId` បំពេញ, `attempts = 2`, លទ្ធផលចាស់នៅដដែល
- [ ] ចូលលើកទី ៣ → 400 (ការអនុញ្ញាតអស់)
- [ ] `days = 0` → `expiresAt = NULL` (គ្មានកំណត់)
- [ ] Revoke grant ដែលមិនទាន់ប្រើ → 200; ដែលប្រើហើយ → 400

---

## 7. ដោះស្រាយបញ្ហា (troubleshooting)

| រោគសញ្ញា | មូលហេតុដែលជួបញឹកញាប់ | ដំណោះស្រាយ |
| --- | --- | --- |
| សិស្សមាន grant តែ Dashboard មិនបង្ហាញ | `retakeAvailable` គណនាខុស / `expiresAt` ផុតពិត | ពិនិត្យ `SELECT "expiresAt", "usedAt", NOW() FROM exam_retakes WHERE …` |
| grant ថ្មីហាក់ផុតកំណត់ភ្លាម | គណនាពេលដោយ JS (`toISOString`) ជំនួស DB | ត្រូវប្រើ `NOW() + make_interval(days => …)` |
| field អានបាន `undefined` (ឧ. `previousScore`) | Alias camelCase មិន quote → Postgres lowercase | `AS "previousScore"` ឬ `q('previousScore')` |
| ប្រឡងសាចាប់ផ្តើមមិនបាន ទោះមាន grant | ចាប់ session ចាស់នៅសល់ (MIN(createdAt) < submittedAt) | ត្រូវ DELETE `student_exam_questions` ចាស់ ពេលចាប់ផ្តើមថ្មី (code ធ្វើស្រាប់) |
| បញ្ជូន ២ ដង → លទ្ធផលស្ទួន | ខ្វះ `findSessionSubmission` / `NOT EXISTS` guard | ត្រួតពិនិត្យតាម §5 ចំណុច ៣–៤ |
| `relation "exam_retakes" does not exist` | មិនបាន run migration | `psql "$DATABASE_URL" -f migrations/2026-12-04-exam-retakes.sql` |
| Express ឡើង តែ Hono មិនដូច | កែតែម្ខាង | ធ្វើទាំង `controllers/` និង `src/routes/` |

---

## 8. ឯកសារពាក់ព័ន្ធ

| ឯកសារ | ខ្លឹមសារ |
| --- | --- |
| [`docs/DEPLOY_CLOUDFLARE_NEON.md`](docs/DEPLOY_CLOUDFLARE_NEON.md) | Deploy លើ Cloudflare + Neon, MySQL → Postgres |
| [`migrations/2026-12-04-exam-retakes.sql`](migrations/2026-12-04-exam-retakes.sql) | DDL តារាង `exam_retakes` |
| [`scripts/README.md`](scripts/README.md) | sync DB, convert dump ទៅ Postgres |
| `QCM.sql` / `QCM.postgres.sql` | dump ទាំងមូល (MySQL / PostgreSQL) |

Frontend (`frontend/`) ប្រើ endpoint ខាងលើតាម `src/services/examService.js`
និង `src/services/studentExamService.js` — បើប្តូរឈ្មោះ field ត្រូវកែទាំងសងខាង។


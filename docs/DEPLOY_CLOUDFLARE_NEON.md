# Deploy: Backend លើ Cloudflare + DB លើ Neon (PostgreSQL)

> ឯកសារនេះផ្អែកលើ **code ពិត** ក្នុង `backend/` (វិភាគ 2026-11-02)។
> បញ្ជីបញ្ហា/លេខបន្ទាត់ អាចផ្លាស់ប្តូរ បើ code កែបន្ត។

## 1. ស្ថាបត្យកម្មគោលដៅ

```
Browser  →  Frontend (Vercel / qcm.salacode.site)
                │  fetch + JWT
                ▼
        Backend API (Cloudflare)
                │  SQL over TLS / HTTP
                ▼
           Neon (PostgreSQL)
                ▲
      Cloudinary (រូបភាព/ឯកសារ — ដូចឥឡូវ)
```

## 2. ស្ថានភាព code បច្ចុប្បន្ន (វិភាគពី code)

| ចំណុច | តម្លៃពិត |
| --- | --- |
| Framework | Express 4 + `app.listen()` (`server.js:59`) |
| Routes សកម្ម | **62** (admin, teacher, student, auth, classes) |
| Controllers | 12 ឯកសារ (~2,500 បន្ទាត់) |
| Models | Sequelize 11 models + `associations.js` |
| Raw SQL | **72** `sequelize.query(...)` (ប្រើ `?` replacements) |
| DB driver | `mysql2` + `dialect: 'mysql'` (`config/db.js:57`) |
| Export | `pdfkit` (អាន font `fonts/Battambang.ttf`) + `exceljs` (3 XLSX) |
| Upload | `multer` + `multer-storage-cloudinary` → Cloudinary (មិនសរសេរចូល disk) |
| Auth | `jsonwebtoken` + `bcryptjs` (pure JS ✅) |
| Data | 12 tables / 14,109 rows — មាន `QCM.postgres.sql` ស្រាប់ |

## 3. ⛔ អ្វីដែល **មិនដំណើរការ** លើ Cloudflare **Workers**

| Component | ហេតុអ្វី |
| --- | --- |
| `express` + `app.listen` | Workers គ្មាន `http.Server` → ត្រូវសរសេរជា `fetch(request)` (Hono) |
| `mysql2` (TCP) | Workers មិនមាន TCP ទៅ MySQL → ត្រូវប្រើ Neon HTTP driver |
| `pdfkit` | ត្រូវការ `fs` អាន font + Node streams → មិនដំណើរការ (`pdf-lib` ជំនួស) |
| `exceljs` | ប្រើ `zlib`/streams/`fs` → មិនដំណើរការ (SheetJS ឬ CSV) |
| `multer` | ពឹងលើ busboy + streams → ត្រូវផ្ទុកផ្ទាល់ទៅ Cloudinary |
| `sequelize` | ត្រូវការ `pg` TCP → គួរប្រើ SQL ត្រង់តាម Neon HTTP |
| CPU limit | Free 10ms / Paid 30s → export ធំៗ អាច timeout |


## 4. ជម្រើស ៣ (ជ្រើសមួយ)

### A. Workers + Hono + Neon HTTP — *rewrite*
សរសេរ API ឡើងវិញជា `src/index.js` ប្រើ Hono, query តាម `neon()` (HTTP), ប្តូរ export/upload។
- ✅ Serverless ពិត, scale ល្អ, ថោក (Free 100k req/day)
- ❌ ត្រូវសរសេរ 12 controllers + 62 routes + export/upload ឡើងវិញ → **2–4 សប្តាហ៍**
- ត្រូវលុប `express`, `sequelize`, `multer`, `pdfkit`, `exceljs`; បន្ថែម `hono`, `@neondatabase/serverless`

### B. Cloudflare **Containers** (រក្សា Express ដើម) — *សូមណែនាំ*
ដាក់ code Express ទាំងមូលក្នុង Docker image, Workers ធ្វើ proxy ចូល container។
- ✅ code ស្ទើរតែមិនប្តូរ (កែតែ MySQL→Postgres); pdfkit/exceljs/multer ដំណើរការធម្មតា
- ✅ នៅលើ Cloudflare ដូចដែលចង់ (domain, WAF, TLS)
- ❌ ត្រូវការ **Workers Paid ($5/ខែ)** + **Docker Desktop** (មិនទាន់មានលើម៉ាស៊ីននេះ) + `wrangler` v4.35+
- ⏱️ **2–4 ថ្ងៃ**

### C. Node host ធម្មតា (Railway/Fly/Render) + Neon
- ✅ កែតែ MySQL→Postgres → **1–2 ថ្ងៃ**, ហានិភ័យទាបបំផុត
- ❌ មិននៅលើ Cloudflare (ខុសពីគោលដៅដែលបានបញ្ជាក់)

> **សេចក្តីសម្រេច**: បើ "backend នៅ Cloudflare" ជាកាតព្វកិច្ច → **B (Containers)** លឿន+សុវត្ថិភាពជាង។
> បើចង់ serverless ពិត និងសុខចិត្តសរសេរឡើងវិញ → **A**។ បើចង់ production លឿនបំផុត → **C**។

## 5. ជំហានរួម (ចាំបាច់ **គ្រប់** ជម្រើស) — MySQL → PostgreSQL ក្នុង code

```bash
cd backend
npm install pg pg-hstore          # Sequelize postgres driver
# បើ A: npm install hono @neondatabase/serverless
```

### 5.1 `config/db.js` — ប្តូរ dialect

```js
const sequelize = new Sequelize(process.env.DATABASE_URL, {
  dialect: 'postgres',
  logging: false,
  dialectOptions: {
    ssl: { require: true, rejectUnauthorized: false } // Neon ត្រូវការ SSL
  },
  pool: { max: 5, min: 0, acquire: 30000, idle: 10000 }
});
```

### 5.2 SQL ដែលត្រូវកែ (៨ កន្លែង — បញ្ជីពេញលេញ)

| ឯកសារ:បន្ទាត់ | MySQL (បច្ចុប្បន្ន) | PostgreSQL |
| --- | --- | --- |
| `examController.js:70` | `ORDER BY RAND() LIMIT ?` | `ORDER BY random() LIMIT ?` |
| `examController.js:160` | `ORDER BY RAND() LIMIT ?` | `ORDER BY random() LIMIT ?` |
| `studentExamController.js:107` | `ORDER BY RAND()` | `ORDER BY random()` |
| `reportController.js:45` | `GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR ', ')` | `string_agg(s.name, ', ' ORDER BY s.name)` |
| `reportController.js:9` | `WHERE isActive = 1` | `WHERE isActive = TRUE` |
| `reportController.js:76` | `WHERE e.isActive = 1` | `WHERE e.isActive = TRUE` |
| `studentExamController.js:29` | `AND e.isActive = 1` | `AND e.isActive = TRUE` |
| `teacherController.js:8` | `AND isActive = 1` | `AND isActive = TRUE` |

✅ **មិនត្រូវកែ**: `?` placeholders — Sequelize `injectReplacements` គាំទ្រ `?` គ្រប់ dialect
(ផ្ទៀងផ្ទាត់ក្នុង `node_modules/sequelize/lib/utils/sql.js:139`)។ `NOW()` ដំណើរការដូចគ្នា។
`insertId` មិនត្រូវប្រើ → គ្មានបញ្ហា។

### 5.3 ⚠️ Boolean ត្រូវបញ្ជូនជា `true/false` (មិនមែន `1/0`)

Postgres `boolean` មិនទទួល `1`។ កន្លែងទទួលតម្លៃពី `req.body`:
`examController.js:143`, `subjectController.js:164,195`, `userController.js:64,100`

```js
// utils/toBool.js
const toBool = (v, dflt = true) =>
  v === undefined ? dflt : v === true || v === 1 || v === '1' || v === 'true';
```

### 5.4 Env ថ្មី

```dotenv
DATABASE_URL = postgresql://user:pass@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
JWT_SECRET   = <ដូចឥឡូវ>
CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET
TZ = Asia/Phnom_Penh
```

### 5.5 Import ទិន្នន័យទៅ Neon

```bash
psql "$DATABASE_URL" -f QCM.postgres.sql     # 12 tables / 14,109 rows
# បើ QCM.sql ថ្មីជាង → npm run db:to-postgres ម្តងទៀត

## 6. បើជ្រើស **B — Cloudflare Containers** (ឯកសារត្រូវបង្កើត)

```
backend/
├── Dockerfile
├── .dockerignore
├── wrangler.jsonc        # containers + route/domain
└── src/worker.js         # proxy fetch → container
```

```dockerfile
FROM node:20-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 8080
CMD ["node", "server.js"]
```

```jsonc
// wrangler.jsonc (សង្ខេប)
{
  "name": "qcm-backend",
  "main": "src/worker.js",
  "containers": [{ "class_name": "Backend", "image": "./Dockerfile",
                   "max_instances": 2, "instance_type": "basic" }],
  "durable_objects": { "bindings": [{ "name": "BACKEND", "class_name": "Backend" }] },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Backend"] }]
}
```

រួច: `npx wrangler login` → `npx wrangler secret put DATABASE_URL` → `npx wrangler deploy`
(ត្រូវមាន Workers Paid + Docker Desktop)។

## 7. បើជ្រើស **A — Workers + Hono** (គ្រោងសង្ខេប)

1. `src/index.js` — Hono app, mount 5 route groups (`/api/auth`, `/api/admin`, `/api/student`, `/api/teacher`, `/api/classes`)
2. DB layer: `const sql = neon(env.DATABASE_URL)` → បំប្លែង 72 `sequelize.query` ទៅ `sql\`...\``
3. Auth middleware → Hono middleware (`c.set('user', payload)`)
4. Export: `pdf-lib` (font bytes ដាក់ក្នុង bundle/Assets), XLSX → CSV ឬ SheetJS
5. Upload: Cloudinary **signed upload** ពី frontend (លុប multer)
6. `wrangler.jsonc` + `nodejs_compat`, `compatibility_date`

## 8. Checklist មុន go-live

- [ ] `QCM.postgres.sql` import ជោគជ័យ (row counts ត្រូវគ្នា)
- [ ] backend រត់លើ Neon ក្នុង local បាន (`npm run dev`)
- [ ] CORS: បន្ថែម domain ថ្មី (`server.js:21-26`)
- [ ] JWT_SECRET ដូចគ្នា (token ចាស់មិនផុត)
- [ ] Export PDF/XLSX សាកល្បងជាមួយអក្សរខ្មែរ
- [ ] Upload រូបភាព/ឯកសារ សាកល្បង
- [ ] Backup: `pg_dump` ប្រចាំ (Neon មាន PITR ៧ ថ្ងៃ free)

```

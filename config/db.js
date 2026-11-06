const { Sequelize } = require('sequelize');
const dotenv = require('dotenv');

dotenv.config();

const isPostgres = !!process.env.DATABASE_URL || process.env.DB_DIALECT === 'postgres';

let sequelize;

if (process.env.DATABASE_URL) {
  // ✅ Connection via DATABASE_URL (Neon PostgreSQL, etc.)
  sequelize = new Sequelize(process.env.DATABASE_URL, {
    dialect: isPostgres ? 'postgres' : 'mysql',
    logging: false,
    pool: {
      max: 5,
      min: 0,
      acquire: 30000,
      idle: 10000
    },
    ...(isPostgres && {
      dialectOptions: {
        ssl: {
          require: true,
          rejectUnauthorized: false
        }
      }
    })
  });
} else {
  // ✅ Connection via individual host/port (Local XAMPP or Railway MySQL)
  const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];
  const needSSL = !!process.env.DB_HOST && !LOCAL_HOSTS.includes(process.env.DB_HOST);

  sequelize = new Sequelize(
    process.env.DB_NAME || 'qcm_exam_system',
    process.env.DB_USER || 'root',
    process.env.DB_PASSWORD || '',
    {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT) || 3306,
      dialect: process.env.DB_DIALECT || 'mysql',
      logging: false,
      pool: {
        max: 5,
        min: 0,
        acquire: 30000,
        idle: 10000
      },
      ...(needSSL && {
        dialectOptions: {
          ssl: { rejectUnauthorized: false }
        }
      })
    }
  );
}

// ✅ Transparent Postgres query compatibility shim
if (isPostgres) {
  const origQuery = sequelize.query.bind(sequelize);
  const CAMEL_COLS = [
    'assignmentId',   'classId',
    'correctAnswer',  'createdAt',
    'createdBy',      'dueDate',
    'endDate',        'examId',
    'fileName',       'fileSize',
    'fileType',       'fileUrl',
    'fullName',       'gradedAt',
    'imageUrl',       'isActive',
    'isCorrect',      'numberOfQuestions',
    'pointsEarned',   'questionId',
    'questionText',   'resultId',
    'selectedOption', 'startDate',
    'startedAt',      'studentId',
    'subjectId',      'submittedAt',
    'teacherId',      'totalPoints',
    'totalQuestions', 'totalScore',
    'updatedAt'
  ];
  const CAMEL_REGEX = new RegExp(`(?<![:"'\`])\\b(${CAMEL_COLS.join('|')})\\b(?!["'\`])`, 'g');

  sequelize.query = function (sql, options) {
    if (typeof sql === 'string') {
      sql = sql
        .replace(/([a-zA-Z_0-9.]*isActive)\s*=\s*1\b/gi, '$1 = TRUE')
        .replace(/([a-zA-Z_0-9.]*isActive)\s*=\s*0\b/gi, '$1 = FALSE')
        .replace(CAMEL_REGEX, '"$1"')
        .replace(/`order`/g, '"order"')
        .replace(/\bRAND\(\)/gi, 'random()');
    }
    return origQuery(sql, options);
  };
}

const connectDB = async () => {
  try {
    await sequelize.authenticate();
    const dialectName = sequelize.getDialect().toUpperCase();
    console.log(`✅ ${dialectName} Connected Successfully!`);

    await sequelize.sync({ alter: false });
    console.log('✅ Database synced');

  } catch (error) {
    console.error('❌ Database Connection Error:', error.message);
    process.exit(1);
  }
};

module.exports = { sequelize, connectDB };

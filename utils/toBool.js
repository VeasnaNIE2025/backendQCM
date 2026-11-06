/**
 * បំប្លែងតម្លៃពី req.body ទៅ boolean ពិត
 * (PostgreSQL boolean មិនទទួល 1/0 ដូច MySQL ទេ)
 */
const toBool = (value, defaultValue = true) => {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const v = String(value).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
};

module.exports = toBool;

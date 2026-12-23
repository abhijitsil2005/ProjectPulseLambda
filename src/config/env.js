const required = (name, fallback) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

module.exports = {
  db: {
    host: required('DB_HOST'),
    port: Number(process.env.DB_PORT || 5432),
    database: required('DB_NAME'),
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  },
  github: {
    baseUrl: process.env.GITHUB_API_BASE_URL || undefined,
    fetchConcurrency: Number(process.env.GITHUB_FETCH_CONCURRENCY || 5),
  },
  // Agiteq ProjectPulse GitHub App (optional). Without these, every
  // connection keeps using its stored personal access token.
  githubApp: {
    appId: process.env.GITHUB_APP_ID || '',
    // Accepts a PEM with literal "\n" sequences, as env vars often store it.
    privateKey: (process.env.GITHUB_APP_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },
  logLevel: process.env.LOG_LEVEL || 'info',
};

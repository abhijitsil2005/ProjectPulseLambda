const serverless = require('serverless-http');
const app = require('../app');

// API Gateway entry point — lets the sync be triggered manually/on-demand
// over HTTP via the Express app in ../app.js.
exports.handler = serverless(app);

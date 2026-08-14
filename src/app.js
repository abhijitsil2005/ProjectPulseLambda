const express = require('express');
const healthRoutes = require('./routes/healthRoutes');
const pullRequestRoutes = require('./routes/pullRequestRoutes');

const app = express();
app.use(express.json());

app.use(healthRoutes);
app.use(pullRequestRoutes);

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

module.exports = app;

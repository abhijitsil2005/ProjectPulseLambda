require('dotenv').config();
const app = require('./app');

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`ProjectPulse GitHub PR sync service listening on port ${port}`);
});

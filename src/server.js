import express from 'express';
import { loadConfig } from './config.js';

const cfg = loadConfig();
const app = express();
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'twiggy-genie', version: '0.1.0', time: new Date().toISOString() });
});

app.listen(cfg.port, '0.0.0.0', () => {
  console.log(`Twiggy Genie listening on http://localhost:${cfg.port}`);
});

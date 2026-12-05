import 'dotenv/config';
import path from 'node:path';

function int(name: string, def: number): number {
  const v = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(v) ? v : def;
}

function str(name: string, def = ''): string {
  return process.env[name] ?? def;
}

const dataDir = path.resolve(str('DATA_DIR', './data'));

const aiDefaultModel = str('AI_MODEL', 'gpt-4o-mini');
const aiModelsRaw = str('AI_MODELS', '').trim();
const aiModels = aiModelsRaw
  ? aiModelsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : [];
if (!aiModels.includes(aiDefaultModel)) {
  aiModels.unshift(aiDefaultModel);
}

export const config = {
  port: int('PORT', 3000),
  host: str('HOST', '0.0.0.0'),
  dataDir,
  dbPath: path.join(dataDir, 'folo-server.db'),
  user: {
    handle: str('USER_HANDLE', 'local'),
    name: str('USER_NAME', 'Local User'),
    email: str('USER_EMAIL', 'local@folo.local'),
    password: str('USER_PASSWORD', 'folo'),
  },
  rsshub: {
    baseUrl: str('RSSHUB_BASE_URL', 'http://localhost:1200').replace(/\/$/, ''),
    accessKey: str('RSSHUB_ACCESS_KEY', ''),
  },
  feedRefreshMinutes: int('FEED_REFRESH_MINUTES', 15),
  ai: {
    baseUrl: str('AI_BASE_URL', 'https://api.openai.com/v1').replace(/\/$/, ''),
    apiKey: str('AI_API_KEY', ''),
    model: aiDefaultModel,
    models: aiModels,
  },
};

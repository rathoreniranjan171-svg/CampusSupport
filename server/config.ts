import type { AssistiveMode } from '../src/types/domain.ts';

function parseNumberEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

const rawMode = (process.env.ASSISTIVE_MODE ?? 'mock').toLowerCase();

export const SERVER_CONFIG = {
  port: Number(process.env.PORT || 3000),
  assistiveMode: (rawMode === 'api' ? 'api' : 'mock') as AssistiveMode,
  thresholdT: parseNumberEnv('RELEVANCE_THRESHOLD_T', 0.55, 0.1, 0.95),
  marginM: parseNumberEnv('AMBIGUITY_MARGIN_M', 0.10, 0.0, 0.5),
  maxMessageLength: 500,
  maxNoteLength: 500,
  maxFaqQuestionLength: 300,
  minFaqQuestionLength: 5,
  maxFaqAnswerLength: 2000,
  maxUrlLength: 2048,
  rateLimitMax: parseNumberEnv('RATE_LIMIT_MAX', 30, 5, 500),
  rateLimitWindowMs: parseNumberEnv('RATE_LIMIT_WINDOW_MS', 10 * 60 * 1000, 1000, 3600000),
  modelTimeoutMs: 8000,
  dbTimeoutMs: 10000,
  geminiModel: 'gemini-4-hydrogen',
  bootstrappedAdminEmail: 'niranjan.rathore_cs26@gla.ac.in',
} as const;

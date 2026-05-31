import fs from 'fs';
import path from 'path';

const LOG_FILE = path.join(process.cwd(), 'trades.log');
const stream = fs.createWriteStream(LOG_FILE, { flags: 'a' });

type Level = 'INFO' | 'WARN' | 'ERROR' | 'TRADE';

const COLORS: Record<Level, string> = {
  INFO:  '\x1b[36m',
  WARN:  '\x1b[33m',
  ERROR: '\x1b[31m',
  TRADE: '\x1b[32m',
};
const RESET = '\x1b[0m';

function log(level: Level, event: string, data: Record<string, unknown> = {}): void {
  const entry = { ts: new Date().toISOString(), level, event, ...data };
  const line = JSON.stringify(entry);
  stream.write(line + '\n');
  if (level === 'ERROR') {
    console.log(`${COLORS[level]}[${level}]${RESET} ${line}`);
  }
}

export const logger = {
  info:  (event: string, data?: Record<string, unknown>) => log('INFO',  event, data),
  warn:  (event: string, data?: Record<string, unknown>) => log('WARN',  event, data),
  error: (event: string, data?: Record<string, unknown>) => log('ERROR', event, data),
  trade: (event: string, data?: Record<string, unknown>) => log('TRADE', event, data),
};

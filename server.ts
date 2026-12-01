import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Ephemeral fallback signing key when ADMIN_SESSION_SECRET is not provided
const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 8; // 8 hours

// In-memory salted scrypt hash when ADMIN_PASSCODE env var is unset and admin claims first-run password
interface StoredHash {
  salt: string;
  hashHex: string;
}
let claimedPasscodeHash: StoredHash | null = null;

// Basic in-memory rate limiting per IP for auth endpoints
const authAttempts = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 12;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = authAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX) {
    return false;
  }
  entry.count += 1;
  return true;
}

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

function isPasscodeConfigured(): boolean {
  return getEnvPasscode().length > 0 || claimedPasscodeHash !== null;
}

function verifyPasswordAgainstEnv(candidate: string, expected: string): boolean {
  const candidateDigest = crypto.createHash('sha256').update(candidate).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

function hashPasswordScrypt(password: string): StoredHash {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64);
  return { salt, hashHex: derived.toString('hex') };
}

function verifyPasswordScrypt(candidate: string, stored: StoredHash): boolean {
  const derived = crypto.scryptSync(candidate, stored.salt, 64);
  const expectedBuf = Buffer.from(stored.hashHex, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function createAdminToken(): string {
  const payload = {
    role: 'admin',
    iat: Date.now(),
    exp: Date.now() + TOKEN_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

function verifyAdminToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encodedPayload, signature] = parts;
  if (!encodedPayload || !signature) return false;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const sigBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    if (parsed.role !== 'admin' || typeof parsed.exp !== 'number') {
      return false;
    }
    return Date.now() < parsed.exp;
  } catch {
    return false;
  }
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  return authHeader.slice('Bearer '.length).trim() || null;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  // Admin auth status (never returns any secrets)
  app.get('/api/admin/status', (_req: Request, res: Response) => {
    const envConfigured = getEnvPasscode().length > 0;
    const configured = isPasscodeConfigured();
    res.json({
      configured,
      source: envConfigured ? 'env' : claimedPasscodeHash ? 'claimed' : 'unconfigured',
    });
  });

  // First-run password claim (only active when ADMIN_PASSCODE is unset and no hash claimed yet)
  app.post('/api/admin/setup', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
      return;
    }

    if (isPasscodeConfigured()) {
      res.status(409).json({ error: 'La contraseña de administración ya fue configurada.' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 6 || password.length > 128) {
      res
        .status(400)
        .json({ error: 'La contraseña debe tener entre 6 y 128 caracteres.' });
      return;
    }

    claimedPasscodeHash = hashPasswordScrypt(password);
    const token = createAdminToken();
    res.status(201).json({ token });
  });

  // Server-side password verification
  app.post('/api/admin/login', (req: Request, res: Response) => {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' });
      return;
    }

    if (!isPasscodeConfigured()) {
      res.status(409).json({ error: 'Configura primero una contraseña de administración.' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password || password.length > 128) {
      res.status(400).json({ error: 'Introduce una contraseña válida.' });
      return;
    }

    const envPasscode = getEnvPasscode();
    const valid =
      envPasscode.length > 0
        ? verifyPasswordAgainstEnv(password, envPasscode)
        : claimedPasscodeHash !== null && verifyPasswordScrypt(password, claimedPasscodeHash);

    if (!valid) {
      res.status(401).json({ error: 'Contraseña incorrecta.' });
      return;
    }

    const token = createAdminToken();
    res.json({ token });
  });

  // Protected session verification route
  app.get('/api/admin/session', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (!token || !verifyAdminToken(token)) {
      res.status(401).json({ authenticated: false });
      return;
    }
    res.json({ authenticated: true });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();

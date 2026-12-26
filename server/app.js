import express from 'express';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { auth, requireUser } from './auth.js';
import { business, businesses, requireMember } from './business.js';
import { time } from './time.js';
import { HttpError } from './check.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));

// The offline copy gets a new name whenever any file changes, so phones pick up updates on their own
const files = readdirSync(PUBLIC).filter((f) => f !== 'sw.js').sort();
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(readFileSync(join(PUBLIC, f)));
const sw = readFileSync(join(PUBLIC, 'sw.js'), 'utf8')
  .replace('__VERSION__', hash.digest('hex').slice(0, 12))
  .replace("'__FILES__'", JSON.stringify(['/', ...files.filter((f) => f !== 'index.html').map((f) => '/' + f)]));

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.get('/healthz', (req, res) => res.send('ok'));

  const api = express.Router();
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use(express.json({ limit: '50kb' }));
  api.use((req, res, next) => { req.body ??= {}; next(); });
  api.use(auth);
  api.use(requireUser);
  api.use(businesses);
  api.use('/b/:bid', requireMember, business, time);
  api.use(() => { throw new HttpError(404, 'Not found.'); });
  api.use((err, req, res, next) => {
    let { status, message } = err;
    if (!(err instanceof HttpError)) {
      if (/^22/.test(err.code) || status === 400) [status, message] = [400, 'Something in that form is not right.'];
      else {
        console.error(err);
        [status, message] = [status >= 400 && status < 500 ? status : 500, 'Something went wrong. Please try again.'];
      }
    }
    res.status(status).json({ error: message });
  });
  app.use('/api', api);

  app.get('/sw.js', (req, res) => res.type('js').set('Cache-Control', 'no-cache').send(sw));
  app.use(express.static(PUBLIC, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.get('/{*path}', (req, res, next) => {
    if (/\.\w+$/.test(req.path)) return next();
    res.set('Cache-Control', 'no-cache').sendFile(join(PUBLIC, 'index.html'));
  });
  return app;
}

import http from 'k6/http';
import { check, sleep } from 'k6';

// Guardrail: this profile is only for the local Vite development server. It
// refuses public hosts so it cannot load-test production by misconfiguration.
const baseUrl = __ENV.BASE_URL || 'http://127.0.0.1:5173';
if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|host\.docker\.internal)(?::\d+)?(?:\/|$)/i.test(baseUrl)) {
  throw new Error('k6-local-dev-smoke only accepts loopback or Docker Desktop host-gateway URLs.');
}

export const options = {
  stages: [
    { duration: '10s', target: 5 },
    { duration: '20s', target: 25 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    checks: ['rate>0.99'],
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1000'],
  },
  discardResponseBodies: false,
  noConnectionReuse: false,
  userAgent: 'LE-SOFT-local-dev-k6/1.0',
};

export default function () {
  const response = http.get(baseUrl, { timeout: '5s' });
  check(response, {
    'local dev server returns 200 HTML': (r) => r.status === 200 && String(r.headers['Content-Type'] || '').includes('text/html'),
    'application shell is not empty': (r) => Boolean(r.body && r.body.length > 0),
  });

  const entry = http.get(`${baseUrl.replace(/\/+$/, '')}/src/main.tsx`, { timeout: '5s' });
  check(entry, {
    'Vite transforms the application entry': (r) => r.status === 200 && String(r.headers['Content-Type'] || '').includes('javascript'),
    'transformed application entry is not empty': (r) => Boolean(r.body && r.body.length > 0),
  });
  sleep(0.2);
}

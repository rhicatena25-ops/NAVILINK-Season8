// Burst / abuse test with k6 (https://k6.io):   k6 run -e URL=https://your-domain tools/k6_burst.js
// Counts requests that end in a server error. 429 ("slow down") is the correct, clean answer to a flood.
import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const BASE = __ENV.URL || 'http://127.0.0.1:5000';
const serverErrors = new Rate('server_errors');

export const options = {
  scenarios: {
    burst: { executor: 'constant-arrival-rate', rate: 200, timeUnit: '1s', duration: '30s', preAllocatedVUs: 100, maxVUs: 300 },
  },
  thresholds: { server_errors: ['rate==0'], http_req_failed: ['rate<1'] },
};

export default function () {
  const pick = Math.floor(Math.random() * 6);
  let res;
  if (pick === 0) res = http.get(`${BASE}/`);
  else if (pick === 1) res = http.get(`${BASE}/api/events`);
  else if (pick === 2) res = http.post(`${BASE}/api/login`, JSON.stringify({ role: 'student', username: 'nobody', password: 'x' }), { headers: { 'Content-Type': 'application/json' } });
  else if (pick === 3) res = http.post(`${BASE}/api/login`, '{broken json', { headers: { 'Content-Type': 'application/json' } });
  else if (pick === 4) res = http.get(`${BASE}/api/students?archived=' OR 1=1 --`);
  else res = http.get(`${BASE}/dashboard.html`);
  serverErrors.add(res.status >= 500);
  check(res, { 'no server error': (r) => r.status < 500 });
}

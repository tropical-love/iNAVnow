// ETF 실시간 추정 iNAV — 운용사별 PDF 어댑터 구조
// iNAV = NAV기준가 × (1 + Σ 비중i × (주수i×현재가i×환율i / PDF평가금액i − 1))
// PDF 평가금액이 기준시점 가격×환율을 내포하므로 환율 기준값을 따로 알 필요가 없다.
//
// ---------- 플랫폼 shim ----------
// 이 파일은 세 환경에서 그대로 돈다: ① 로컬 Node ② 공개 서버(auth.js가 감쌈) ③ 안드로이드 WebView.
// 환경마다 다른 건 셋뿐이다 — (a) 외부 통신 (b) 영속화 (c) HTTP 표면. 계산 로직 2천 줄은 공유한다.
// 안드로이드에서는 브라우저가 CORS로 외부 도메인을 막으므로 네이티브(OkHttp)가 대신 받아 준다.
// 엔진을 <script src>로 싣기 전에 window.__net(url, opts) → Promise<Response>를 넣어 두면 된다.
const NODE = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
// 설정 창 제목 옆에 보이는 버전. 안드로이드 versionName(android/app/build.gradle)과 같아야 한다(test.js가 본다).
const APP_VERSION = '1.7.2';
const http = NODE ? require('http') : null;
const https = NODE ? require('https') : null;
const zlib = NODE ? require('zlib') : null;

// 응답 압축 — GCP 무료 티어 월 1GB 아웃바운드 제한이 있어 JSON/HTML을 그냥 보내면 낭비가 크다
function send(req, res, body, type) {
  const buf = Buffer.from(body);
  const h = { 'Content-Type': type };
  if (buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    return zlib.gzip(buf, (err, gz) => {
      if (err) { res.writeHead(200, h); return res.end(buf); }
      res.writeHead(200, { ...h, 'Content-Encoding': 'gzip' });
      res.end(gz);
    });
  }
  res.writeHead(200, h);
  res.end(buf);
}
const JSON_T = 'application/json; charset=utf-8';
const HTML_T = 'text/html; charset=utf-8';

// 파비콘 — 외부 파일 없이 서버 하나로 배포하려고 SVG를 인라인으로 둔다(작은 크기에서도 보이게 단순화).
// 색은 런처 아이콘과 같은 팔레트: 테두리·막대는 녹색 계열, 화살표는 진한 녹색.
const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#3fbf8a"/><stop offset="1" stop-color="#006030"/></linearGradient></defs>
<circle cx="32" cy="32" r="29" fill="#fff" stroke="url(#g)" stroke-width="5"/>
<rect x="15" y="39" width="9" height="12" rx="2" fill="#8fd0b6"/>
<rect x="27.5" y="31" width="9" height="20" rx="2" fill="#3fae83"/>
<rect x="40" y="23" width="9" height="28" rx="2" fill="#00693c"/>
<path d="M14 35 L25 25 L33 31 L49 15" stroke="#1f9d4d" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M41 15 L49 15 L49 23" stroke="#1f9d4d" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

// kiwoometf.com은 중간 인증서가 누락된 체인을 보낸다(UNABLE_TO_VERIFY_LEAF_SIGNATURE) — 잎은 Sectigo OV
// 정품인데 서버가 중간만 안 보내는 것(잎의 AIA 필드로 확인). 검증을 끄면 아무 인증서나 통과하므로,
// 누락된 중간 인증서를 여기 내장해 ca로 보태고 **정상 체인 검증을 켠 채** 호출한다.
// 출처: 잎 인증서 AIA의 http://crt.sectigo.com/SectigoRSAOrganizationValidationSecureServerCA.crt (2030-12-31까지 유효)
const SECTIGO_OV_CA = `-----BEGIN CERTIFICATE-----
MIIGGTCCBAGgAwIBAgIQE31TnKp8MamkM3AZaIR6jTANBgkqhkiG9w0BAQwFADCB
iDELMAkGA1UEBhMCVVMxEzARBgNVBAgTCk5ldyBKZXJzZXkxFDASBgNVBAcTC0pl
cnNleSBDaXR5MR4wHAYDVQQKExVUaGUgVVNFUlRSVVNUIE5ldHdvcmsxLjAsBgNV
BAMTJVVTRVJUcnVzdCBSU0EgQ2VydGlmaWNhdGlvbiBBdXRob3JpdHkwHhcNMTgx
MTAyMDAwMDAwWhcNMzAxMjMxMjM1OTU5WjCBlTELMAkGA1UEBhMCR0IxGzAZBgNV
BAgTEkdyZWF0ZXIgTWFuY2hlc3RlcjEQMA4GA1UEBxMHU2FsZm9yZDEYMBYGA1UE
ChMPU2VjdGlnbyBMaW1pdGVkMT0wOwYDVQQDEzRTZWN0aWdvIFJTQSBPcmdhbml6
YXRpb24gVmFsaWRhdGlvbiBTZWN1cmUgU2VydmVyIENBMIIBIjANBgkqhkiG9w0B
AQEFAAOCAQ8AMIIBCgKCAQEAnJMCRkVKUkiS/FeN+S3qU76zLNXYqKXsW2kDwB0Q
9lkz3v4HSKjojHpnSvH1jcM3ZtAykffEnQRgxLVK4oOLp64m1F06XvjRFnG7ir1x
on3IzqJgJLBSoDpFUd54k2xiYPHkVpy3O/c8Vdjf1XoxfDV/ElFw4Sy+BKzL+k/h
fGVqwECn2XylY4QZ4ffK76q06Fha2ZnjJt+OErK43DOyNtoUHZZYQkBuCyKFHFEi
rsTIBkVtkuZntxkj5Ng2a4XQf8dS48+wdQHgibSov4o2TqPgbOuEQc6lL0giE5dQ
YkUeCaXMn2xXcEAG2yDoG9bzk4unMp63RBUJ16/9fAEc2wIDAQABo4IBbjCCAWow
HwYDVR0jBBgwFoAUU3m/WqorSs9UgOHYm8Cd8rIDZsswHQYDVR0OBBYEFBfZ1iUn
Z/kxwklD2TA2RIxsqU/rMA4GA1UdDwEB/wQEAwIBhjASBgNVHRMBAf8ECDAGAQH/
AgEAMB0GA1UdJQQWMBQGCCsGAQUFBwMBBggrBgEFBQcDAjAbBgNVHSAEFDASMAYG
BFUdIAAwCAYGZ4EMAQICMFAGA1UdHwRJMEcwRaBDoEGGP2h0dHA6Ly9jcmwudXNl
cnRydXN0LmNvbS9VU0VSVHJ1c3RSU0FDZXJ0aWZpY2F0aW9uQXV0aG9yaXR5LmNy
bDB2BggrBgEFBQcBAQRqMGgwPwYIKwYBBQUHMAKGM2h0dHA6Ly9jcnQudXNlcnRy
dXN0LmNvbS9VU0VSVHJ1c3RSU0FBZGRUcnVzdENBLmNydDAlBggrBgEFBQcwAYYZ
aHR0cDovL29jc3AudXNlcnRydXN0LmNvbTANBgkqhkiG9w0BAQwFAAOCAgEAThNA
lsnD5m5bwOO69Bfhrgkfyb/LDCUW8nNTs3Yat6tIBtbNAHwgRUNFbBZaGxNh10m6
pAKkrOjOzi3JKnSj3N6uq9BoNviRrzwB93fVC8+Xq+uH5xWo+jBaYXEgscBDxLmP
bYox6xU2JPti1Qucj+lmveZhUZeTth2HvbC1bP6mESkGYTQxMD0gJ3NR0N6Fg9N3
OSBGltqnxloWJ4Wyz04PToxcvr44APhL+XJ71PJ616IphdAEutNCLFGIUi7RPSRn
R+xVzBv0yjTqJsHe3cQhifa6ezIejpZehEU4z4CqN2mLYBd0FUiRnG3wTqN3yhsc
SPr5z0noX0+FCuKPkBurcEya67emP7SsXaRfz+bYipaQ908mgWB2XQ8kd5GzKjGf
FlqyXYwcKapInI5v03hAcNt37N3j0VcFcC3mSZiIBYRiBXBWdoY5TtMibx3+bfEO
s2LEPMvAhblhHrrhFYBZlAyuBbuMf1a+HNJav5fyakywxnB2sJCNwQs2uRHY1ihc
6k/+JLcYCpsM0MF8XPtpvcyiTcaQvKZN8rG61ppnW5YCUtCC+cQKXA0o4D/I+pWV
idWkvklsQLI+qGu41SWyxP7x09fn1txDAXYw+zuLXfdKiXyaNb78yvBXAfCNP6CH
MntHWpdLgtJmwsQt6j8k9Kf5qLnjatkYYaA7jBU=
-----END CERTIFICATE-----
`;
const KIWOOM_CA = NODE ? [...require('tls').rootCertificates, SECTIGO_OV_CA] : null;
async function kiwoomPostJson(url, body) {
  if (!NODE) {
    // 안드로이드: 요청별 CA를 브라우저에서 지정할 수 없다 → extraCa로 표시해 네이티브가 붙여 준다.
    // 브리지가 이 옵션을 모르면(구버전) 검증이 실패하고, 이 어댑터만 폴백 체인으로 넘어간다.
    const res = await fetchOrThrow(url, {
      method: 'POST', extraCa: 'sectigo-ov', body,
      headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!res.ok) throw new Error(`${res.status} POST ${url}`);
    return res.json();
  }
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'POST', ca: KIWOOM_CA,
      headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let t = '';
      res.on('data', c => t += c);
      res.on('end', () => {
        // 상태를 먼저 본다 — 429·500 응답도 본문이 JSON이면 성공으로 흘러간다. 종목 목록은 하루 캐시라
        // 오류 JSON이 한 번 들어가면 그날 내내 키움 종목이 전부 실패한다(안드로이드 경로는 원래 확인한다)
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`${res.statusCode} POST ${url}`));
        try { resolve(JSON.parse(t)); } catch (e) { reject(new Error(`JSON 파싱 실패: ${url}`)); }
      });
    });
    req.setTimeout(FETCH_TIMEOUT_MS, () => req.destroy(new Error(`타임아웃 ${url}`)));
    req.on('error', reject);
    req.end(body);
  });
}

const DEFAULT_CODE = '457480';
const PORT = NODE ? (process.env.PORT || 3456) : null;
// 비밀번호가 없으므로 127.0.0.1에만 연다 — 안 그러면 같은 사내망·공유기의 아무나 들어온다.
// 같은 와이파이의 폰에서 보려면 HOST=0.0.0.0 으로 띄울 것(그 네트워크에 공개된다는 뜻).
// (공개 서버 배포는 이 파일이 아니라 인증 래퍼 auth.js로 띄운다 — GitHub 배포판에는 없는 파일)
const HOST = NODE ? (process.env.HOST || '127.0.0.1') : null;
// 외부 호출 계측 (무료 티어 부하 확인용) — /api/stats 로 조회
const stats = { calls: 0, byHost: {}, since: new Date().toISOString(), reqs: 0, bytesOut: 0 };

// 네트워크 실패도 URL을 담아 던진다 — 'fetch failed'만 보면 어느 소스가 죽었는지 알 수 없다
// 타임아웃이 없으면 응답을 물고 있는 소스 하나가 요청 전체를 무한정 붙잡는다(브라우저는 계속 로딩).
const FETCH_TIMEOUT_MS = 8000;
// 실제로 밖으로 나가는 유일한 통로. 안드로이드에서는 브라우저 fetch가 CORS로 막히므로
// 네이티브가 넣어 준 window.__net을 쓴다(같은 (url, opts) → Promise<Response> 규약).
const rawFetch = NODE
  ? (url, opts) => fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), ...opts })
  : (url, opts) => globalThis.__net(url, { timeout: FETCH_TIMEOUT_MS, ...opts });
async function fetchOrThrow(url, opts) {
  stats.calls++;
  const host = (url.match(/^https?:\/\/([^/]+)/) || [, '?'])[1];
  stats.byHost[host] = (stats.byHost[host] || 0) + 1;
  try {
    return await rawFetch(url, opts);
  } catch (e) {
    throw new Error(`${e.cause?.code || e.message} ${url}`);
  }
}

async function getJson(url) {
  const headers = { 'User-Agent': 'Mozilla/5.0' };
  if (url.includes('papi.aceetf.co.kr')) headers.Origin = 'https://www.aceetf.co.kr';
  const res = await fetchOrThrow(url, { headers });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function postJson(url, body, type = 'application/x-www-form-urlencoded') {
  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': type },
    body,
  });
  if (!res.ok) throw new Error(`${res.status} POST ${url}`);
  return res.json();
}

async function getText(url) {
  const res = await fetchOrThrow(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

async function postText(url, body) {
  const res = await fetchOrThrow(url, {
    method: 'POST',
    headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`${res.status} POST ${url}`);
  return res.text();
}

function parseTrRows(html) { // <tr>의 <td> 텍스트 배열로 (TIGER·RISE 공용)
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(m =>
    [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(t => t[1].replace(/<[^>]*>/g, '').trim()));
}

function krIsin(code) { // 6자리 종목코드 → KR ISIN (표준 체크디지트)
  const base = 'KR7' + code + '00';
  const digits = base.split('').map(c => /\d/.test(c) ? c : String(c.charCodeAt(0) - 55)).join('');
  let sum = 0, dbl = true;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = +digits[i];
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d; dbl = !dbl;
  }
  return base + ((10 - (sum % 10)) % 10);
}

// ---------- 날짜 도구 ----------
// 한국 날짜는 'UTC 필드를 KST로 읽는 Date'(kstD)와 8자리 문자열(20260916)로만 다룬다.
// 로컬 시간대 Date(new Date(y, m, d)·getDay)를 섞으면 서버가 어느 시간대에서 도느냐에 따라 하루가 밀린다.
// 함수 선언으로 둔다 — const로 두면 이보다 위에서 불렀을 때 TDZ로 조용히 깨진다(이 파일에서 두 번 당했다).
function kstD(now = Date.now()) { return new Date(now + 9 * 3600e3); } // UTC 필드를 KST로 읽는다
function ymd8(d) {
  return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}
function dig8(s) { return String(s || '').replace(/\D/g, '').slice(0, 8); } // '2026.09.16'·'2026-09-16' → '20260916'
function utcOf(d8) { return new Date(Date.UTC(+d8.slice(0, 4), +d8.slice(4, 6) - 1, +d8.slice(6, 8))); }
function dotYmd(d8) { return d8.slice(0, 4) + '.' + d8.slice(4, 6) + '.' + d8.slice(6, 8); } // 화면·네이버 표기
function todayYmd(sep = '', now = Date.now()) { // now는 검사용 주입구 — 평소엔 시계
  const d = ymd8(kstD(now));
  return sep ? [d.slice(0, 4), d.slice(4, 6), d.slice(6)].join(sep) : d;
}
// d8에서 dir(+1 다음 / -1 이전) 쪽으로 가장 가까운 거래일. 자기 자신은 치지 않는다.
// 주말은 요일로, 공휴일은 거래일 달력(isKrBiz)으로 건너뛴다. 달력이 이상해도 끝없이 돌지 않게 14칸에서 멈춘다.
function bizStep(d8, dir) {
  const d = utcOf(d8);
  for (let i = 0; i < 14; i++) {
    d.setUTCDate(d.getUTCDate() + dir);
    if (d.getUTCDay() % 6 && isKrBiz(ymd8(d))) break;
  }
  return ymd8(d);
}
// 기준 NAV가 존재할 가장 최근 한국 영업일. 09시(당일 기준가 발표)부터는 당일 — 증권사 앱이 보여주는 NAV가
// 바로 당일 기준가라(실측: 토스 "8월 3일 기준 NAV"), 전일 기준가를 쓰면 사용자가 보는 값과 하루 어긋난다.
// 15:30 마감 후에는 같은 날짜로 잠정(마감 iNAV) 프레임이 이어진다. 09시 전엔 전 영업일.
// 공휴일도 건너뛴다 — 안 그러면 존재하지 않는 기준가 날짜를 목표로 삼아 재앵커가 어긋난다.
function navTargetD(now = Date.now()) {
  const k = kstD(now), t = ymd8(k);
  return k.getUTCHours() >= 9 && k.getUTCDay() % 6 && isKrBiz(t) ? t : bizStep(t, -1);
}

// ---------- 캐시 (목록·매핑류는 영속화 — 재시작 시 운용사 사이트 429 방지) ----------
// Node는 cache.json, 안드로이드는 localStorage. 담는 내용과 키 규칙은 같다.
const fs = NODE ? require('fs') : null;
// 테스트는 ETF_CACHE_FILE로 임시 파일을 쓴다 — 실행 중인 로컬 서버의 cache.json을 덮어쓰지 않게
const CACHE_FILE = NODE ? process.env.ETF_CACHE_FILE || __dirname + '/cache.json' : null;
const CACHE_LS = 'engineCache';
const cache = new Map(); // key -> {ts, ttl, data}
// fxfix·navfix(기준환율 역산값)도 보존 — 재시작하면 표본이 사라져 아침마다 보정이 풀리던 문제
// pdfset(전일 PDF 구성)도 보존 — 재시작하면 비교 대상이 사라져 리밸런싱을 못 잡는다
// ⚠ 선언이 아래 로드 코드보다 뒤에 있으면 TDZ ReferenceError가 catch에 삼켜져 캐시가 통째로
// 로드되지 않는다(실측 2026-08-10: 디스크에 39개가 있는데 메모리는 0개 — 앱이 켤 때마다 PDF를
// 다시 받던 원인). 반드시 로드보다 위에 둔다.
const PERSIST_RE = /(:list$|^acefunds$|^etflist$|^krbiz$|^pdf:|^pdfkey:|^blk:|^isin:|^tosscode:|^rise:id:|^plus:id:|^fxfix:|^navfix:|^provnav:|^fxclose:|^pdfset:)/;
const PERSIST = k => PERSIST_RE.test(k);
const PERSIST_GRACE_MS = 30 * 86400e3;
function keepOnLoad(k, v, now = Date.now()) {
  const age = now - v.ts;
  return age < v.ttl || (PERSIST(k) && age < v.ttl + PERSIST_GRACE_MS);
}
try {
  const raw = NODE ? fs.readFileSync(CACHE_FILE, 'utf8') : localStorage.getItem(CACHE_LS);
  // 만료된 단기 캐시는 싣지 않는다 — 안 그러면 저장분이 계속 자라 용량 한계에 부딪힌다.
  // 영속 키는 만료 뒤에도 남기지만(이전 PDF 구성처럼 낡아도 비교 기준이 되는 값) 30일이 더 지나면 버린다 —
  // 키에 날짜가 들어가는 항목(fxfix·fxclose·navfix)은 날마다 새로 생겨 그냥 두면 끝없이 쌓인다
  // (실측 2026-10-12: 정규장 종가 캐시가 만료된 채 1,204개, cache.json 1MB. 안드로이드는 저장 한도 5MB).
  if (raw) for (const [k, v] of Object.entries(JSON.parse(raw))) if (keepOnLoad(k, v)) cache.set(k, v);
// 조용히 삼키면 위와 같은 버그를 못 본다. 다만 처음 실행이라 파일이 없는 것은 오류가 아니다.
} catch (e) { if (e.code !== 'ENOENT') console.error('캐시 로드 실패:', e.message); }
// 숨김 작업(세션 0)으로 돌면 콘솔이 없어 오류를 확인할 방법이 아예 없다 — 파일에도 남긴다.
// 출력은 시작 로그와 오류뿐이라 거의 안 자라지만, 시작할 때 1MB를 넘으면 비운다.
// isTTY로 숨김 실행만 골라내려 했지만 세션 0에서도 참으로 나와 로그가 안 남았다 — 그냥 항상 남긴다.
if (NODE && require.main === module) { // test.js가 require할 때만 제외
  const LOG = __dirname + '/server.log';
  try { if (fs.statSync(LOG).size > 1e6) fs.truncateSync(LOG, 0); } catch (e) {}
  for (const k of ['log', 'error']) {
    const orig = console[k].bind(console);
    // 파일에 먼저 쓴다 — 세션 0에서는 stdout이 없어 orig()이 던질 수 있고, 그러면 로그가 남지 않는다
    console[k] = (...a) => {
      try { fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${a.join(' ')}\n`); } catch (e) {}
      try { orig(...a); } catch (e) {}
    };
  }
}

let saveTimer = null;
function saveCache() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const disk = {};
    // 안드로이드는 페이지를 새로 로드할 때마다 메모리 캐시가 사라진다(홈↔종목 이동이 전부 새 문서).
    // 그래서 시세·환율 같은 짧은 TTL까지 담는다 — 만료분은 읽을 때 어차피 걸러진다.
    for (const [k, v] of cache) if (!NODE || PERSIST(k)) disk[k] = v;
    const json = JSON.stringify(disk);
    if (!NODE) {
      try { localStorage.setItem(CACHE_LS, json); }
      catch (e) { // 용량 초과(보통 5MB) — 오래 쓰는 것만 남기고 다시 시도
        const slim = {};
        for (const [k, v] of cache) if (PERSIST(k)) slim[k] = v;
        try { localStorage.setItem(CACHE_LS, JSON.stringify(slim)); }
        catch (e2) { console.error('캐시 저장 실패:', e2.message); }
      }
      return;
    }
    // 임시 파일에 쓰고 rename — 쓰는 중에 죽으면 반쪽 JSON이 남아 캐시가 통째로 날아간다
    const tmp = CACHE_FILE + '.tmp';
    fs.writeFile(tmp, json, e => {
      if (e) return console.error('캐시 저장 실패:', e.message);
      fs.rename(tmp, CACHE_FILE, e2 => e2 && console.error('캐시 rename 실패:', e2.message));
    });
  }, 1000);
}
// 진행 중인 호출을 합친다 — 없으면 동시 요청마다 같은 외부 API를 새로 때린다
// (실측: 같은 ETF 단일 요청 57회 → 동시 5요청 239회. 야후·운용사 차단 유발)
const inflight = new Map();
function cached(key, ttl, fn) {
  const c = cache.get(key);
  // PDF는 저장된 TTL을 믿지 않고 지금 정책으로 다시 잰다 — 저장분이 옛 규칙(고정 60분)을 물고 있으면
  // 정책을 바꿔도 한 번 더 만료되고, 기준일이 낡은 자료를 짧게 쥐는 판단도 못 한다
  const eff = c ? (key.startsWith('pdf:') ? pdfTtlFor(c.data, c.ts) : c.ttl) : 0;
  if (c && Date.now() - c.ts < eff) return Promise.resolve(c.data);
  const hit = inflight.get(key);
  if (hit) return hit;
  const p = (async () => {
    const data = await fn();
    // ttl에 함수를 주면 받아 온 값을 보고 정한다 — PDF는 기준일이 아직 낡았을 때만 짧게 쥔다
    cache.set(key, { ts: Date.now(), ttl: typeof ttl === 'function' ? ttl(data) : ttl, data });
    if (PERSIST(key) || !NODE) saveCache(); // 안드로이드는 단기 캐시도 남긴다(1초 디바운스)
    return data;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// ---------- 전체 ETF 목록 (네이버, 전 운용사) — 검색·합성형 기초 ETF 매칭 공용 ----------
async function etfList() {
  return cached('etflist', 86400e3, async () => {
    const res = await fetchOrThrow('https://finance.naver.com/api/sise/etfItemList.nhn', { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`${res.status} etfItemList`);
    const d = JSON.parse(new TextDecoder('euc-kr').decode(await res.arrayBuffer()));
    return (d.result?.etfItemList || []).map(x => ({ code: x.itemcode, name: x.itemname }));
  });
}

// 브랜드 접두어를 뗀 같은 상품의 타 운용사 ETF (운용사 사이트가 막혔을 때의 폴백)
// 같은 기초지수를 추종하므로 바스켓 수익률이 동일 — 예: KODEX 200(차단) → TIGER 200
const BRAND = /^(KODEX|TIGER|ACE|SOL|PLUS|RISE|KIWOOM|1Q|KBSTAR|ARIRANG|HANARO|KOSEF|TIMEFOLIO|히어로즈|파워|마이다스)\s*/i;
async function findSiblingCode(nm, selfCode) {
  const key = s => s.replace(BRAND, '').replace(/\s+/g, '').toUpperCase();
  const k = key(nm || '');
  if (!k || !BRAND.test(nm)) return null;
  const f = (await etfList()).find(x => x.code !== selfCode && BRAND.test(x.name) && key(x.name) === k);
  return f ? f.code : null;
}

// PDF는 운용사가 정해진 때에만 올린다 — 아무 때나 다시 받을 이유가 없다.
//  ① 08:00  장 시작 전(당일자 PDF가 아침에 올라온다)
//  ② 15:40  장 마감 직후
//  ③ 19:00  저녁(다음 영업일자 PDF가 이 무렵 올라온다 — 실측 2026-08-05 18:25에 이미 08-06자였다)
// 다음 경계까지 남은 시간을 TTL로 주면, 경계를 넘긴 뒤 첫 조회에서만 새로 받는다.
// 그 시각에 앱이 꺼져 있었어도 켜서 처음 보는 순간 갱신된다(만료 상태이므로).
const PDF_MARKS = [800, 1540, 1900];
// 운용사 응답에서 기준일을 꺼낸다 — 필드 이름이 어댑터마다 다르다(실측: std_DT·gijunYMD·workDt·
// businessDate·wkdate·F12506). 못 찾으면 빈 문자열이고, 그때는 경계 TTL을 그대로 쓴다.
// stockCode → 그 종목 계산에 쓰인 PDF 캐시 키들. 재시작 후에도 남아야 수동 갱신이 정확해서 캐시에 둔다.
// 한 종목이 여러 출처를 오간다(운용사 원본 → FunETF 폴백 → 차단이 풀리면 다시 원본). 하나만 들고
// 있으면 마지막 것만 지워지고, 출처가 되돌아갔을 때 남아 있던 캐시를 그대로 써 '새로 받은 척'한다.
const pdfKeysOf = code => {
  const d = cache.get(`pdfkey:${code}`)?.data;
  return Array.isArray(d) ? d : (typeof d === 'string' && d ? [d] : []); // 옛 형식(문자열)도 읽는다
};
const notePdfKey = (stockCode, key) => {
  if (!stockCode || !key) return;
  const cur = pdfKeysOf(stockCode);
  if (cur.includes(key)) return; // 이미 아는 키면 저장을 다시 하지 않는다
  cache.set(`pdfkey:${stockCode}`, { ts: Date.now(), ttl: 30 * 86400e3, data: [...cur, key].slice(-6) });
  saveCache();
};
// 어댑터 공통 래퍼 — 받아 온 뒤에만 키를 기억한다(실패한 키를 남기면 '지울 게 있다'고 오해한다)
// 계산이 안 되면(iNAV 없음) 받아 둔 자료를 버린다 — 아침에 아직 다 올라오지 않은 PDF를 한 번 받으면
// 그게 캐시에 남아 다음 정기 갱신(15:40)까지 종일 같은 실패를 반복한다.
// (실측 2026-08-13 09:14 KIWOOM 코스닥150커버드콜·1Q 코스닥150채권혼합50: 비중 합 88%짜리 PDF가
//  캐시에 남아 iNAV가 null이었고, 캐시가 빈 새 프로세스에서는 100%로 정상 계산됐다.)
// 운용사를 계속 두드리지 않도록 종목당 30분에 한 번만 버린다.
const PDF_REDROP_MS = 30 * 60e3;
function dropBadPdf(stockCode) {
  const k = `pdfdrop:${stockCode}`;
  const r = cache.get(k);
  if (r && Date.now() - r.ts < PDF_REDROP_MS) return false; // 방금 버렸으면 그대로 둔다
  const keys = pdfKeysOf(stockCode);
  if (!keys.length) return false;
  cache.set(k, { ts: Date.now(), ttl: PDF_REDROP_MS, data: 1 });
  for (const key of keys) cache.delete(key);
  saveCache();
  console.error('구성종목 자료가 불완전해 버림:', stockCode, keys.join(','));
  return true;
}

const pdfCached = async (stockCode, key, fn) => {
  const data = await cached(key, pdfTtlFor, fn);
  notePdfKey(stockCode, key);
  return data;
};
const pdfStdDt = d => {
  if (!d || typeof d !== 'object') return '';
  for (const v of [d.stdDt, d.std_DT, d.workDt, d.pdf && d.pdf.gijunYMD,
    d.pdfList && d.pdfList[0] && d.pdfList[0].businessDate,
    d.content && d.content[0] && d.content[0].wkdate,
    d.results && d.results[0] && d.results[0].F12506]) {
    const s8 = dig8(v);
    if (s8.length === 8) return s8;
  }
  return '';
};
const hmToMin = hm => Math.floor(hm / 100) * 60 + (hm % 100);
// 아침 갱신에서 받은 자료가 아직 지난 기준일이면(늦게 올리는 운용사가 있다) 다음 경계까지 기다리지
// 않고 30분 뒤 다시 확인한다. 새 기준일을 받으면 경계 방식으로 돌아간다.
// ⚠ 판정 조건 두 개가 반드시 필요하다 —
//  ① 오늘이 거래일일 때만. 주말·공휴일에는 직전 영업일자가 정상인데 그걸 낡았다고 보면
//     30분마다 다시 받는다(하루 최대 48회. 로컬 PC판은 숨은 탭도 계산하므로 차단 위험이 실재한다).
//  ② 첫 갱신 시각(08:00)을 지났을 때만. 그 전에는 전일자가 정상이다.
// TIGER·RISE는 캐시에 HTML을 담아 기준일을 읽을 수 없다 — 그 둘은 항상 경계 TTL만 쓴다.
// fetchedAt(받은 시각)과 now(지금)를 반드시 나눠 받는다 — 하나로 쓰면 자정 이후 첫 계산에서
// '받은 시각이 08:00 이후'로 읽혀 30분 TTL이 적용되고, 이미 몇 시간 지난 캐시가 만료된다
// (실측 재현: 19:05 수신·02:00 조회 → TTL 30분인데 나이 415분 → 새벽에 다시 받는다. Codex 지적).
function pdfTtlFor(data, fetchedAt = Date.now(), now = Date.now()) {
  const d8 = pdfStdDt(data);
  if (d8 && d8 < todayYmd('', now) && pdfRetryTime(now)) return 30 * 60e3; // 날짜 기준도 now에 맞춘다
  return pdfTtl(fetchedAt);
}
// 낡은 자료를 다시 확인해도 되는 때인가 — 거래일이고 첫 갱신 시각을 지났을 때만.
// 평일 공휴일은 09:10 무렵 휴장이 확정되기 전까지 거래일로 보이므로 아침에 두세 번 헛조회가
// 날 수 있다(주말 48회와 달리 감당 가능한 수준이라 그대로 둔다).
const pdfRetryTime = (now = Date.now()) => krSession(now) !== '휴장' && kstHm(now) >= PDF_MARKS[0];
function pdfTtl(now = Date.now()) {
  const cur = hmToMin(kstHm(now));
  const next = PDF_MARKS.find(m => hmToMin(m) > cur);
  const mins = next != null ? hmToMin(next) - cur : 24 * 60 - cur + hmToMin(PDF_MARKS[0]);
  return Math.max(60e3, mins * 60e3); // 경계 직전 조회가 1분도 못 살게 되는 것만 막는다
}
const getAnalysis = code => cached(`an:${code}`, 30 * 60e3,
  () => getJson(`https://m.stock.naver.com/api/stock/${code}/etfAnalysis`));

// 기초지수 이름에서 배수·표기 차이를 걷어내 비교용 열쇠로 만든다
// 예) 'PHLX Semiconductor 2.0x Daily Leveraged Index' → 'phlxsemiconductor'
const idxKey = s => (s || '').toLowerCase()
  .replace(/\b(2\.?0?x|1x|2x|daily|leverages?|leveraged|inverse|short|long|index|er|tr|pr|excess|return|레버리지|인버스)\b/g, '')
  .replace(/[^a-z0-9가-힣]/g, '');

// 합성 레버리지·인버스 → 기초 ETF 자동 매칭 (이름에서 레버리지/인버스/(합성)/(H) 제거 후 전체 목록 검색)
async function findBaseCode(nm, selfCode, selfIndex) {
  const norm = s => s.replace(/\s+/g, '');
  const baseNm = nm.replace(/\(합성\s*H?\)|\(H\)/g, '').replace(/레버리지|인버스\s?2X|인버스/g, '').replace(/\s+/g, ' ').trim();
  const list = await etfList();
  const exact = list.find(x => x.code !== selfCode && norm(x.name) === norm(baseNm));
  if (exact) return exact.code;
  // 이름이 정확히 안 맞는 경우(예: '…필라델피아반도체레버리지(합성)' vs '…필라델피아반도체나스닥')
  // 접두 일치로 넓히되, 후보가 유일하고 기초지수까지 같을 때만 받는다.
  // 이름만 믿으면 'TIGER 유로스탁스레버리지(합성 H)' → 'TIGER 유로스탁스배당30'처럼 엉뚱한 걸 잡는다(실측).
  const cands = list.filter(x => x.code !== selfCode
    && norm(x.name).startsWith(norm(baseNm)) && !/레버리지|인버스|합성/.test(x.name));
  if (cands.length !== 1 || !selfIndex) return null;
  const a = idxKey(selfIndex);
  const b = idxKey((await getAnalysis(cands[0].code).catch(() => ({}))).etfBaseIndex);
  if (!a || !b || !(a.includes(b) || b.includes(a))) return null;
  return cands[0].code;
}

// ---------- ACE PDF ----------
async function aceFundList() {
  return cached('acefunds', 86400e3, async () => {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const d = await getJson(`https://papi.aceetf.co.kr/api/funds?page=${page}&size=100`);
      out.push(...d.data);
      if (page >= (d.page.totalPages || 1)) break;
    }
    return out;
  });
}

async function fundCdOf(stockCode) {
  const list = await aceFundList();
  const f = list.find(f => (f.stockCd || '').slice(3, 9) === stockCode);
  if (!f) throw new Error(`ACE ETF 목록에 ${stockCode} 없음`);
  return f;
}

// ---------- 운용사 어댑터 ----------
// pdf(stockCode) → { list: [{jm, name, qty, valAm, wg}], stdDt, fundNm }
// findBase(fundNm) → 합성 레버리지·인버스의 기초 ETF 종목코드 (선택 구현)
const ADAPTERS = {
  ace: {
    async pdf(stockCode) {
      const fund = await fundCdOf(stockCode);
      const pdf = await pdfCached(stockCode, `pdf:ace:${fund.fundCd}`, () =>
        getJson(`https://papi.aceetf.co.kr/api/funds/${fund.fundCd}/pdf?page=1&size=100`));
      return {
        fundNm: fund.fundNm, stdDt: pdf.std_DT,
        list: pdf.pdfList.map(r => ({
          jm: r.jm_KSC_CD, name: r.sec_NM,
          qty: parseFloat(String(r.cu_ITEM_CNT).replace(/,/g, '')), valAm: r.val_AM, wg: r.wg,
        })),
      };
    },
  },

  kodex: { // 삼성자산운용 (samsungfund.com)
    async pdf(stockCode) {
      const list = await cached('kodex:list', 86400e3, async () => {
        const out = [];
        for (let p = 1; p <= 20; p++) {
          const d = await getJson(`https://www.samsungfund.com/api/v1/kodex/product.do?ordrColm=NAV&ordrSort=DESC&pageNo=${p}&srchTerm=w`);
          const arr = Array.isArray(d) ? d : d.list || [];
          out.push(...arr);
          if (arr.length < 20) break;
          await new Promise(r => setTimeout(r, 400)); // 삼성펀드 요청 제한(429) 회피
        }
        return out;
      });
      const f = list.find(x => x.stkTicker === stockCode);
      if (!f) throw new Error(`KODEX 목록에 ${stockCode} 없음`);
      const d = await pdfCached(stockCode, `pdf:kodex:${f.fId}`, () =>
        getJson(`https://www.samsungfund.com/api/v1/kodex/product-pdf/${f.fId}.do?gijunYMD=${todayYmd('.')}`));
      const isCash = r => /^(CASH|KRD)/.test(r.itmNo || '') || r.ratio == null;
      return {
        fundNm: f.fNm, stdDt: d.pdf.gijunYMD,
        // 현금(예금·미수미지급)은 종목이 아니라 목록에서 빼지만, 기준 NAV 검사에는 필요하다 — resolveNavRef 참고
        cashAm: d.pdf.list.filter(isCash).reduce((s, r) => s + (parseFloat(String(r.evalA).replace(/,/g, '')) || 0), 0),
        list: d.pdf.list
          .filter(r => !isCash(r))
          .map(r => ({
            jm: (r.itmNo || '').replace(/ Equity$/i, ''), name: r.secNm,
            qty: parseFloat(String(r.applyQ).replace(/,/g, '')),
            valAm: parseFloat(String(r.evalA).replace(/,/g, '')),
            wg: parseFloat(r.ratio),
          })),
      };
    },
  },

  sol: { // 신한자산운용 (soletf.com)
    async pdf(stockCode) {
      const list = await cached('sol:list', 86400e3, async () => {
        const out = [];
        for (let p = 1; p <= 10; p++) {
          const d = await getJson(`https://www.soletf.com/api/etf/pds?page=${p}`);
          const arr = d.items || [];
          out.push(...arr);
          if (arr.length < 20) break;
        }
        return out;
      });
      const f = list.find(x => x.ETF_CD6 === stockCode);
      if (!f) throw new Error(`SOL 목록에 ${stockCode} 없음`);
      const d = await pdfCached(stockCode, `pdf:sol:${f.FUND_CD}`, () =>
        getJson(`https://www.soletf.com/api/etf/pds/pdf/${f.FUND_CD}`));
      return {
        fundNm: d.fundName || f.ETF_NAME, stdDt: d.workDt,
        list: (d.items || [])
          .filter(r => !/^CASH/.test(r.STOCK_CODE || ''))
          .map(r => ({
            jm: (r.STOCK_CODE || '').trim(), name: (r.SEC_NM || '').trim(),
            qty: parseFloat(r.QTY), valAm: parseFloat(r.PRICE),
            wg: parseFloat(String(r.WT_DISP).replace(/[%\s]/g, '')) || 0,
          })),
      };
    },
  },

  kiwoom: { // 키움투자자산운용 (kiwoometf.com) — 전 종목 ISIN
    async pdf(stockCode) {
      const list = await cached('kiwoom:list', 86400e3, () =>
        kiwoomPostJson('https://www.kiwoometf.com/service/main/productListAjax', ''));
      const f = (list.products || []).find(x => x.gcode === stockCode);
      const d = await pdfCached(stockCode, `pdf:kiwoom:${stockCode}`, () =>
        kiwoomPostJson('https://www.kiwoometf.com/service/etf/KO02010200MAjax4', `schGubun1=${stockCode}&startDate=${todayYmd()}`));
      if (!d.pdfList || !d.pdfList.length) throw new Error(`KIWOOM PDF 없음 (${stockCode})`);
      return {
        fundNm: f?.goodsNm || '', stdDt: d.pdfList[0]?.businessDate,
        list: d.pdfList
          .filter(r => !/^(CASH|KRD)/.test(r.itemCode || ''))
          .map(r => ({
            jm: r.itemCode, name: r.itemTitle,
            qty: parseFloat(String(r.volume).replace(/,/g, '')),
            valAm: parseFloat(String(r.assessment).replace(/,/g, '')),
            wg: parseFloat(String(r.ratio).replace(/[%,]/g, '')) || 0,
          })),
      };
    },
  },

  tiger: { // 미래에셋자산운용 (investments.miraeasset.com) — HTML 조각 응답, 내부ID=국내 ISIN
    async pdf(stockCode) {
      const ksd = krIsin(stockCode);
      const html = await pdfCached(stockCode, `pdf:tiger:${ksd}`, () =>
        getText(`https://investments.miraeasset.com/tigeretf/ko/product/search/detail/pdfListAjax.ajax?ksdFund=${ksd}&listCnt=9999`));
      const list = parseTrRows(html)
        .filter(r => r.length >= 5 && r[0] && !/^(KRD|CASH)/.test(r[0]))
        .map(r => ({
          jm: r[0].replace(/ EQUITY$/i, ''), name: r[1],
          qty: parseFloat(r[2].replace(/,/g, '')), valAm: parseFloat(r[3].replace(/,/g, '')),
          wg: parseFloat(r[4]) || 0,
        }));
      if (!list.length) throw new Error(`TIGER PDF 응답 없음/파싱 실패 (${stockCode})`);
      return { fundNm: '', stdDt: todayYmd('-'), list };
    },
  },

  rise: { // KB자산운용 (riseetf.co.kr) — HTML 조각 응답, 전 종목 ISIN
    async pdf(stockCode) {
      const fundCd = await cached(`rise:id:${stockCode}`, 86400e3, async () => {
        const html = await postText('https://www.riseetf.co.kr/prod/finder/listJquery',
          `searchText=${stockCode}&searchFieldType=list&page=1`);
        const m = html.match(new RegExp(`finderDetail/([0-9A-Z]+)[\\s\\S]{0,500}?\\(${stockCode}\\)`))
          || html.match(/finderDetail\/([0-9A-Z]+)/);
        return m ? m[1] : null;
      });
      if (!fundCd) throw new Error(`RISE 목록에 ${stockCode} 없음`);
      const html = await pdfCached(stockCode, `pdf:rise:${fundCd}`, () =>
        postText('https://www.riseetf.co.kr/prod/finder/productViewSearchTabJquery3', `fundCd=${fundCd}&searchDate=`));
      const list = parseTrRows(html)
        .filter(r => r.length >= 5 && r[1] && !/^(CASH|KRD)/.test(r[1]))
        .map(r => ({
          jm: r[1], name: r[0],
          qty: parseFloat(r[2].replace(/,/g, '')),
          wg: parseFloat(r[3].replace(/,/g, '')) || 0,
          valAm: parseFloat(r[4].replace(/,/g, '')),
        }));
      if (!list.length) throw new Error(`RISE PDF 응답 없음/파싱 실패 (${stockCode})`);
      return { fundNm: '', stdDt: todayYmd('-'), list };
    },
  },

  oneq: { // 하나자산운용 (1qetf.com) — 코스콤 F-필드 포맷, etf_code=단축코드 직통
    async pdf(stockCode) {
      const d = await pdfCached(stockCode, `pdf:1q:${stockCode}`, () =>
        postJson('https://www.1qetf.com/pages/ETFproducts/ajax/process.php', `mode=get.pdf&etf_code=${stockCode}`));
      if (!d.success || !d.results || !d.results.length) throw new Error(`1Q PDF 없음 (${stockCode})`);
      return {
        fundNm: '', stdDt: d.results[0]?.F12506,
        list: d.results
          // 채권·현금은 수량 0 → 제외(정적 자산 취급). 9999는 설정현금액 센티널.
          .filter(r => r.F34743 !== '9999' && !/^(CASH|KRD)/.test(r.F16316 || '') && parseFloat(r.F16499) > 0)
          .map(r => ({
            jm: (r.F16316 || '').trim(), name: r.F16004,
            qty: parseFloat(r.F16499), valAm: parseFloat(r.F16588),
            wg: parseInt(r.F34743, 10) / 100,
          })),
      };
    },
  },

  plus: { // 한화자산운용 (plusetf.co.kr) — 평가금액 미제공(전일종가로 근사)
    async pdf(stockCode) {
      const found = await cached(`plus:id:${stockCode}`, 86400e3, async () => {
        const d = await postJson('https://www.plusetf.co.kr/api/v1/product/find/list',
          JSON.stringify({ searchWord: stockCode, page: 0 }), 'application/json');
        return (d.content || []).find(x => x.nameCode === stockCode) || null;
      });
      if (!found) throw new Error(`PLUS 목록에 ${stockCode} 없음`);
      const d = await pdfCached(stockCode, `pdf:plus:${found.id}`, () =>
        getJson(`https://www.plusetf.co.kr/api/v1/product/pdf/list?n=${found.id}&page=0&d=${todayYmd()}&pageSize=1000`));
      return {
        fundNm: found.displayName, stdDt: d.content?.[0]?.wkdate,
        list: (d.content || [])
          .filter(r => !/^(KRD|CASH)/.test(r.krJmCd || ''))
          .map(r => ({ jm: r.jmCd || r.krJmCd, name: r.jmNm, qty: r.amount, valAm: null, wg: r.ratio })),
      };
    },
  },
};

// FunETF(한국포스증권) — 전 운용사 전체 PDF를 ISIN 하나로 조회. 운용사 사이트가 막혔을 때의 주력 대체 소스.
// 페이지에서 _csrf 토큰과 기준일을 뽑아 같은 세션 쿠키로 API를 호출해야 한다(토큰 없이 부르면 빈 배열).
async function funetfPdf(stockCode) {
  const isin = krIsin(stockCode);
  return pdfCached(stockCode, `pdf:funetf:${isin}`, async () => {
    const pageUrl = `https://www.funetf.co.kr/product/etf/view/${isin}`;
    const res = await fetchOrThrow(pageUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`${res.status} funetf page`);
    // 브라우저(안드로이드)에서 new Response(...,{headers})는 Set-Cookie를 통째로 버린다(실측:
    // 헤더 목록에 안 남고 getSetCookie()도 빈 배열). 그래서 네이티브 브리지가 res.__setCookie에
    // 따로 담아 준다 — 없으면 이 어댑터가 csrf 토큰을 못 찾아 조용히 폴백으로 밀린다.
    const setCookie = res.__setCookie
      || (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || '']);
    const cookie = setCookie.filter(Boolean).map(c => c.split(';')[0]).join('; ');
    const html = await res.text();
    const pick = n => (html.match(new RegExp(`name="${n}"[^>]*value="([^"]*)"`)) || [])[1] || '';
    const csrf = pick('_csrf');
    const ymd = pick('kodexPdfYmd') || pick('gijunYmd');
    if (!csrf) throw new Error('funetf: csrf 토큰 없음');
    const api = `https://www.funetf.co.kr/api/public/product/view/etfpdf?itemId=${isin}`
      + `&etfPdfYmd=${ymd}&kodexPdfYmd=${ymd}&_csrf=${csrf}&roleGroupType=ANONYMOUS&roleType=ROLE_ANONYMOUS`;
    const r2 = await fetchOrThrow(api, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: pageUrl, Cookie: cookie } });
    if (!r2.ok) throw new Error(`${r2.status} funetf pdf`);
    const arr = await r2.json();
    // ticker 없는 행(채권 등)은 시세 추적 불가라 제외 → 남는 게 없으면 다음 폴백으로
    const list = (arr || []).filter(r => (r.ticker || '').trim()).map(r => ({
      jm: r.ticker.trim(), name: r.citmNm, qty: r.icuStkc, valAm: r.evAmt, wg: r.evP,
    }));
    if (!list.length) throw new Error('funetf: 추적 가능한 구성종목 없음(채권·합성형)');
    return { fundNm: '', stdDt: ymd, list };
  });
}

// 최후 폴백: 네이버 상위10 구성종목 (전 운용사 공통, 차단 없음)
// 국내주식형은 종목코드·수량·비중이 모두 있어 계산 가능. 해외형은 종목코드가 비어 있고
// 채권형은 수량까지 '-'라 불가 → 그 경우 throw 하고 공식 iNAV 표시로 넘어간다.
async function naverTop10Pdf(stockCode, analysis) {
  const top = analysis.etfTop10MajorConstituentAssets || [];
  const list = top
    .filter(r => /^\d{6}$/.test(r.itemCode || '') && String(r.stockCount) !== '-')
    .map(r => ({
      jm: r.itemCode, name: r.itemName,
      qty: num(r.stockCount), valAm: null,
      wg: parseFloat(String(r.etfWeight).replace(/[%,]/g, '')) || 0,
    }))
    .filter(r => r.qty > 0 && r.wg > 0);
  if (!list.length) throw new Error('네이버 상위10으로도 추적 불가(해외형·채권형)');
  return { fundNm: '', stdDt: analysis.navPerformanceReferenceDate || '-', list, partial: true };
}

// 운용사 사이트가 막혀 있으면(이 PC 한국 IP에서 KODEX가 Cloudflare에 걸린다) 매 조회마다 실패를
// 되풀이해 호출과 대기 시간만 쓴다. 차단성 실패는 그날 하루 기억하고 곧바로 폴백으로 간다.
// 일시적 네트워크 오류(타임아웃 등)는 10분만 쉬어, 잠깐 끊긴 것을 하루치로 오판하지 않는다.
const issuerBlocked = key => {
  const r = cache.get(`blk:${key}`);
  return !!(r && Date.now() - r.ts < r.ttl);
};
function noteIssuerFail(key, err) {
  if (!key) return;
  const m = String(err && err.message || '');
  // 잠깐 끊긴 것(타임아웃·연결 리셋·DNS)만 10분 쉬고, 그 밖의 실패는 하루 쉰다.
  // 차단은 403·429뿐 아니라 빈 응답·형식 변경 등 여러 모습으로 오기 때문에 이쪽을 기본으로 둔다.
  const soft = /타임아웃|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|aborted/i.test(m);
  cache.set(`blk:${key}`, { ts: Date.now(), ttl: soft ? 600e3 : 24 * 3600e3, data: m.slice(0, 120) });
  saveCache();
}

function adapterOf(issuerName) {
  const k = issuerName || '';
  if (/한국투신|한국투자/.test(k)) return ['ace', ADAPTERS.ace];
  if (/삼성/.test(k)) return ['kodex', ADAPTERS.kodex];
  if (/미래에셋/.test(k)) return ['tiger', ADAPTERS.tiger];
  if (/신한/.test(k)) return ['sol', ADAPTERS.sol];
  if (/한화/.test(k)) return ['plus', ADAPTERS.plus];
  if (/키움/.test(k)) return ['kiwoom', ADAPTERS.kiwoom];
  if (/하나/.test(k)) return ['1q', ADAPTERS.oneq];
  if (/케이비|KB/.test(k)) return ['rise', ADAPTERS.rise];
  return [k, undefined];
}

// ---------- 종목코드 → 시세 소스 ----------
// 야후 ISIN 검색이 미국 상장을 못 찾는 알려진 케이스 (멀티클래스라 이름 검색도 모호)
const ISIN_OVERRIDE = {
  US02079K3059: 'GOOGL', // Alphabet Class A
  US02079K1079: 'GOOG',  // Alphabet Class C
};
async function resolveTicker(jm, name) {
  let m;
  if ((m = jm.match(/^([A-Z0-9.]+) US$/))) return { src: 'yahoo', sym: m[1], cur: 'USD' };
  // 도쿄증권거래소 코드는 4자리 숫자 외에 영숫자 혼합도 있다(2024년~, 예: 키옥시아 285A)
  if ((m = jm.match(/^(\d[0-9A-Z]{3}) JP$/))) return { src: 'yahoo', sym: m[1] + '.T', cur: 'JPY' };
  if ((m = jm.match(/^(\d+) HK$/))) return { src: 'yahoo', sym: m[1].padStart(4, '0') + '.HK', cur: 'HKD' };
  if (/^\d{6}$/.test(jm)) return { src: 'kr', sym: jm, cur: 'KRW' };
  // 2024년부터 국내 종목코드에 영문이 섞인다(예: 0226A0 PLUS SK하이닉스샌디스크채권혼합50).
  // 이런 ETF가 다른 ETF의 구성종목으로 들어오면 6자리 숫자 규칙에 걸리지 않아 미추적이 된다.
  if (/^\d{4}[A-Z]\d$/.test(jm)) return { src: 'kr', sym: jm, cur: 'KRW' };
  if ((m = jm.match(/^KR7(\d{6})\d{3}$/))) return { src: 'kr', sym: m[1], cur: 'KRW' }; // 국내 ISIN
  if (/^[A-Z]{2}[A-Z0-9]{10}$/.test(jm)) { // 해외 ISIN → 야후 검색으로 해석
    if (ISIN_OVERRIDE[jm]) return { src: 'yahoo', sym: ISIN_OVERRIDE[jm], cur: 'USD' };
    return cached(`isin:${jm}`, 86400e3, async () => {
      const d = await getJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${jm}&quotesCount=6&newsCount=0`);
      const qs = d.quotes || [];
      if (!qs.length) throw new Error(`ISIN 해석 실패: ${jm} (${name})`);
      // 상장이 여러 곳이면 ISIN 국가에 맞는 거래소 우선 (예: 미국 ISIN이 밀라노 상장으로 풀리는 오매핑 방지)
      const prefer = jm.startsWith('CN') ? (s => /\.(SZ|SS)$/.test(s))
        : jm.startsWith('HK') ? (s => /\.HK$/.test(s))
        : jm.startsWith('JP') ? (s => /\.T$/.test(s))
        : (s => !s.includes('.')); // 그 외(US/IE 등)는 미국 상장(무접미사) 우선
      let q = qs.find(x => prefer(x.symbol));
      if (!q) { // ISIN 검색에 원하는 거래소가 없으면 종목명(법인 접미사 제거)으로 2차 검색
        const clean = name.replace(/[-_]/g, ' ').replace(/\b(INC|CORP|CO|LTD|PLC|CL\s?[A-C]|CLASS\s?[A-C])\b\.?/gi, '').replace(/\s+/g, ' ').trim();
        const d2 = await getJson(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(clean)}&quotesCount=6&newsCount=0`);
        q = (d2.quotes || []).find(x => prefer(x.symbol) && x.quoteType === 'EQUITY');
      }
      // 미국계 ISIN인데 끝내 외국 상장만 나오면 미추적(외삽 처리)이 오염된 가격보다 안전
      if (!q) throw new Error(`ISIN 거래소 매칭 실패: ${jm} (${name})`);
      const cur = q.symbol.endsWith('.SZ') || q.symbol.endsWith('.SS') ? 'CNY'
        : q.symbol.endsWith('.HK') ? 'HKD' : q.symbol.endsWith('.T') ? 'JPY' : 'USD';
      return { src: 'yahoo', sym: q.symbol, cur };
    });
  }
  // 현금·통화 항목이 티커로 오인되지 않게 먼저 거른다 — 'CASH'(Pathward Financial)나 통화 코드는
  // 야후에 실제로 존재하는 심볼이라, 아래 규칙에 그대로 걸리면 엉뚱한 주식 시세가 붙는다.
  if (/^(CASH|WON|DEPO|RP|CD|CP|MMF|MMW|KRW|USD|JPY|HKD|CNY|EUR|GBP|TWD|SGD|AUD|CAD|CHF)$/i.test(jm)) return null;
  // 접미사 없는 미국 티커 — 자료 제공처가 'SNDK US'가 아니라 'SNDK'로 주는 종목이 있다
  // (실측 2026-09-15 PLUS SK하이닉스샌디스크채권혼합50: 샌디스크가 비중 24%인데 미추적이라
  //  반영률이 59%에 머물렀다). 야후는 접미사 없는 심볼을 미국 상장으로 푼다(SNDK·MU·AMAT 확인).
  // 없는 심볼이면 시세 조회에서 걸러져 종전처럼 미추적이 되므로 오매핑 위험은 없다.
  if (/^[A-Z]{1,5}$/.test(jm)) return { src: 'yahoo', sym: jm, cur: 'USD' };
  return null; // 미지원 코드 → 추적 제외(변동 0으로 처리)
}

// ---------- 시세 ----------
// 시세 캐시는 화면 갱신 주기(REFRESH_MS)보다 반드시 길게 — 짧으면 갱신마다 전 종목을 다시 긁어
// 야후가 시간당 1만 회를 넘고 차단된다. 환율은 종목 수와 무관하게 1회라 더 자주 갱신.
// 로컬(비밀번호 없이 실행)에서는 혼자 쓰므로 더 촘촘하게, 공개 서버는 보수적으로.
// 단 로컬이라도 야후 rate limit은 똑같이 걸리므로 "무제한"은 두지 않는다(차단당하면 로컬도 못 씀).
// 공개 서버(auth.js)로 띄우면 ETF_SERVER=1이 설정돼 갱신 주기가 보수적으로 바뀐다. 직접 실행은 항상 로컬.
// 안드로이드 에셋 빌드(tools/build-android.js)는 ETF_TARGET=android로 이 파일을 읽는다.
// 지인에게 나눠 주는 앱이라 공개 소스 부담을 줄이려고 갱신 주기는 서버판만큼 보수적으로 잡고,
// 포트폴리오는 기기 안(localStorage)에 둔다 — 저장 API가 없으므로 PF_REMOTE는 거짓.
const ANDROID = NODE && process.env.ETF_TARGET === 'android';
const LOCAL = NODE ? (!process.env.ETF_SERVER && !ANDROID) : false;
const QUOTE_TTL = LOCAL ? 30e3 : 60e3;
const FX_TTL = LOCAL ? 15e3 : 30e3;
const REFRESH_MS = LOCAL ? 10000 : 20000;
const MAX_FRN_TRACK = LOCAL ? 120 : 60; // 해외 종목 추적 상한(야후는 종목별 호출)
function yahooQuote(sym) {
  return cached(`yq:${sym}`, /=X$/.test(sym) ? FX_TTL : QUOTE_TTL, () => yahooQuoteRaw(sym));
}

// 최근 일봉 종가 [{d:'2026-07-29', c:338.19}, ...]. 지난 종가는 변하지 않으므로 길게 캐시한다.
function dailyCloses(sym) {
  return cached(`yd:${sym}`, 6 * 3600e3, async () => {
    const d = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=10d&interval=1d`);
    const r = d.chart.result[0];
    // 야후는 직전 거래일 봉의 close를 한동안 null로 준다(실측 2026-08-04 18시 AAPL의 08-03).
    // 그 봉을 버리면 기준 시점이 하루 뒤처져, 장마감 후 '어제 기준가 vs 오늘 종가'를 비교하게 되고
    // 괴리율이 하루치만큼 튄다(실측 ACE 미국빅테크TOP7 +3.33%, 공식은 +0.06%).
    // meta의 확정 종가(regularMarketTime/Price)가 그 날짜면 그것으로 메운다 — 같은 값이다.
    const mt = r.meta.regularMarketTime, mp = r.meta.regularMarketPrice;
    const mDay = mt ? new Date(mt * 1000).toISOString().slice(0, 10) : null;
    const out = [];
    (r.timestamp || []).forEach((t, i) => {
      let c = r.indicators?.quote?.[0]?.close?.[i];
      const day = new Date(t * 1000).toISOString().slice(0, 10);
      if (c == null && day === mDay && mp > 0) c = mp;
      if (c != null) out.push({ d: day, c });
    });
    return out.slice(-6);
  });
}

// ---------- PDF 기준환율 역산 ----------
// PDF 평가금액 = 주수 × (기준일 종가) × (기준 환율). 여기서 환율만 남기려면 '기준일 종가'로 나눠야 한다.
//
// 예전엔 야후의 chartPreviousClose로 나눴는데, 이건 미국장이 새 세션을 열면 한 칸 밀린다.
// 그래서 한국 저녁(미국장 개장, 22:30 KST 무렵)부터 다음 PDF가 나올 때까지 기준환율이 틀어졌다.
// 실측 2026-07-31 23:11 KST — 07-29 종가로 나누면 10종목 전부 1437.4로 일치,
// 07-30 종가로 나누면 1214~1562로 흩어지고 중앙값 1400.3 → 환율변동이 +0.05%가 아닌 +2.70%로 표시.
//
// 어느 세션이 기준인지는 달력으로 못 맞춘다(서머타임·현지 휴장·운용사 관행이 섞인다).
// 대신 자기검증을 쓴다 — 기준일이 맞으면 모든 종목이 같은 환율을 내놓는다. 산포가 최소인 날짜가 정답.
const MAD = arr => { // 중앙값 대비 상대 산포
  const s = [...arr].sort((a, b) => a - b), m = s[Math.floor(s.length / 2)];
  if (!m) return Infinity;
  return s.reduce((acc, v) => acc + Math.abs(v - m), 0) / s.length / m;
};
const medOf = arr => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

// 특정 영업일 15:30(한국장 마감) 시점의 환율 스팟 — 잠정(마감 iNAV) 프레임의 환율 기준.
// 마감 iNAV는 마감 시점 순자산이므로, 그 이후의 환율 변동은 마감 스팟에서 재야 한다(사용자 요청).
async function fxCloseSpot(cur, d8) { // d8 = '20260803'
  return cached(`fxclose:${cur}:${d8}`, 30 * 86400e3, async () => {
    const t = Date.UTC(+d8.slice(0, 4), +d8.slice(4, 6) - 1, +d8.slice(6, 8), 6, 30) / 1000; // 15:30 KST
    const old = Date.now() / 1000 - t > 0.8 * 86400;
    const dd = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${cur}KRW=X?range=${old ? '5d' : '1d'}&interval=${old ? '5m' : '1m'}`);
    const r = dd.chart.result[0];
    let best = null, gap = Infinity;
    (r.timestamp || []).forEach((ts, i) => {
      const c = r.indicators?.quote?.[0]?.close?.[i];
      if (c != null && ts <= t + 300 && Math.abs(ts - t) < gap) { gap = Math.abs(ts - t); best = c; }
    });
    if (best == null || gap > 3600) throw new Error('마감 시점 환율 없음');
    return best;
  });
}

// 특정 일자의 원화 환율 근사: ① 다른 ETF의 PDF에서 역산해 둔 정확값(fxfix 캐시)
// ② 해당 통화 일봉 ③ USD 교차환율 — CNYKRW=X처럼 야후에 과거 일봉이 없는 통화가 있다(실측).
async function fxFixOf(cur, dateStr) {
  // 키는 숫자만 남겨 통일한다 — 호출처가 '2026-08-05'와 '20260805'를 섞어 쓰면 같은 날이 다른 칸에 저장된다
  const hit = cache.get(`fxfix:${cur}:${dig8(dateStr)}`);
  if (hit && Date.now() - hit.ts < hit.ttl && hit.data) return hit.data;
  const direct = ((await dailyCloses(`${cur}KRW=X`).catch(() => null)) || [])
    .filter(x => dig8(x.d) <= dig8(dateStr)).pop();
  if (direct) return direct.c;
  if (cur === 'USD') return null;
  const usd = await fxFixOf('USD', dateStr);
  const perUsd = ((await dailyCloses(`${cur}=X`).catch(() => null)) || []) // 예: CNY=X = USD당 위안
    .filter(x => dig8(x.d) <= dig8(dateStr)).pop();
  return usd && perUsd ? usd / perUsd.c : null;
}
// 역산 환율이 실제 환율과 가장 가까운 날을 고른다. 1% 넘게 벌어지면 기준일을 못 정한 것으로 본다
// — 엉뚱한 날을 붙잡으면 환율 변동이 통째로 틀어지므로, 어중간한 값보다 '모름'이 낫다.
function nearestFxDate(cands) {
  let best = null;
  for (const { date, implied, mkt } of cands) {
    if (!implied || !mkt) continue;
    const err = Math.abs(implied / mkt - 1);
    if (!best || err < best.err) best = { date, err };
  }
  return best && best.err < 0.01 ? best : null;
}
async function resolveFxRef(holdings, quoteOf) {
  const byCur = {};
  for (const h of holdings) {
    if (!h.t || h.t.cur === 'KRW' || !h.valRef || !h.qty) continue;
    (byCur[h.t.cur] ||= []).push(h);
  }
  // 판정에는 비중 큰 몇 종목이면 충분하다(기준일이 맞으면 전부 일치하므로). 야후 호출을 아낀다.
  const info = {};
  for (const [cur, hs] of Object.entries(byCur)) {
    const top = [...hs].sort((a, b) => b.wg - a.wg).slice(0, 8);
    const hist = await Promise.all(top.map(h => dailyCloses(h.t.sym).catch(() => null)));
    info[cur] = top.map((h, i) => ({ unit: h.valRef / h.qty, days: hist[i] })).filter(r => r.days?.length);
  }
  const fxAt = (rows, date) => rows
    .map(r => { const f = r.days.find(x => x.d === date); return f && f.c ? r.unit / f.c : null; })
    .filter(Boolean);
  const pick = rows => { // 산포가 가장 작은 기준일. 종목이 1개면 판정 불가(어느 날짜든 산포 0).
    if (rows.length < 2) return null;
    let best = null;
    for (const date of [...new Set(rows.flatMap(r => r.days.map(x => x.d)))].sort().slice(-5)) {
      const vals = fxAt(rows, date);
      if (vals.length < 2) continue;
      const spread = MAD(vals);
      if (!best || spread < best.spread) best = { date, spread };
    }
    return best && best.spread < 0.01 ? best : null;
  };
  // PDF는 한 시점에 만들어지므로 기준 세션은 통화 공통이다(실측: USD·HKD·CNY·JPY 모두 같은 날짜).
  // 종목이 가장 많은 통화에서 정하고, 종목 1개뿐인 통화는 그 날짜를 물려받는다.
  const shared = Object.values(info).sort((a, b) => b.length - a.length).map(pick).find(Boolean);
  // 해외 종목이 하나뿐인 ETF(채권혼합형이 대부분)는 산포로 기준일을 가를 수 없다 — 어느 날짜를
  // 잡아도 종목이 하나라 산포가 0이다. 그때는 역산 환율을 그날 실제 환율과 대조해 가른다.
  // 이 판정을 건너뛰고 prevClose로 물러나면 기준환율이 통째로 어긋난다(실측 2026-09-15
  // PLUS SK하이닉스샌디스크채권혼합50: 1,290.89가 잡혀 '환율 변동 +5.5%'로 나왔다. 실제는 −0.0%).
  const pickSolo = async (cur, rows) => nearestFxDate(await Promise.all(
    [...new Set(rows.flatMap(r => r.days.map(x => x.d)))].sort().slice(-5).map(async date => {
      const vals = fxAt(rows, date);
      return { date, implied: vals.length ? medOf(vals) : null, mkt: await fxFixOf(cur, date).catch(() => null) };
    })));
  const fxRef = {}, fxRefDate = {};
  for (const [cur, rows] of Object.entries(info)) {
    const chosen = pick(rows) || shared || await pickSolo(cur, rows);
    const vals = chosen ? fxAt(rows, chosen.date) : [];
    if (vals.length) {
      fxRef[cur] = medOf(vals); fxRefDate[cur] = chosen.date;
      // 역산한 고시환율을 날짜별로 남겨 둔다 — 평가금액이 없는 운용사(PLUS)의 기준액 합성에 재사용
      cache.set(`fxfix:${cur}:${dig8(chosen.date)}`, { ts: Date.now(), ttl: 7 * 86400e3, data: fxRef[cur] });
      saveCache();
      continue;
    }
    // 일봉을 못 구했을 때만 예전 방식(야후 chartPreviousClose)으로 물러난다 — 세션이 밀릴 수 있다.
    const arr = byCur[cur].map(h => { const q = quoteOf(h); return q?.prevClose ? (h.valRef / h.qty) / q.prevClose : null; })
      .filter(Boolean);
    if (arr.length) fxRef[cur] = medOf(arr);
  }
  return { fxRef, fxRefDate };
}
async function yahooQuoteRaw(sym) {
  const d = await getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1d&interval=1m&includePrePost=true`);
  const r = d.chart.result[0];
  const closes = r.indicators.quote[0].close || [];
  let last = null;
  for (let i = closes.length - 1; i >= 0; i--) if (closes[i] != null) { last = closes[i]; break; }
  if (last == null) last = r.meta.regularMarketPrice;
  const p = r.meta.currentTradingPeriod, now = Date.now() / 1000;
  let session = '휴장';
  if (p) {
    if (now >= p.regular.start && now < p.regular.end) session = '본장';
    else if (p.pre.start !== p.regular.start && now >= p.pre.start && now < p.pre.end) session = '프리';
    else if (p.post.start !== p.post.end && now >= p.post.start && now < p.post.end) session = '애프터';
  }
  // 마지막 체결이 '그 거래소의 오늘'이면 휴장이 아니라 장마감 — 일본·홍콩처럼 프리·애프터가
  // 없는 시장이 오후에 전부 '휴장'으로 보이던 문제(실제 휴장일·주말과 구분)
  if (session === '휴장' && r.meta.regularMarketTime) {
    const off = r.meta.gmtoffset || 0;
    const day = t => new Date((t + off) * 1000).toISOString().slice(0, 10);
    if (day(r.meta.regularMarketTime) === day(now)) session = '장마감';
  }
  return { last, prevClose: r.meta.chartPreviousClose, regClose: r.meta.regularMarketPrice, session, exch: r.meta.exchangeName };
}

// ---------- KRX 거래일 달력 ----------
// 공휴일 표를 손으로 관리하면 매년 썩는다. 'KOSPI 일봉이 있는 날 = 거래일'이라는 사실을 그대로 쓴다.
// 당일 일봉은 개장 직후엔 아직 없을 수 있으므로 이 달력으로는 과거 날짜만 판정한다(오늘은 marketStatus로).
let krDays = null;
// close가 null인 봉을 걸러내면 안 된다 — 야후는 실거래일에도 값을 비워 보낼 때가 있고
// (실측 2026-08-03: timestamp는 있는데 close/open/volume 전부 null) 그걸 휴장으로 오인하면
// 존재하는 기준가 날짜를 건너뛴다. 휴장일은 timestamp 자체가 없다
// (실측: 05-05 어린이날·05-25 부처님오신날·06-03 지방선거·07-17 제헌절만 빠짐).
function parseKrDays(json) {
  const r = json.chart.result[0], off = r.meta.gmtoffset || 32400;
  return (r.timestamp || []).map(t => new Date((t + off) * 1000).toISOString().slice(0, 10).replace(/-/g, ''));
}
// 달력으로도 '오늘 공휴일'을 판정한다 — marketStatus 방식(noteKrStatus)은 요청이 본장 시간대(09:10~15:20)에
// 와야만 잡는데, 공휴일 저녁에 처음 접속하거나 서버가 그 사이 재시작되면 그 창을 놓친다.
// 거래일 봉은 개장 직후부터 달력에 잡히므로(실측), 개장(09:10 KST) 이후 받아온 달력에
// 오늘 봉이 없으면 오늘은 휴장이다. 반환: 휴장이면 오늘 날짜, 거래일 확정이면 'open', 판단 불가면 null.
function calClosedToday(daysSet, fetchedTs, now = Date.now()) {
  const kst = kstD(now);
  if (kst.getUTCDay() === 0 || kst.getUTCDay() === 6) return null; // 주말은 krSession이 이미 처리
  const t = ymd8(kst);
  const openTs = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), 0, 10); // 09:10 KST
  if (fetchedTs < openTs) return null; // 개장 전에 받은 달력엔 오늘 봉이 원래 없다 — 판단 불가
  return daysSet.has(t) ? 'open' : t;
}
async function loadKrDays() {
  // 매번 cached()를 거친다 — 여기서 krDays를 보고 일찍 반환하면 첫 로드 이후 영원히 갱신되지 않아
  // 서버를 며칠 켜두면 달력이 과거에 멈춘다. TTL 안에서는 메모리 Map 히트라 비용이 없다.
  const days = await cached('krbiz', 6 * 3600e3, async () => {
    if (kis) { try { const d = await kisKrDays(); if (d.length > 40) return d; } catch (e) { /* 아래로 */ } }
    return parseKrDays(await getJson('https://query1.finance.yahoo.com/v8/finance/chart/%5EKS11?range=3mo&interval=1d'));
  }).catch(() => null);
  if (days && days.length > 40) { // 3개월치(≈60거래일)가 안 오면 직전 성공분 유지
    krDays = new Set(days);
    const v = calClosedToday(krDays, cache.get('krbiz')?.ts ?? 0);
    if (v && v !== 'open') krClosedToday = v;
    else if (v === 'open' && krClosedToday === todayYmd()) krClosedToday = null; // 봉이 있다 = 거래일 확정
  }
  return krDays;
}
// 달력이 없거나 오늘 이후 날짜면 판단 보류(true) — 주말만 걸러지던 기존 동작으로 안전하게 떨어진다.
// 단 오늘이 공휴일로 판정됐으면(marketStatus) 라벨뿐 아니라 날짜 계산에서도 거래일에서 뺀다 —
// 안 그러면 navTargetD·bizStep이 존재하지 않는 오늘 기준가를 목표로 삼는다.
const isKrBiz = d8 => {
  if (krClosedToday && d8 === krClosedToday) return false;
  return (!krDays || d8 >= todayYmd()) ? true : krDays.has(d8);
};

// 오늘이 공휴일인지는 시계로도, 아직 안 나온 당일 일봉으로도 알 수 없다.
// 네이버 basic의 marketStatus가 즉시 알려주므로 요청마다 기록해 두고 krSession()이 참고한다.
let krClosedToday = null;
function noteKrStatus(status) {
  if (!status) return;
  const hm = kstHm();
  if (hm < 910 || hm >= 1520) return; // 본장 시간대에서만 판단 — 그 밖에서는 CLOSE가 정상이다
  krClosedToday = status === 'OPEN' ? null : todayYmd();
}

// KST 기준 HHMM (0930 = 9시 30분)
function kstHm(now = Date.now()) {
  const k = kstD(now);
  return k.getUTCHours() * 100 + k.getUTCMinutes();
}

function krSession(now = Date.now()) { // now는 검사용 주입구 — 평소엔 시계
  // ponytail: KST 시계 기준 고정 창(NXT 프리 08:00~08:50, KRX 본장 09:00~15:30, 시간외 15:40~20:00).
  // 시간외 시작은 15:30이 아니라 15:40이다 — NXT는 15:30부터 호가만 받고 체결은 15:40부터,
  // KRX 애프터마켓은 16:00부터다. 15:30~15:40을 시간외로 부르면 아직 아무 체결도 없는데
  // '애프터마켓 진행 중'으로 보인다(사용자 지적 2026-09-23 15:33).
  const kst = kstD(now);
  if (kst.getUTCDay() === 0 || kst.getUTCDay() === 6) return '휴장';
  if (krClosedToday === todayYmd()) return '휴장'; // 평일인데 장이 안 열렸다 = 공휴일
  const hm = kst.getUTCHours() * 100 + kst.getUTCMinutes();
  if (hm >= 800 && hm < 850) return 'NXT프리';
  if (hm >= 850 && hm < 900) return '장전'; // 프리 종료~개장. 오늘 첫 체결이 아직 없다
  if (hm >= 900 && hm < 1530) return '본장';
  if (hm >= 1540 && hm < 2000) return 'NXT애프터';
  // '휴장'은 장이 실제로 안 열리는 날(주말·공휴일)에만 쓴다 — 세션 창 밖은 장이 끝난 것이다.
  // 애프터 마감 후 밤새 '한국장 휴장'으로 보이던 문제(사용자 지적).
  return '장마감';
}
// 개장 전 구간(08:00~09:00) — 오늘 첫 체결 전이라 등락의 기준이 아직 없다
const KR_PREOPEN = ['NXT프리', '장전'];

// ---------- '어제 대비'의 기준 ----------
// 기준은 언제나 '가장 최근 확정 종가'다. 오늘 장이 끝났으면 오늘 종가, 그 밖에는 직전 거래일 종가.
// 라벨은 그 종가가 언제 것인지로 정한다 — 같은 값에 '어제보다'라고 붙이면 시점마다 말이 어긋난다.
//   · 오늘 마감 후 자정까지 → 오늘 종가보다 (그 뒤 장외 변동)
//   · 자정 넘어 다음 마감 전 → 어제보다 / 금요일보다(토·일·월) / 직전 거래일보다(연휴 뒤)
// 경계는 15:40 — 시간외 체결이 시작되는 때다(krSession). 정규장 종가는 15:30 종가단일가 분봉에서 바로 받으므로
// (regCloseOf) 그때부터 '오늘 종가'가 확정된 기준이다. 예전엔 16:00이라 마감 뒤 20분 동안 평가금액 변동이
// 여전히 '어제보다'로 나왔다(사용자 지적 2026-10-20).
const DAY_OPEN_HM = 900, DAY_REF_HM = 1540;
// 어느 필드가 '가장 최근 확정 종가'인지는 시각이 아니라 '장이 열려 있는가'로 갈린다.
// 네이버의 '전일 종가'(prev)는 자정이 지나도 한동안 그 전날을 가리킨다 — 프리장 무렵에야 넘어간다
// (실측 2026-08-13 00:04 ACE…레버리지: 전일 종가가 46,880원(8/11)으로 나와 기준이 하루 어긋났고,
//  08:31에는 45,335원(8/12)으로 정상이었다). 장이 닫혀 있는 동안에는 정규장 종가(reg) 자체가
//  곧 '가장 최근 확정 종가'라, 그것을 쓰면 네이버가 날짜를 넘기는 시점과 무관해진다.
function dayRef(now = Date.now()) {
  const biz = krSession(now) !== '휴장'; // 주말·공휴일은 krSession이 휴장을 준다
  const hm = kstHm(now);
  const trading = biz && hm >= DAY_OPEN_HM && hm < DAY_REF_HM; // 장이 열려 있고 종가는 아직 확정 전
  // 장중에만 prev(직전 거래일 종가)를 쓴다 — 그때는 reg가 '진행 중인 오늘 값'이다
  if (!trading) {
    if (biz && hm >= DAY_REF_HM) return { useReg: true, label: '오늘 종가보다' };
  } else {
    return { useReg: false, label: dayPrevLabel(now) };
  }
  return { useReg: true, label: dayPrevLabel(now) };
}
// 직전 거래일이 언제인지로 이름을 정한다(어제 / 금요일 / 그 밖)
function dayPrevLabel(now) {
  const t = ymd8(kstD(now)), p = bizStep(t, -1);
  if (utcOf(p).getUTCDay() === 5) return '금요일보다'; // 토·일·월은 모두 금요일이 기준
  return utcOf(t) - utcOf(p) === 86400e3 ? '어제보다' : '직전 거래일보다';
}
// 장외 굴림에서 현물 바스켓을 야간선물보다 먼저 볼 때 — 프리마켓에는 현물이 다시 거래되고
// 야간선물은 06:00에 멈춰 있다. 그 밖(저녁~새벽)에는 선물이 최신이라 순서가 반대다.
const spotFirst = (s = krSession()) => KR_PREOPEN.includes(s);

// 미국주식 주간거래(Blue Ocean): 야후에 없음 → 토스 시세로 보완
function usDaySession() { // KST 09:00~17:00 평일 = 미국 주간거래 시간대
  const kst = kstD();
  if (kst.getUTCDay() === 0 || kst.getUTCDay() === 6) return false;
  const hm = kst.getUTCHours() * 100 + kst.getUTCMinutes();
  return hm >= 900 && hm < 1700;
}

async function tossCodeOf(symbol) {
  return cached(`tosscode:${symbol}`, 86400e3, async () => {
    const res = await fetchOrThrow('https://wts-info-api.tossinvest.com/api/v3/search-all/wts-auto-complete', {
      method: 'POST',
      headers: { 'User-Agent': 'Mozilla/5.0', 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: symbol, sections: [{ type: 'PRODUCT' }] }),
    });
    if (!res.ok) return null;
    const d = await res.json();
    const items = d.result?.find(s => s.type === 'PRODUCT')?.data?.items || [];
    return items.find(i => i.symbol === symbol && /^US|^AMX|^NAS|^NYS/.test(i.productCode))?.productCode || null;
  });
}

async function tossPrices(codes) {
  const d = await getJson(`https://wts-info-api.tossinvest.com/api/v2/stock-prices?codes=${codes.join(',')}`);
  return Object.fromEntries(d.result.prices.map(p => [p.code, p]));
}

const num = v => parseFloat(String(v ?? '0').replace(/,/g, ''));

// ETF 자체 시장가. 시간외(NXT/단일가)가 열려 있으면 그 가격을 쓴다 —
// 구성종목을 시간외로 평가하면서 시장가만 정규장 종가로 두면 괴리율이 부풀려진다.
function marketPx(basic, sess = krSession()) {
  const om = basic.overMarketPriceInfo;
  const live = om && om.overMarketStatus === 'OPEN' && num(om.overPrice) > 0;
  const price = live ? num(om.overPrice) : num(basic.closePrice);
  // 개장 전(08:00~09:00)엔 네이버가 이미 오늘로 넘어가 등락이 0으로 굳어 있다 — 아직 체결이 없어서다.
  // '변동 0%'로 보여주면 안 움직였다는 뜻이 되므로 표시하지 않는다(사용자 지적).
  const noTrade = !live && KR_PREOPEN.includes(sess);
  const changePct = noTrade ? null : live ? num(om.fluctuationsRatio) : num(basic.fluctuationsRatio);
  const raw = live ? om.compareToPreviousClosePrice : basic.compareToPreviousClosePrice;
  return {
    price, changePct, over: !!live,
    // 등락액 — 네이버가 주는 값을 우선, 없으면 등락률에서 되구함
    change: noTrade ? null : raw != null ? num(raw) : (price && changePct != null ? price - price / (1 + changePct / 100) : null),
  };
}

// 키가 있으면 ETF 시장가도 한국투자증권 시세로 바꾼다(정규장, 마감 뒤 자정까지) — 구성종목은 3초마다 새 값인데
// ETF 가격만 네이버 30초 캐시에 묶여 있으면 괴리율이 그 사이 엉뚱하게 출렁인다. 실패하면 네이버 값 그대로.
async function marketPxLive(basic, code) {
  const mp = marketPx(basic);
  const reg = krSession() === '본장';
  if (!kis || !(reg || needRegFix()) || (reg && mp.over)) return mp;
  const q = (await krQuotes([code]).catch(() => ({})))[code];
  if (!(q?.last > 0 && q.prevClose > 0)) return mp;
  return { ...mp, price: q.last, change: q.last - q.prevClose, changePct: (q.last / q.prevClose - 1) * 100 };
}

// 괴리율의 기준: 본장 중엔 '현재가 vs 실시간 추정 iNAV'. 장 마감 후엔 '종가 vs 기준 NAV' —
// 둘 다 15:30 시점 값이라 같은 시점끼리의 비교가 된다(표준 공시 괴리율과 동일).
// 마감 후에도 움직이는 iNAV 대비로 재면 시점이 어긋나 밤새 값이 떠다니고 '종가 대비'와 중복된다.
function premiumOf(basic, mp, inav, inavRegular, navRef) {
  if (krSession() === '본장') {
    return {
      pct: mp.price ? (mp.price / (mp.over ? inav : inavRegular) - 1) * 100 : null,
      basis: mp.over ? 'now' : 'regular',
    };
  }
  const close = etfCloseOf(basic);
  return { pct: close && navRef ? (close / navRef - 1) * 100 : null, basis: 'close' };
}

// ETF의 최근 확정 종가 — "종가 대비" 표시 기준. 본장 중엔 오늘 종가가 아직 없으므로 전일 종가
// (naver closePrice가 본장 중엔 현재가라 등락분을 빼서 되구함), 그 외엔 최근 영업일 종가.
function etfCloseOf(basic) {
  const c = num(basic.closePrice);
  if (krSession() !== '본장') return c; // 마감 후 closePrice는 당일 종가로 고정 — 그대로 쓴다
  // 본장 중 closePrice는 현재가 — 등락률로 전일 종가를 되구한다
  const r = num(basic.fluctuationsRatio);
  return r != null ? c / (1 + r / 100) : c;
}

// 한국주식 시세. 정규장 중엔 토스 배치 1회, 정규장 외엔 네이버 개별 조회로 시간외(NXT/단일가) 가격까지.
// 토스·야후는 국내 정규장 종가만 주므로 시간외 반영에는 네이버 overMarketPriceInfo가 필요하다.
// 네이버 basic 응답에서 지금이 어느 세션인지 가린다.
// ⚠ KRX 애프터마켓(2026-09-14 도입)은 marketStatus를 OPEN으로 둔 채 돌아간다. 그것만 보고
// '본장'이라 하면 16시에도 정규장 종가 대비 변동(sessPct)이 계산되지 않아 마감 후 움직임을 볼 수
// 없다(사용자 지적). 다행히 closePrice는 정규장 종가로 고정되고 애프터 체결가는
// overMarketPriceInfo로 따로 오며, 어느 세션인지는 marketSessionType이 알려준다
// (실측 2026-09-14 16:37 삼성전자: marketStatus=OPEN, marketSessionType='afterMarket',
//  closePrice=249,000, overPrice=248,500).
// marketSessionType이 없던 시절(NXT 시간외)에는 marketStatus가 CLOSE였으므로 종전대로 동작한다.
// ⚠ 네이버 basic의 closePrice는 '정규장 종가'가 아니라 현재가다 — 애프터 체결이 나오면 그 값을
// 따라간다(실측 2026-09-15 18:25~18:26 한화에어로스페이스: 1,057,000 → 1,058,000으로 1분 만에
// 갱신). 그대로 쓰면 정규장 종가와 현재가가 같아져 '마감 후 변동'이 0%로 굳는다(사용자 지적).
// 오늘 정규장 종가를 주는 공개 API는 없지만(integration·토스 모두 전일 종가만 준다) 분봉에는
// 남아 있다 — 15:30 봉이 종가단일가 체결분이다(삼성전자 15:30봉 248,500 · 거래량 959,459).
// 그 한 봉만 범위 지정해 받으므로 종목당 200바이트면 되고, 하루 고정값이라 길게 캐시한다.
// 분봉 응답은 JSON이 아니라 JS 배열 리터럴이다: ["202609151530", 시가, 고가, 저가, 종가, 거래량, 외인]
// (거래가 없던 분은 시·고·저가 null로 온다). 15:30을 넘는 봉은 NXT 애프터라 정규장 종가가 아니다.
function parseMinClose(txt) {
  const bars = [...txt.matchAll(/\["(\d{12})"\s*,\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*(\d+)/g)]
    .map(m => ({ t: +m[1].slice(8, 12), px: +m[2] }))
    .filter(x => x.t <= 1530 && x.px > 0);
  return bars.length ? bars[bars.length - 1].px : null;
}
const regCloseOf = (code, ymd) => cached(`regfix:${code}:${ymd}`, 20 * 3600e3, async () => {
  const res = await fetchOrThrow('https://api.finance.naver.com/siseJson.naver'
    + `?symbol=${code}&requestType=1&startTime=${ymd}1525&endTime=${ymd}1535&timeframe=minute`,
    { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`${res.status} 분봉`);
  const px = parseMinClose(await res.text());
  if (!px) throw new Error('15:30 봉 없음');
  return px;
});
// 분봉 보충이 필요한 때 — 당일 정규장이 끝난 뒤 자정 전까지. 자정을 넘기면 그날 봉이 없다.
const needRegFix = (now = Date.now()) => krSession(now) !== '휴장' && kstHm(now) >= 1530;

// ⚠ 거래소 응답만 믿으면 안 된다. 한국 정규장은 15:30에 끝나는데, 15:40~16:00은 NXT만 체결되는
// 구간이라(NXT 애프터 15:30~20:00 · 체결 15:40~, KRX 애프터마켓 16:00~20:00) 네이버가 아직
// marketStatus=OPEN·regularMarket을 준다. 그대로 믿으면 그 20분 동안 '장중'으로 굳어
// 정규장 마감가와 그 뒤 변동이 분리되지 않는다(사용자 지적 2026-09-15).
// 그래서 우리 시계(krSession)로 정규장 여부를 먼저 가르고, 세부 세션만 거래소 응답에서 읽는다.
const omOffHours = om => !!(om && om.tradingSessionType && om.tradingSessionType !== 'REGULAR_MARKET');
function quoteSession(d, live, nowSess = krSession()) {
  const regularNow = nowSess === '본장';
  const offRegular = !regularNow || d.marketStatus !== 'OPEN'
    || (d.marketSessionType && d.marketSessionType !== 'regularMarket');
  if (live && offRegular) {
    // '시간외'라고만 쓰면 KRX 시간외단일가와 헷갈린다 — 정규장 전=프리, 후=애프터로 구분
    return d.overMarketPriceInfo?.tradingSessionType === 'PRE_MARKET' ? '프리' : '애프터';
  }
  if (regularNow && d.marketStatus === 'OPEN') return '본장';
  // 체결 정보가 아직 없어도 세션 자체는 열려 있다 — 그래야 '아직 안 움직였다'를 0.00%로 보여준다
  if (nowSess === 'NXT애프터') return '애프터';
  return '장마감';
}

async function krQuotes(codes) {
  // 한국투자증권으로 받는 구간(정규장, 마감 뒤 자정까지)만 짧게 쥔다 — 네이버로 받는 경우의 주기는 그대로 둔다
  const fast = kis && (krSession() === '본장' || needRegFix());
  return cached(`kr:${codes.join(',')}`, fast ? KIS_QUOTE_TTL : QUOTE_TTL, () => krQuotesRaw(codes));
}
// 토스 묶음 조회가 막혀 있는지 — 막혀 있으면 정규장 국내 시세가 네이버 개별 조회로 가므로 추적 상한을 낮춘다
let tossDownAt = 0;
async function krQuotesRaw(codes) {
  const out = {};
  const tossBatch = async () => {
    const d = await getJson(`https://wts-info-api.tossinvest.com/api/v2/stock-prices?codes=${codes.map(c => 'A' + c).join(',')}`);
    for (const p of d.result.prices) {
      const c = p.code.slice(1);
      if (out[c]) continue;
      // 토스의 close도 현재가라 마감 뒤에는 정규장 종가가 아니다 — 네이버와 같이 분봉으로 보충한다
      const sess = krSession() === '본장' ? '본장' : '장마감';
      const regFix = sess !== '본장' && needRegFix() ? await regCloseOf(c, todayYmd()).catch(() => null) : null;
      out[c] = { last: p.close, prevClose: p.base, regClose: regFix || p.close, session: sess };
    }
  };

  // 정규장이 끝난 뒤 자정까지 — 통합(KRX+NXT) 최근 체결가와 전일 종가를 30종목씩 묶어 받는다.
  // 정규장 종가(15:30 봉)는 종목마다 하루 한 번만 받으면 되므로 아래 분봉 경로(regCloseOf)를 그대로 쓴다.
  // 세션 이름은 네이버 경로(quoteSession)와 같은 규칙이다 — 15:40~20:00 애프터, 그 밖은 장마감.
  if (kis && needRegFix()) {
    try {
      const k = await kisKrQuotes(codes, 'UN');
      const sess = krSession() === 'NXT애프터' ? '애프터' : '장마감';
      await Promise.all(Object.keys(k).map(async c => {
        const reg = await regCloseOf(c, todayYmd()).catch(() => null);
        if (reg) out[c] = { last: k[c].last, prevClose: k[c].prevClose, regClose: reg, session: sess };
      }));
    } catch (e) { kisLast = { ok: false, error: e.message, at: Date.now() }; }
    if (codes.every(c => out[c])) return out;
  }
  if (krSession() === '본장') {
    if (kis) {
      try { Object.assign(out, await kisKrQuotes(codes)); } catch (e) { kisLast = { ok: false, error: e.message, at: Date.now() }; }
      if (codes.every(c => out[c])) return out;
    }
    try { await tossBatch(); return out; } catch (e) { tossDownAt = Date.now(); /* 네이버로 폴백 */ }
  }

  // 이미 받은 종목(한국투자증권)은 다시 부르지 않는다
  await Promise.all(codes.filter(c => !out[c]).map(async c => {
    try {
      const d = await getJson(`https://m.stock.naver.com/api/stock/${c}/basic`);
      const reg = num(d.closePrice);
      const prev = reg - num(d.compareToPreviousClosePrice);
      const om = d.overMarketPriceInfo;
      // ⚠ overMarketPriceInfo가 있다고 시간외 시세인 게 아니다 — 정규장 중에도 남아 있고,
      // 그때는 tradingSessionType이 REGULAR_MARKET이다(실측 2026-09-23 15:34 삼성전자:
      // 종가 285,500인데 overPrice에 15:20자 284,500이 남아 있었다). 그대로 집으면 장이 끝나자마자
      // 있지도 않은 '시간외 -0.35%'가 찍힌다(사용자 지적).
      const omOff = omOffHours(om);
      const live = omOff && om.overMarketStatus === 'OPEN' && num(om.overPrice) > 0;
      const sess = quoteSession(d, live);
      // 장 마감 뒤에는 closePrice가 애프터를 따라가므로 분봉에서 정규장 종가를 가져온다.
      // 실패하면 종전 값을 쓴다(그 경우 마감 후 변동이 0으로 보일 뿐, 나빠지지는 않는다).
      const regFix = sess !== '본장' && needRegFix()
        ? await regCloseOf(c, todayYmd()).catch(() => null) : null;
      // 시간외 세션이 끝난 뒤에도 그 마감가가 최신 체결가 — 정규장 종가로 되돌리면
      // 애프터장 마감 후 다음 장까지 모든 변동이 0%로 굳는다(사용자 지적).
      // 정규장 중에 남아 있는 전일 시간외 값을 잘못 집지 않도록 '장마감'일 때만 쓴다.
      const overLast = sess === '장마감' && omOff && num(om.overPrice) > 0 ? num(om.overPrice) : null;
      out[c] = {
        last: live ? num(om.overPrice) : (overLast ?? reg),
        prevClose: prev, regClose: regFix || reg,
        session: sess,
      };
    } catch (e) { /* 개별 실패는 아래 토스로 보충 */ }
  }));
  if (codes.some(c => !out[c])) { try { await tossBatch(); } catch (e) {} }
  return out;
}

// ---------- 기준 NAV 시점 검증 ----------
// 네이버 nav 필드는 다음 영업일 개장 무렵에야 갱신된다. PDF는 새벽에 이미 새 날짜로 바뀌므로
// 장 마감 후~다음 개장 전에는 nav가 PDF보다 하루 늦어 iNAV가 2%대로 과대·과소평가된다(실측).
// navPerformanceReferenceDate로는 구분되지 않으므로(갱신 전후 동일), PDF 총합으로 판별한다:
//   설정단위(CU 좌수) = PDF평가총합 ÷ (기준NAV × (1 − 현금비중)) — 라운드 숫자여야 정상.
const CU_ROUND = [1e3, 2e3, 2.5e3, 5e3, 1e4, 2e4, 2.5e4, 3e4, 4e4, 5e4, 1e5, 2e5, 2.5e5, 5e5, 1e6];

// PDF가 순자산의 몇 %를 담고 있는지. CU 역산(= PDF총액 ÷ (기준NAV × share))의 분모다.
// 채권혼합형은 채권 레그에 티커가 없어 PDF에서 빠지고 주식분만 남는다(실측 1Q 코스닥150채권혼합50: 54.4%
// = 자산구성의 주식 비중과 정확히 일치). 여기에 (1 − 현금비중)=0.963을 쓰면 분모가 1.8배 커져
// CU 역산이 어긋나고, 그 뒤의 NAV 복구·검증이 전부 엉뚱한 값을 만든다.
// 비중 합이 없거나 이상하면 기존 방식으로 물러난다.
function pdfShare(pdfList, analysis) {
  const wgSum = pdfList.reduce((s, r) => s + (r.wg || 0), 0) / 100;
  if (wgSum > 0.2 && wgSum < 1.05) return wgSum;
  return 1 - (analysis.assetPortfolioList?.find(a => a.detailTypeCode === 'CASH')?.weight || 0) / 100;
}

// PDF 구성이 지난번과 달라졌는지 — 리밸런싱(편입·편출) 감지용.
// 리밸런싱 당일 아침에는 PDF가 새 구성인데 기준 NAV는 아직 전날(옛 구성)이라, 새로 편입된 종목의
// 기준 평가액과 기준 NAV의 시점이 어긋나 그 종목에서만 큰 오차가 난다.
// 실측 2026-08-06 ACE 미국빅테크TOP7 Plus(스페이스X 편입·넷플릭스 편출): 스페이스X 추적변동 -11.6%
// (다른 종목은 -1% 근처) → 기준 NAV가 08-06으로 갱신되자 +0.5%로 정상화.
// 편입가를 알 방법이 없어 보정은 못 하고, 그런 날이라는 것만 알린다.
function notePdfSet(stockCode, pdf) {
  if (pdf.partial || !Array.isArray(pdf.list) || !pdf.stdDt) return null; // 상위10 추정은 구성이 원래 다르다
  const codes = pdf.list.map(r => String(r.jm || '')).filter(Boolean).sort();
  if (codes.length < 3) return null;
  const key = `pdfset:${stockCode}`;
  const prev = cache.get(key)?.data;
  const cur = { d: String(pdf.stdDt), codes };
  if (!prev || prev.d !== cur.d) {
    cache.set(key, { ts: Date.now(), ttl: 30 * 86400e3, data: cur });
    saveCache();
  }
  if (!prev || prev.d === cur.d) return null; // 처음 보는 종목이거나 같은 날짜 PDF면 비교 대상이 없다
  const added = codes.filter(c => !prev.codes.includes(c));
  const removed = prev.codes.filter(c => !codes.includes(c));
  if (!added.length && !removed.length) return null;
  const nameOf = c => pdf.list.find(r => String(r.jm) === c)?.name || c;
  return { added: added.map(nameOf), removed, from: prev.d, to: cur.d };
}

function resolveNavRef(analysis, pdfList, extraNavs, cashAm) {
  const nav = analysis.nav;
  const listed = pdfList.reduce((s, r) => s + (r.valAm || 0), 0);
  if (!nav || !listed) return { navRef: nav, adjusted: false };
  // 국내 선물(ISIN KR4…, 이름에 '선물')의 평가금액은 순자산이 아니라 계약 명목금액이다. 그대로 더하면 'PDF 총액 = 기준NAV × CU'가
  // 깨져 공식 NAV를 엉뚱하게 '복구'한다(실측 2026-10-12 KODEX 삼성전자채권혼합 448330: 선물 명목 1.14억이 더해져
  // 기준 NAV를 17,485.04에서 18,166으로 바꿔 괴리율 -3.65%). 명목을 빼고 현금을 더하면 정확히 17,485.04 × 10만 주다.
  // 그래서 현금을 알 때는 명목을 빼고 재고, 모를 때는 검사할 수 없으니 공식 NAV를 손대지 않는다.
  // 옵션은 다르다 — 평가액이 프리미엄(실제 가치)이라 순자산에 들어가는 게 맞다. 옵션까지 막으면 커버드콜 ETF는
  // 묵은 NAV 검사를 통째로 건너뛴다(실측 2026-11-09 08:47 KIWOOM 코스닥150커버드콜액티브: 평가액 -8원짜리 콜옵션
  // 하나 때문에 묵은 6,272.11을 그대로 써 괴리율 -4.66%. 검사했으면 굴린 값 5,942가 CU 50,000에 0.012%로 맞는다).
  const deriv = pdfList.reduce((s, r) => s + (/^KR4/.test(r.jm || '') && /선물/.test(r.name || '') ? r.valAm || 0 : 0), 0);
  const d1 = analysis.navPerformanceList?.find(x => x.periodTypeCode === 'D1')?.value;
  // 목록이 현금 말고 전부를 담고 어댑터가 현금 합계를 알려 주면 '목록 + 현금 = 기준NAV × CU'가 정확히 선다.
  // 현금을 빼고 비중 합(share)으로 나누면 현금 비중만큼 기울어 하루 묵은 NAV가 검사를 통과한다
  // (실측 2026-10-13 08:55 KODEX 전고체배터리ESS TOP2플러스: 현금 -760만(-1.7%). 빼고 재면 묵은 9,268.32가
  //  오차 0.45%로 통과해 괴리율 -2.03%. 더하면 묵은 값은 2.1% 어긋나고 맞는 값 9,074는 CU 50,000에 딱 맞는다).
  // 그 밖의 경우(현금을 모르거나 목록이 일부만 담는 채권혼합 등)는 종전처럼 비중 합으로 나눈다.
  const pShare = pdfShare(pdfList, analysis);
  const withCash = Number.isFinite(cashAm) && pShare > 0.98;
  if (deriv && !withCash) return { navRef: nav, adjusted: false };
  const total = withCash ? listed - deriv + cashAm : listed;
  const share = withCash ? 1 : pShare;

  // 후보를 CU 역산 오차로 채점: ① nav 그대로 ② 전영업일 수익률로 하루 굴린 값(지연 가설) ③ 호출측이 준 최신 후보
  const cands = [{ nav, adjusted: false }];
  if (typeof d1 === 'number') cands.push({ nav: nav * (1 + d1 / 100), adjusted: true });
  for (const n of extraNavs || []) if (n > 0) cands.push({ nav: n, adjusted: true, fresh: true });
  let best = null;
  for (const c of cands) {
    const cuEst = total / (c.nav * share);
    const cu = CU_ROUND.reduce((b, x) => Math.abs(x / cuEst - 1) < Math.abs(b / cuEst - 1) ? x : b);
    c.cu = cu; c.off = Math.abs(cu / cuEst - 1); c.cuEst = cuEst;
    if (!best || c.off < best.off) best = c;
  }
  // 조정 없는 후보가 이미 허용 오차 안이면 그걸 쓴다 — 공식 NAV를 덮어쓰는 건 위험한 쪽이라
  // '조금 더 잘 맞는다'는 이유만으로 하지 않는다. CU 검사의 분해능은 share(비중 합, 소수 2자리 반올림)
  // 오차에 묶여 ±0.4%쯤이라 1%대 차이를 가리지 못한다.
  // 실측 1Q 코스닥150채권혼합50: nav 그대로 off 1.42% / D1 굴림 off 0.36% → D1이 이겼지만
  // 공식 iNAV와 맞는 쪽은 nav 그대로였다(7,858 vs 7,998).
  // 다만 다른 후보가 라운드 설정단위에 '사실상 정확히' 떨어지면 그건 우연이 아니다 — PDF 총액은
  // 곧 기준NAV × CU이기 때문이다(실측 2026-09-17 09:00 KODEX 방산TOP10: 네이버 nav가 아직 전날
  // 값 9,938.84였는데 그대로는 CU 98,742(오차 1.27%), 전영업일 굴림 9,813.86은 정확히 100,000.
  // 허용 오차 1.5% 안이라 그대로 통과해 iNAV가 하루치만큼 부풀었다 — 2배 상품에서는 +2.5%).
  // 어느 쪽도 정확히 떨어지지 않으면(share 반올림 오차로 흔히 그렇다) 종전대로 공식 nav를 지킨다.
  const exact = c => c.off <= 0.001;
  if (cands[0].off <= 0.015 && !(exact(best) && !exact(cands[0]))) best = cands[0];
  // 어느 후보도 라운드 설정단위에 안 맞으면(목록에 없는 CU) 손대지 않는다 — 오탐 방지
  if (best.off > 0.015) {
    // 단, 어긋남이 작으면(6% 이내) PDF 총액에서 NAV를 되구한다 — CU가 라운드라는 사실이 근거.
    // naver nav가 아침 갱신 중 엉뚱한 값을 줄 때의 복구(실측: KODEX 200 105,157 vs 실제 ~99,977).
    // 6% 제한은 CU 격자 간격(20~25%)의 절반보다 훨씬 작아 잘못된 칸을 잡을 위험이 없다.
    if (best.off <= 0.06) {
      return { navRef: total / (best.cu * share), cuShares: best.cu, cuEst: best.cu, adjusted: true, staleNav: nav };
    }
    return { navRef: nav, adjusted: false, cuEst: best.cuEst };
  }
  return {
    navRef: best.nav, cuShares: best.cu, cuEst: best.cuEst, adjusted: best.adjusted, fresh: best.fresh,
    staleNav: best.adjusted ? nav : undefined,
  };
}

// integration API — 공식 iNAV·거래량이 여기 있다. 한 요청 안에서 여러 경로가 찾으므로 캐시 키를 공유한다.
// 키가 있으면 ETF 현재가(FHPST02400000)의 nav·acml_vol을 같은 모양으로 바꿔 쓴다(값 일치 확인 2026-11-26).
const naverIg = stockCode => getJson(`https://m.stock.naver.com/api/stock/${stockCode}/integration`);
const integrationOf = stockCode => cached(`ig:${stockCode}`, kis ? KIS_QUOTE_TTL : 300e3,
  () => kis ? kisEtfAsIg(stockCode).catch(() => naverIg(stockCode)) : naverIg(stockCode));
const igVal = (ig, code) => ig?.totalInfos?.find(t => t.code === code)?.value ?? null;
// 숫자 항목('9,813.86' 같은 문자열) — 없거나 숫자가 아니면 0
const igNum = (ig, code) => parseFloat(String(igVal(ig, code) ?? '').replace(/,/g, '')) || 0;
// 거래량 — 화면 표시용. 위 캐시를 그대로 쓰므로 대부분의 경로에서 추가 호출이 없다.
const volumeOf = async stockCode =>
  igVal(await integrationOf(stockCode).catch(() => null), 'accumulatedTradingVolume');

// 어떤 방법으로도 바스켓 추적이 불가할 때: 추정을 포기하고 KRX 공식 iNAV만 표시
async function officialOnly(stockCode, analysis, basic, reason) {
  const ig = await integrationOf(stockCode);
  const official = igNum(ig, 'nav');
  if (!official) throw new Error(reason);
  const mp = await marketPxLive(basic, stockCode), marketPrice = mp.price;
  return {
    etfName: basic.stockName, code: stockCode,
    issuer: analysis.issuerName, baseIndex: analysis.etfBaseIndex,
    navRef: analysis.nav, navRefDate: analysis.navPerformanceReferenceDate,
    inav: official, officialINav: official, isOfficial: true,
    marketPrice, marketChangePct: mp.changePct, marketChange: mp.change, marketOver: mp.over,
    premiumPct: premiumOf(basic, mp, official, official, official).pct,
    premiumBasis: premiumOf(basic, mp, official, official, official).basis,
    inavRegular: official, sessContrib: 0,
    etfClose: etfCloseOf(basic), vsClosePct: etfCloseOf(basic) ? (official / etfCloseOf(basic) - 1) * 100 : null,
    inavChangePct: analysis.nav ? (official / analysis.nav - 1) * 100 : 0,
    domContrib: 0, frnContrib: 0, fxContrib: 0,
    up: 0, down: 0, coveragePct: 0, sumWg: 100,
    krSession: krSession(), fx: {},
    returns: analysis.returnPerformanceList, aum: analysis.totalNav, fee: analysis.totalFee,
    volume: igVal(ig, 'accumulatedTradingVolume'),
    // reason은 '첫 시도가 왜 실패했는지'다. 여기까지 왔다는 건 대체 경로(다른 제공처·같은 상품의
    // 타 운용사 ETF·상위10)도 모두 실패했다는 뜻이라 그렇게 적는다 — '폴백 사용'으로 끝내면
    // 대체 자료로 계산한 것처럼 읽힌다(실제로는 계산을 포기하고 공식값만 보여주는 상태).
    note: `구성종목을 실시간 추적할 수 없어 KRX 공식 iNAV를 그대로 표시합니다 — ${reason}.`
      + ' 일시적인 경우가 많아 다음 갱신 때 자동으로 다시 시도합니다. 구성종목에 종목코드가 없는 채권형·합성형은 계속 공식값만 표시됩니다.',
    rows: [], moreCount: 0, pdfDate: '-',
    asOf: new Date().toISOString(),
  };
}

// ---------- 국내지수 선물형 레버리지·인버스 ----------
// 코스피200/코스닥150 선물 실시간 시세는 공개 소스가 없다(현물지수로 추정하면 1.9~3.2% 오차 — 실측).
// KRX 공식 iNAV는 본장 중 실시간 산출되므로 추정하지 않고 그 값을 쓴다. 현물지수 참고치는 병기.
// 네 번째 칸은 장외 세션을 굴릴 때 쓸 1배수 대표 ETF(이름으로 못 찾을 때의 폴백),
// 다섯 번째는 야간선물 심볼 — 이쪽이 있으면 선물 대 선물이라 베이시스가 상쇄돼 더 정확하다.
const DOM_INDEX = [
  [/코스피\s*200/, 'KPI200', '코스피 200', '069500', '^KS200'],   // KODEX 200
  [/코스닥\s*150/, null, '코스닥 150', '229200', '^KQ150'],        // KODEX 코스닥150 (네이버에 실시간 지수코드 없음 → 지수 참고치는 생략)
  [/코스피(?!\s*\d)/, 'KOSPI', '코스피', null, null],
  [/코스닥(?!\s*\d)/, 'KOSDAQ', '코스닥', null, null],
];

// 장외에 굴릴 기준이 될 1배수 ETF. 이름에서 배수를 떼어 찾으면 섹터까지 정확히 맞는다
// ('TIGER 200IT레버리지' → 'TIGER 200 IT'). 못 찾으면 지수 대표 ETF로 폴백하되,
// 기초지수가 그 대표 지수와 사실상 같을 때만 — '코스피 200 정보기술'에 코스피200 ETF를 붙이면 엉뚱한 값이 된다.
async function domBaseCode(nm, selfCode, idxNm, idxLabel, fallback) {
  const byName = await findBaseCode(nm, selfCode, idxNm).catch(() => null);
  if (byName) return byName;
  return fallback && domIndexSame(idxNm, idxLabel) ? fallback : null;
}

// 기초지수가 대표 지수와 사실상 같은가 — 섹터 지수('코스피 200 정보기술')에 코스피200 값을 붙이면 엉뚱해진다.
// idxKey는 영문 배수 표기만 걷어낸다(\b가 한글에 안 붙어 '레버리지지수'가 그대로 남는다) → 여기서 한 번 더 지운다.
const domIndexSame = (idxNm, idxLabel) => !idxKey(idxNm).replace(idxKey(idxLabel), '')
  .replace(/지수|선물|미결제|야간|총수익|초과|레버리지|인버스/g, '');

async function computeDomesticLev(stockCode, analysis, basic) {
  const nm = basic.stockName || '';
  const idxNm = analysis.etfBaseIndex || '';
  const hit = DOM_INDEX.find(([re]) => re.test(idxNm));
  if (!hit) return null;
  const lev = /인버스\s?-?2X/.test(nm + idxNm) ? -2 : /인버스/.test(nm) ? -1 : /레버리지/.test(nm) ? 2 : null;
  if (lev == null) return null;

  const [, idxCode, idxLabel, base1x, nightSym] = hit;
  const ig = await integrationOf(stockCode);
  const official = igNum(ig, 'nav');
  if (!official) return null;

  let idx = null;
  // 섹터 지수(코스피 200 정보기술 등)에는 코스피200 참고치를 붙이지 않는다 — 전혀 다른 값이다
  if (idxCode && domIndexSame(idxNm, idxLabel)) {
    try {
      const d = await naverIndex(idxCode, krSession() === '본장'); // 지수·환율 카드와 같은 캐시
      idx = { label: idxLabel, value: num(d.closePrice), changePct: num(d.fluctuationsRatio),
        live: d.marketStatus === 'OPEN' };
    } catch (e) { /* 지수 참고치 실패는 무시 */ }
  }

  const navRef = analysis.nav;
  const spotEst = idx ? navRef * (1 + lev * idx.changePct / 100) : null;
  const mp = await marketPxLive(basic, stockCode), marketPrice = mp.price;

  // KRX 공식 iNAV는 정규장 마감(15:30)으로 산출이 끝난다. 그대로 두면 1배수가 애프터에 2% 내려가 있어도
  // 레버리지는 마감값에 머물러 '종가 대비'가 4%씩 어긋난다
  // (실측 2026-08-05 18:25 TIGER 200IT레버리지 종가 대비 +0.33% — 기초 1배수 -2.23%p로 보면 실제는 -4%대).
  // 그래서 장외에는 같은 지수 1배수 ETF의 정규장 이후 변동에 배수를 적용해 굴린다.
  // 선물 베이시스의 장외 변화는 잡지 못하지만, 굴리지 않는 것보다 오차가 훨씬 작다.
  let inav = official, sessContrib = 0, rolled = null;
  if (krSession() !== '본장') {
    // ① 야간선물 — 이 상품 자체가 선물 기반이라 베이시스가 상쇄된다.
    //    섹터 지수에는 해당 야간선물이 없으므로 지수가 대표 지수와 같을 때만.
    const nq = nightSym && domIndexSame(idxNm, idxLabel) ? (await nightFutures())[nightSym] : null;
    const byNight = () => (nightUsable(nq) && Math.abs(nq.chgPct) >= 0.01)
      ? { name: idxLabel + ' 야간선물', pct: nq.chgPct, night: true } : null;
    // ② 같은 지수 1배수 ETF의 현물 바스켓 (선물 베이시스의 장외 변화는 못 잡는다)
    const bySpot = async () => {
      const bc = await domBaseCode(nm, stockCode, idxNm, idxLabel, base1x);
      const base = bc ? await computeINav(bc, 1).catch(() => null) : null;
      const bs = base?.sessContrib;
      // 기초가 공식값뿐이거나 추적이 얕으면 굴리지 않는다 — 오차가 배수만큼 증폭된다
      return (base && !base.isOfficial && Number.isFinite(bs) && Math.abs(bs) >= 0.01 && base.coveragePct >= 50)
        ? { code: bc, name: base.etfName, pct: bs } : null;
    };
    // 순서는 세션이 정한다. 야간선물은 06:00에 끝나 그 값에 멈추는데, 프리마켓에는 현물이 다시
    // 거래되므로 그때는 현물 바스켓이 더 최신이다(실측 2026-08-12 08:24: 코스닥150레버리지가
    // 06:00 선물값에 멈춰 프리장 변동이 하나도 반영되지 않았다). 프리장에 체결이 없으면 선물로 돌아간다.
    rolled = spotFirst() ? (await bySpot()) || byNight() : byNight() || (await bySpot());
    if (rolled) {
      sessContrib = lev * rolled.pct;
      inav = official * (1 + sessContrib / 100);
    }
  }
  const etfClose = etfCloseOf(basic);
  const sgn = n => (n >= 0 ? '+' : '') + n.toFixed(2);

  return {
    etfName: basic.stockName, code: stockCode,
    issuer: analysis.issuerName, baseIndex: idxNm,
    navRef, navRefDate: analysis.navPerformanceReferenceDate,
    inav, officialINav: official, isOfficial: true, levRolled: rolled,
    marketPrice, marketChangePct: mp.changePct, marketChange: mp.change, marketOver: mp.over,
    // 장외 괴리율의 기준은 navRef가 아니라 '마감 공식 iNAV' — 기준 NAV는 전영업일 값이라
    // 종가와 하루 어긋난다(그대로 쓰면 괴리율이 +13%로 튄다, 실측)
    premiumPct: premiumOf(basic, mp, inav, official, official).pct,
    premiumBasis: premiumOf(basic, mp, inav, official, official).basis,
    inavRegular: official, sessContrib, // 공식 iNAV = 정규장 시점. 장외분은 위에서 굴린 만큼
    etfClose, vsClosePct: etfClose ? (inav / etfClose - 1) * 100 : null,
    inavChangePct: (inav / navRef - 1) * 100,
    domContrib: (inav / navRef - 1) * 100, frnContrib: 0, fxContrib: 0,
    up: 0, down: 0, coveragePct: 100, sumWg: 100,
    krSession: krSession(), fx: {},
    returns: analysis.returnPerformanceList,
    aum: analysis.totalNav, fee: analysis.totalFee,
    volume: igVal(ig, 'accumulatedTradingVolume'),
    index: idx, lev, spotEst,
    note: `국내 ${lev > 0 ? '레버리지' : '인버스'} ${lev}배 — 선물 기반이고 실시간 선물 시세는 공개 소스가 없어, 정규장 중에는 KRX 공식 iNAV를 그대로 표시합니다(본장 중 실시간 산출).`
      + (rolled ? ` 지금은 정규장이 끝나 공식 iNAV가 15:30에 멈춰 있으므로, ${rolled.night ? rolled.name : `같은 지수 1배수 ETF(${rolled.name})`}의 장외 변동 ${sgn(rolled.pct)}%를 ${lev}배로 환산해 굴린 값입니다(마감 공식값 ${official.toLocaleString('ko-KR', { maximumFractionDigits: official < 1000 ? 2 : 0 })}원 → ${sgn(sessContrib)}%).${rolled.night ? '' : ' 선물 베이시스의 장외 변화는 반영되지 않습니다.'}`
        : krSession() !== '본장' ? ' 정규장이 끝나 공식 iNAV는 15:30에 산출을 종료했고, 굴릴 기준이 될 1배수 ETF를 찾지 못해 그 시점 값에 멈춰 있습니다.' : '')
      + (idx ? ` 참고로 ${idx.label} ${idx.value.toLocaleString('ko-KR')}(${sgn(idx.changePct)}%)를 ${lev}배 단순환산하면 ${spotEst.toLocaleString('ko-KR', { maximumFractionDigits: spotEst < 1000 ? 2 : 0 })}원 — 마감 공식값과의 차이가 선물 베이시스입니다.` : '')
      + (idx && !idx.live ? ' 지수도 본장 마감으로 산출 종료.' : ''),
    rows: [], moreCount: 0, pdfDate: '-',
    asOf: new Date().toISOString(),
  };
}

// ---------- 메인 화면 지수·환율 ----------
// 국내 지수는 네이버, 나스닥 선물·달러원은 야후. '마감' 배지 기준이 둘로 갈린다 —
// 국내 지수는 정규장에만 움직이고(야간선물은 공개 시세가 없다), 선물·환율은 24시간 돌아가므로
// 주말·휴장에만 값이 멈춘다. 그래서 후자는 시각으로 정하지 않고 '시세가 멈췄는지'로 본다.
// 네이버 지수의 등락폭에는 부호가 이미 들어 있다(실측 "-187.08"). 여기에 code로 다시 부호를 씌우면
// 하락이 상승으로 뒤집힌다(실측 2026-08-06 09:30 코스피 -198 → +198). code는 값이 절댓값으로 올 때만
// 쓰는 보정으로 두고, 부호가 이미 있으면 그대로 둔다.
const navIdxChg = d => {
  const v = num(d.compareToPreviousClosePrice);
  return /^[45]$/.test(d.compareToPreviousPrice?.code || '') ? -Math.abs(v) : v;
};

// 코스피200·코스닥150 야간선물(KRX 야간시장, 대략 18:00~06:00).
// 지켜야 할 것 — ① 캐시를 줄이지 않는다 ② 실패도 캐시해서 막혔을 때 반복해 두드리지 않는다
// ③ 실패하면 조용히 지수+'마감'으로 되돌아간다(기능이 죽지 않는다) ④ 1순위가 답하면 2순위는 부르지 않는다
// 1순위는 가벼운 정적 JSON 두 개(합쳐 504B) — 세션 열림 여부와 정규장 종가를 함께 줘서
// '정규장 이후 변동'을 추정 없이 계산할 수 있다. 2순위는 형식만 다를 뿐 값은 같다.
const NIGHT_1 = 'https://moneyrecipe.blog/wp-content/uploads/data/kospi-night';
const NIGHT_2 = 'https://yasun.gg/api/prices';
const NIGHT_INS = [['latest_kospi', '^KS200'], ['latest_kosdaq', '^KQ150']];

// 야간선물만 25초를 지킨다 — 화면이 더 자주 물어도 이 캐시가 외부 호출을 25초에 한 번으로 묶는다
const NIGHT_TTL = 25e3;
// KRX 야간파생상품시장은 18:00~익일 06:00(호가 접수 17:50부터) — 그 밖의 시간에는 값이 움직이지 않으므로
// 새로 부르지 않고 캐시에 남은 마지막 값을 쓴다. 06:00~09:00에는 그 값을 '마감'으로 계속 보여주고,
// 09:00부터는 쓰지 않으므로 캐시가 비어 있어도 부르지 않는다.
const nightSessionNow = () => { const hm = kstHm(); return hm >= 1750 || hm < 600; };

// 야간선물 1분봉 기록 — 차트가 트레이딩뷰 선물 봉(20분 지연) 뒤를 이 기록으로 잇는다(nightChart).
// 1순위 출처는 지금 분의 봉(b: 시·고·저·종·거래량)을 함께 주므로 그대로 쓰고, 나머지는 받은 값으로 분봉을 만든다.
// 시세를 받을 때(카드 25초 · 차트 3초 주기, 캐시가 25초로 묶음)마다 쌓이므로 이 프로세스가 켜진 뒤부터만 있다.
const NIGHT_KEEP_MS = 40 * 60e3;
const nightBars = { '^KS200': new Map(), '^KQ150': new Map() };
function nightRecord(key, q, b, now = Date.now()) {
  const m = nightBars[key];
  if (!m || !q) return;
  if (b && b.x > 0 && b.c > 0) m.set(b.x, [b.x, b.o || b.c, b.h || b.c, b.l || b.c, b.c, b.v || 0]);
  else if (q.value > 0) {
    const t = Math.floor((q.ts || now) / 60e3) * 60e3, o = m.get(t), v = q.value;
    m.set(t, o ? [t, o[1], Math.max(o[2], v), Math.min(o[3], v), v, o[5]] : [t, v, v, v, v, 0]);
  }
  for (const t of m.keys()) if (now - t > NIGHT_KEEP_MS) m.delete(t);
}

async function nightFutures() {
  if (!nightSessionNow()) {
    const c = cache.get('night');
    if (c?.data) return c.data; // 만료 여부와 무관하게 마지막 값을 그대로
    if (kstHm() >= 900) return {};
  }
  return cached('night', kis ? KIS_QUOTE_TTL : NIGHT_TTL, async () => {
    if (kis) {
      try {
        const k = await kisIdxFut();
        if (k['^KS200'] && k['^KQ150']) { for (const key in k) nightRecord(key, k[key]); return k; }
      } catch (e) { /* 아래로 */ }
    }
    const out = {};
    let ok1 = false;
    try {
      await Promise.all(NIGHT_INS.map(async ([file, key]) => {
        const d = await getJson(`${NIGHT_1}/${file}.json`);
        ok1 = true;
        const c = d.p?.c, r = d.p?.r; // c=현재가, r=정규장 종가(변동의 기준)
        if (!(c > 0) || !(r > 0)) return;
        out[key] = {
          value: c, chg: c - r, chgPct: (c / r - 1) * 100,
          open: !!d.m?.o, // 세션이 닫혀도 마지막 값은 남긴다 — 새벽에는 그게 가장 최신이다
          // 갱신 시각은 타임존 없는 KST 문자열 — 서버가 UTC(GCP)면 그냥 파싱하면 9시간 어긋난다
          ts: Date.parse(String(d.m.u).replace(' ', 'T') + '+09:00'),
        };
        nightRecord(key, out[key], d.b);
      }));
    } catch (e) { /* 아래 폴백 */ }
    if (ok1) return out; // 1순위가 답했으면 '세션 없음'이라는 판단도 그대로 받는다
    try {
      const arr = await getJson(NIGHT_2);
      for (const [, key] of NIGHT_INS) {
        const r = Array.isArray(arr) ? arr.find(x => x.symbol === key) : null;
        // 이쪽은 세션 플래그가 없다 — 체결 시각이 최근이면 열린 것으로 본다
        if (r && r.price > 0) out[key] = { value: r.price, chg: r.change, chgPct: r.changePercent,
          ts: r.timestamp, open: Date.now() - r.timestamp < 6 * 60e3 };
        if (out[key]) nightRecord(key, out[key]);
      }
    } catch (e) { /* 둘 다 막히면 지수+'마감'으로 돌아간다 */ }
    return out;
  });
}
// 야간선물 등락의 기준값은 '당일 정규장 선물 종가'다(실측: 1,032.10 + 9.95 = 1,042.05 = 네이버 FUT 종가).
// 그래서 chgPct를 그대로 '정규장 이후 변동률'로 쓸 수 있다.
const nightLive = q => !!q && q.open && Date.now() - q.ts < 6 * 60e3 && Number.isFinite(q.chgPct);
// 세션이 끝난 뒤에도(대략 05:00~09:00) 그 마지막 값이 정규장 종가 다음으로 최신이다 —
// 그 구간에는 값을 그대로 두고 '마감'만 붙인다. 15:30~18:00(야간 개장 전)에는 전날 밤 값이라 쓰지 않는다.
const nightUsable = q => !!q && Number.isFinite(q.chgPct)
  && (nightLive(q) || (kstHm() < 900 && Date.now() - q.ts < 24 * 3600e3));

// 카드마다 캐시를 따로 둔다 — 전체를 한 번 더 캐시하면 가장 긴 주기에 다 묶여 버린다.
// 국내 지수는 종목 시세와 같은 선(로컬 10초·서버 20초)까지 당기고, 야후는 환율과 같은 15초,
// 야간선물만 30초를 지킨다. 이 선들은 차단당하지 않는 한계로 확인된 값이라 더 줄이지 않는다.
const IDX_TTL = LOCAL ? 8e3 : 17e3;
const YF_TTL = 15e3;
// 원/달러는 주말만 빼면 거의 24시간 돌아간다(대략 토 07:00 ~ 월 06:00 KST 휴장, 서머타임에 ±1시간).
// 야후 갱신이 몇십 분 밀리는 일이 흔해서 '30분 이상 안 움직였으면 마감'으로 보면 평일 아침에도
// 마감이 붙는다(실측 2026-08-19 09:13: 마지막 갱신 08:24 = 49분 전인데 서울 외환시장은 09:00에 열렸다).
// 그래서 시계로 판정하고, 값이 아주 오래됐을 때만(6시간) 마감으로 본다.
const fxMarketOpen = (now = Date.now()) => {
  const d = kstD(now);
  const day = d.getUTCDay(), hm = d.getUTCHours() * 100 + d.getUTCMinutes();
  if (day === 6) return hm < 700;   // 토요일 이른 아침까지는 아직 열려 있다
  if (day === 0) return false;      // 일요일은 닫혔다
  if (day === 1) return hm >= 600;  // 월요일 06:00부터 열린다
  return true;
};
const FX_DEAD_MS = 6 * 3600e3; // 열려 있어야 할 시간인데 이만큼 안 움직이면 값을 믿지 않는다

const IDX_SETTLE_TTL = 5 * 60e3; // 마감~종가 확정 사이의 조회 간격
// 종가가 확정된 뒤인가 — 그 뒤에는 값이 변하지 않으므로 캐시를 그대로 쓴다.
// 15:30 마감이지만 종가 단일가 체결분이 반영되기까지 몇 분이 걸린다 — 시간외가 시작되는 15:40을 선으로 잡는다
// (포트폴리오의 '오늘 종가보다' 전환과 같은 시각. 예전엔 16:00, 사용자 요청 2026-10-20).
const idxSettled = (now = Date.now()) =>
  krSession(now) === '휴장' || kstHm(now) >= 1540 || kstHm(now) < 900;
// 지수는 정규장에만 움직인다 — 장외에는 새로 부르지 않고 마지막 값을 쓴다.
// ⚠ marketStatus만 보고 고정하면 안 된다. 네이버는 15:30 직후 이미 CLOSE를 주는데 그 값은 아직
// 확정 종가가 아니다(실측 2026-08-11: 15:30 직후 코스피 6,358.35 → 확정 6,345.53, 12.8p 차이).
// 그래서 확정 시각까지는 몇 분 간격으로 다시 받아 종가로 바꾼다.
const naverIndex = async (code, live) => {
  const key = `idx:${code}`;
  if (!live) {
    const c = cache.get(key);
    // 굳히는 건 확정 시각 이후에 받은 값뿐이다. 15:31에 받아 둔 잠정 값을 그대로 쓰면, 그사이 화면을 닫았다
    // 다시 연 사람에게 잠정 값이 종일 굳는다 — 그때는 한 번 더 받는다.
    if (c?.data && c.data.marketStatus !== 'OPEN' && idxSettled() && idxSettled(c.ts)) return c.data;
  }
  const naver = () => getJson(`https://m.stock.naver.com/api/index/${code}/basic`);
  return cached(key, live ? (kis ? KIS_QUOTE_TTL : IDX_TTL) : IDX_SETTLE_TTL,
    () => kis && KIS_IDX[code] ? kisIndexAsNaver(code).catch(naver) : naver());
};

async function marketQuotes() {
  const nf = await nightFutures();
  const inMkt = krSession() === '본장';
  const kr = async (code, name, nq, futName) => {
    // 야간선물 카드로 갈아 끼울 때는 지수를 아예 부르지 않는다(그 시간엔 값이 멈춰 있어 쓸 데가 없다)
    if (!inMkt && nightUsable(nq)) {
      return { name: futName, value: nq.value, chg: nq.chg, chgPct: nq.chgPct,
        closed: !nightLive(nq), night: true };
    }
    const d = await naverIndex(code, inMkt);
    // 등락률은 역산하지 않고 네이버가 주는 값을 그대로 쓴다(fluctuationsRatio에 부호가 들어 있다)
    const pct = num(d.fluctuationsRatio);
    return { name, value: num(d.closePrice), chg: navIdxChg(d),
      chgPct: Number.isFinite(pct) ? pct : null, closed: !inMkt };
  };
  const yf = async (sym, name, fx) => {
    const m = (await cached(`yfq:${sym}`, YF_TTL, () =>
      getJson(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m`)))
      .chart.result[0].meta;
    const v = m.regularMarketPrice, prev = m.chartPreviousClose;
    // 선물은 최대 10분 지연될 수 있어 임계를 30분으로 둔다(평일 1시간 휴장도 '마감'으로 잡힌다 — 사실이다).
    // 환율은 그 방식이 맞지 않아 시계로 본다(위 fxMarketOpen 설명).
    const age = m.regularMarketTime ? Date.now() - m.regularMarketTime * 1000 : Infinity;
    const closed = fx ? (!fxMarketOpen() || age > FX_DEAD_MS) : age > 30 * 60e3;
    // 한국투자증권 키가 있으면 선물은 그쪽 실시간 체결가로 바꾼다. 기준가는 야후 그대로(같은 월물의 전일 정산가).
    const code = !fx && kis ? futCodeOf(sym.replace(/=F$/, ''), m.shortName || m.longName) : null;
    if (code && prev) {
      try {
        const lv = kisLastPx(await kisFutQuote(code));
        kisFut = lv ? '' : '현재가가 비어 있습니다';
        if (lv) return { name, value: lv, chg: lv - prev, chgPct: (lv / prev - 1) * 100, closed, live: true };
      } catch (e) { kisFut = e.message; }
    }
    // 무료 선물 시세는 10분 늦다. 1순위는 Vantage NAS100FT 실시간 값을 그대로 보여 준다(vtQuote).
    // 안 되면 그 사이의 움직임을 24시간 추종 상품 두 개로 채워 지금 값을 추정한다(nqGapRatio).
    // 등락의 기준은 어느 쪽이든 야후 전일 정산가다(Vantage의 전일 종가는 CME와 달라 쓰지 않는다).
    if (sym === 'NQ=F' && prev && !closed) {
      const yt = m.regularMarketTime * 1000;
      const vv = await vtQuote(yt, v).catch(() => null);
      if (vv) return { name, value: vv, chg: vv - prev, chgPct: (vv / prev - 1) * 100, closed, vantage: true };
      const r = await nqGapRatio(yt).catch(() => null);
      if (r) {
        const ev = v * r;
        return { name, value: ev, chg: ev - prev, chgPct: (ev / prev - 1) * 100, closed, est: true };
      }
    }
    // 여기까지 왔으면 선물은 10분 늦은 값 그대로다 — '지연'을 붙인다(환율은 늦지 않다)
    return { name, value: v, chg: prev ? v - prev : null, chgPct: prev ? (v / prev - 1) * 100 : null, closed, delayed: !fx };
  };
  const jobs = [kr('KOSPI', '코스피', nf['^KS200'], '코스피200 야간선물'), kr('KOSDAQ', '코스닥', nf['^KQ150'], '코스닥150 야간선물')]
    .concat([['NQ=F', '나스닥 선물', false], ['KRW=X', '달러/원', true]].map(([s, n, fx]) => yf(s, n, fx)));
  const names = ['코스피', '코스닥', '나스닥 선물', '달러/원'];
  const rs = await Promise.allSettled(jobs);
  // 한 곳이 막혀도 나머지 카드는 살린다 — 실패분은 값 없이 자리만 지킨다
  return rs.map((r, i) => r.status === 'fulfilled' ? r.value : { name: names[i], value: null, closed: false });
}

// ---------- 나스닥 선물 지연 공백 채우기 (2순위 — 1순위는 아래 Vantage NAS100FT) ----------
// 무료 선물 시세는 10분 늦게 온다. 마지막 체결가 이후의 움직임을 24시간 거래되는 나스닥100 추종 상품
// 두 개의 같은 구간 변동률로 채운다: 추정 = 선물 마지막 체결가 × (추종 상품 지금 ÷ 그 체결 시각의 추종 상품).
// 가격 수준은 선물 체결가에서, 최근 움직임만 추종 상품에서 가져온다(수준은 두 상품이 0.2%쯤 다르다).
// '체결 시각의 추종 상품 값'은 직접 기록해 둔 중간값에서 그 시각 앞뒤를 시간 비율로 나눠 구한다.
// 분봉 종가로 대신하면 체결 시각부터 그 분 끝까지의 움직임이 빠져, 새 체결가가 올 때마다 값이 튄다
// (실측 2026-11-26 19:30~19:43: 분봉 종가 평균 오차 0.028%·최대 0.104% → 직접 기록 0.020%·0.043%).
// 기록이 그 시각을 덮지 못할 때(켠 직후 10분, 조회가 끊겼던 구간)는 분봉 안에서 시간 비율로 나눈다.
// · 두 상품의 변동률이 0.10%p 넘게 어긋나면 추정하지 않는다(어느 쪽이 맞는지 모르므로)
// · 체결가가 15분보다 오래됐으면(휴장, 휴장 직후 새 세션의 첫 체결 전) 채우지 않는다
// · 두 번째 상품은 미국 IP를 막으므로 공개 서버(ETF_SERVER, 미국 리전)에서는 첫 번째만 쓴다
const GAP_TTL = 2e3;
const GAP_MAX_AGE = 15 * 60e3;
const GAP_MAX_DIFF = 0.001;
const GAP_HIST_MS = 16 * 60e3;  // 기록은 체결가 지연(10분)보다 조금 길게만 둔다
const GAP_HIST_STEP = 15e3;     // 앞뒤 기록이 이보다 멀면 그 사이 값은 모르는 것으로 본다
const GAP_SECOND = !NODE || LOCAL;
const GAP_A = 'https://api.hyperliquid.xyz/info';
const gapHist = [];             // [{ t, a, b }] — a·b는 두 상품의 호가 중간값
let gapMidP = null, gapMidAt = 0;
// 지금 중간값을 받아 기록에 남긴다. GAP_TTL 안의 조회는 한 번으로 묶는다(실패도 묶는다).
function gapMids() {
  if (gapMidP && Date.now() - gapMidAt < GAP_TTL) return gapMidP;
  gapMidAt = Date.now();
  gapMidP = (async () => {
    const t0 = Date.now();
    const [a, b] = await Promise.all([
      postJson(GAP_A, JSON.stringify({ type: 'allMids', dex: 'xyz' }), 'application/json').then(d => +d['xyz:XYZ100']).catch(() => NaN),
      GAP_SECOND ? getJson('https://fapi.binance.com/fapi/v1/ticker/bookTicker?symbol=QQQUSDT')
        .then(d => (+d.bidPrice + +d.askPrice) / 2).catch(() => NaN) : NaN,
    ]);
    const smp = { t: (t0 + Date.now()) / 2, a: a > 0 ? a : NaN, b: b > 0 ? b : NaN };
    gapHist.push(smp);
    while (gapHist.length && smp.t - gapHist[0].t > GAP_HIST_MS) gapHist.shift();
    return smp;
  })();
  return gapMidP;
}
// 기록에서 t 시각의 값 — 앞뒤 기록 사이를 시간 비율로 나눈다
function gapHistAt(hist, t, f) {
  for (let i = 1; i < hist.length; i++) {
    const p = hist[i - 1], q = hist[i];
    if (p.t <= t && t <= q.t) {
      if (q.t - p.t > GAP_HIST_STEP || !(p[f] > 0) || !(q[f] > 0)) return null;
      return p[f] + (q[f] - p[f]) * (t - p.t) / (q.t - p.t);
    }
  }
  return null;
}
// 분봉 [[시작 시각, 시가, 종가], ...]에서 t 시각의 값 — 그 분의 시가와 종가 사이를 시간 비율로 나눈다
function gapBarAt(bars, t) {
  const from = Math.floor(t / 60e3) * 60e3, b = (bars || []).find(x => x[0] === from);
  if (!b || !(b[1] > 0) || !(b[2] > 0)) return null;
  return b[1] + (b[2] - b[1]) * (t - from) / 60e3;
}
const gapBarMemo = {};
function gapBars(k, from, fn) { // 같은 분의 분봉은 GAP_TTL 동안 한 번만 받는다
  const g = gapBarMemo[k];
  if (g && g.from === from && Date.now() - g.at < GAP_TTL) return g.p;
  const p = fn().catch(() => null);
  gapBarMemo[k] = { from, at: Date.now(), p };
  return p;
}
const GAP_BAR_FN = {
  a: async from => (await postJson(GAP_A, JSON.stringify({ type: 'candleSnapshot',
    req: { coin: 'xyz:XYZ100', interval: '1m', startTime: from, endTime: from + 60e3 } }), 'application/json'))
    .map(c => [c.t, +c.o, +c.c]),
  b: async from => (await getJson(`https://fapi.binance.com/fapi/v1/klines?symbol=QQQUSDT&interval=1m&startTime=${from}&limit=1`))
    .map(r => [r[0], +r[1], +r[4]]),
};
function gapCombine(rs) {
  rs = rs.filter(Number.isFinite);
  if (!rs.length) return null;
  if (Math.max(...rs) - Math.min(...rs) > GAP_MAX_DIFF) return null;
  return rs.reduce((s, r) => s + r, 0) / rs.length;
}
async function nqGapRatio(yt, now = Date.now()) {
  if (!(yt > 0) || now - yt > GAP_MAX_AGE) return null;
  const cur = await gapMids();
  const from = Math.floor(yt / 60e3) * 60e3;
  const rs = await Promise.all(['a', 'b'].filter(f => cur[f] > 0).map(async f => {
    const base = gapHistAt(gapHist, yt, f) ?? gapBarAt(await gapBars(f, from, () => GAP_BAR_FN[f](from)), yt);
    return base > 0 ? cur[f] / base : NaN;
  }));
  return gapCombine(rs);
}

// ---------- 나스닥 선물 1순위 — Vantage NAS100FT 실시간 값 ----------
// 트레이딩뷰에 올라온 Vantage의 나스닥100 선물 CFD(VANTAGE:NAS100FT)는 로그인 없이 실시간(1~2초)으로 온다
// (같은 연결에서 CME NQ1!은 delayed_streaming_600). CME 최근월물을 거의 그대로 따른다 —
// 실측 2026-11-26 5시간 1분봉: 수준 차 평균 −0.9pt·표준편차 1.2pt, 10분 변동률 차 표준편차 0.0067%p·최대 0.023%p
// (같은 구간 위 XYZ100은 0.015%p·0.050%p).
// 지금 값은 NAS100FT를 그대로 보여 준다. 단 두 가지는 CME와 달라 따로 다룬다:
//  · 전일 종가가 CME 정산가와 다르다(실측 25,997.4 대 26,100.25) — 등락의 기준은 야후 그대로 둔다
//  · 다음 월물로 넘어가는 날이 야후와 다르면 수준이 수백 pt(약 1%) 어긋난다 — 야후 체결 시각의 NAS100FT와
//    야후 체결가를 견줘 VT_MAX_GAP 넘게 다르면 쓰지 않는다(평소 차이는 0.005% 안팎)
// 공개 API가 아니라 트레이딩뷰 웹소켓이다. 열리지 않거나 끊기거나 값이 낡으면 위 추종 상품 방식으로 넘어간다.
// 트레이딩뷰는 Origin을 가린다 — tradingview.com·localhost는 받고 file://·null·빈 값·남의 도메인은 끊는다(실측).
// 그래서 Node는 Origin을 직접 넣고, 안드로이드는 WebView(file://) 대신 네이티브(window.__ws)가 연다.
// 연결은 물을 때 열고, VT_IDLE_MS 동안 묻지 않으면 닫는다(주말·휴장에는 열지 않는다 — 부르는 쪽이 '마감'이면 안 묻는다).
const VT_SYM = 'VANTAGE:NAS100FT';
const VT_URL = 'wss://data.tradingview.com/socket.io/websocket?type=chart';
const VT_IDLE_MS = 3 * 60e3;
const VT_LIVE_MS = 45e3;     // 이보다 오래 아무 메시지(하트비트 포함)도 없으면 죽은 연결로 본다
const VT_RETRY_MS = 60e3;    // 열기에 실패하거나 끊기면 이만큼은 다시 열지 않는다
const VT_WAIT_MS = 4000;     // 처음 열 때 첫 시세·분봉을 이만큼 기다린다(폰은 TLS·첫 응답이 PC보다 느리다)
const VT_MAX_GAP = 0.003;    // 같은 시각 야후 선물과 0.3% 넘게 다르면 다른 월물(또는 깨진 값)로 본다
const TV_SUB_IDLE_MS = 2 * 60e3; // 차트 구독은 이만큼 안 물으면 지운다(그 차트를 닫은 것)
// 연결 하나에 나스닥 선물 시세(quote 세션)와 차트 구독(chart 세션 여러 개)을 함께 싣는다.
// 앱(Ws.java)은 연결을 하나만 열 수 있어 차트용 연결을 따로 두지 않는다.
const vt = { ws: null, live: false, send: null, hist: [], subs: new Map(), seq: 0, msgAt: 0, failAt: 0, idle: null,
  why: '', usedAt: 0 }; // why·usedAt은 설정 창에 보여 줄 상태 — 왜 안 쓰였는지, 마지막으로 쓴 때
function vtSocket() {
  if (NODE) return typeof WebSocket === 'function'
    ? new WebSocket(VT_URL, { headers: { Origin: 'https://www.tradingview.com' } }) : null;
  return typeof globalThis.__ws === 'function' ? globalThis.__ws(VT_URL) : null;
}
// 시세 기록 — 체결 시각의 값을 찾으려고 GAP_HIST_MS만큼 둔다. 맨 앞 하나는 그보다 오래돼도 남긴다
// (다음 값이 올 때까지 그 값이 유효하므로). 연결이 끊기면 통째로 비운다(그 사이 값은 모른다).
function vtPush(hist, t, v) {
  hist.push({ t, v });
  while (hist.length > 1 && t - hist[1].t > GAP_HIST_MS) hist.shift();
}
// 기록에서 t 시각의 값 — 시세는 다음 값이 올 때까지 그대로이므로 t 이전의 마지막 값이다
function vtHistAt(hist, t) {
  if (!hist.length || hist[0].t > t) return null;
  let v = null;
  for (const s of hist) { if (s.t > t) break; v = s.v; }
  return v;
}
function vtClose() {
  const ws = vt.ws;
  vt.ws = null; vt.live = false; vt.send = null; vt.hist = []; vt.subs = new Map();
  clearTimeout(vt.idle);
  if (ws) try { ws.close(); } catch (e) {}
}
// 차트 구독을 보낸다 — 세션이 열린 뒤에만 보낼 수 있어, 그 전에 들어온 구독은 열릴 때 한꺼번에 보낸다
function tvStartSub(s) {
  vt.send('chart_create_session', [s.cs, '']);
  vt.send('resolve_symbol', [s.cs, 'sym', '=' + JSON.stringify({ symbol: s.sym })]);
  vt.send('create_series', [s.cs, 's1', 's1', 'sym', s.res, s.n, '']);
}
// sym·res 봉을 구독한다(이미 있으면 그대로). 봉은 sub.bars에 t(ms) → [t, 시, 고, 저, 종, 거래량]으로 계속 갱신된다.
function tvSub(sym, res, n) {
  const key = sym + '|' + res, now = Date.now();
  for (const o of vt.subs.values()) if (o.key !== key && now - o.askedAt > TV_SUB_IDLE_MS) {
    vt.subs.delete(o.key);
    if (vt.live) vt.send('chart_delete_session', [o.cs]);
  }
  let s = vt.subs.get(key);
  // 같은 봉을 더 많이 원하면 새로 구독한다(나스닥 선물 1분봉: 카드 추정은 20개, 차트는 300개)
  if (s && s.n < n) { vt.subs.delete(key); if (vt.live) vt.send('chart_delete_session', [s.cs]); s = null; }
  if (!s) {
    s = { key, cs: 'cs_' + (++vt.seq), sym, res, n, bars: new Map(), ok: false, err: '', askedAt: now };
    vt.subs.set(key, s);
    if (vt.live) tvStartSub(s);
  }
  s.askedAt = now;
  return s;
}
// 연결을 쓸 수 있게 한다(없으면 연다). 직전에 실패했으면 VT_RETRY_MS 동안은 false.
// 물을 때마다 닫힘 타이머를 늦춘다 — VT_IDLE_MS 동안 아무도 안 물으면 닫는다.
function vtEnsure() {
  const now = Date.now();
  if (vt.ws && now - vt.msgAt > VT_LIVE_MS) { vtClose(); vt.why = '응답이 멈췄습니다'; } // 조용히 죽은 연결
  if (!vt.ws) {
    if (now - vt.failAt < VT_RETRY_MS) return false; // 직전 실패 사유(vt.why)를 그대로 둔다
    vtOpen();
    if (!vt.ws) return false;
  }
  clearTimeout(vt.idle);
  vt.idle = setTimeout(vtClose, VT_IDLE_MS);
  if (vt.idle.unref) vt.idle.unref(); // 이 타이머가 Node 프로세스를 붙잡지 않게
  return true;
}
// ok()가 참이 되거나, ms가 지나거나, 연결이 끊길 때까지 기다린다
function vtWait(ok, ms) {
  const t0 = Date.now();
  return new Promise(r => {
    const tick = () => (ok() || !vt.ws || Date.now() - t0 > ms) ? r() : setTimeout(tick, 100);
    tick();
  });
}
function vtOpen() {
  let ws = null;
  try { ws = vtSocket(); } catch (e) { vt.why = '연결을 열지 못했습니다: ' + e.message; }
  if (!ws) { vt.failAt = Date.now(); vt.why = vt.why || '이 환경에서는 웹소켓을 열 수 없습니다'; return; }
  vt.ws = ws; vt.live = false; vt.send = null; vt.hist = []; vt.subs = new Map(); vt.msgAt = Date.now();
  const send = (m, p) => { const s = JSON.stringify({ m, p }); ws.send(`~m~${s.length}~m~${s}`); };
  const lost = (why, e) => {
    if (vt.ws !== ws) return;
    const r = e && (e.reason || e.message || (e.error && e.error.message) || (e.code && 'code ' + e.code));
    vt.why = why + (r ? ': ' + r : '');
    vtClose(); vt.failAt = Date.now();
  };
  const subOf = cs => { for (const s of vt.subs.values()) if (s.cs === cs) return s; return null; };
  ws.onmessage = e => {
    if (vt.ws !== ws) return;
    vt.msgAt = Date.now();
    // 프레임은 '~m~길이~m~내용'이 여럿 붙어 온다. 하트비트('~h~N')는 그대로 되돌려 줘야 끊기지 않는다.
    for (const part of String(e.data).split(/~m~\d+~m~/)) {
      if (!part) continue;
      if (part.startsWith('~h~')) { ws.send(`~m~${part.length}~m~${part}`); continue; }
      let j;
      try { j = JSON.parse(part); } catch (e) { continue; }
      if (j.session_id) {
        vt.send = send; vt.live = true;
        send('set_auth_token', ['unauthorized_user_token']);
        send('quote_create_session', ['qs_vt']);
        send('quote_set_fields', ['qs_vt', 'lp']);
        send('quote_add_symbols', ['qs_vt', VT_SYM]);
        for (const s of vt.subs.values()) tvStartSub(s);
      } else if (j.m === 'qsd') {
        const q = j.p && j.p[1];
        if (q && q.s === 'error') return lost('심볼을 받지 못했습니다'); // 심볼이 사라졌다
        if (q && q.v && q.v.lp > 0) vtPush(vt.hist, Date.now(), q.v.lp);
      } else if (j.m === 'timescale_update' || j.m === 'du') {
        const s = subOf(j.p && j.p[0]);
        if (!s) continue;
        for (const b of (j.p[1] && j.p[1].s1 && j.p[1].s1.s) || []) {
          const [t, o, h, l, c, v] = b.v;
          s.bars.set(t * 1e3, [t * 1e3, o, h, l, c, v || 0]);
        }
        if (s.bars.size > s.n + 50) { // 오래된 봉부터 버린다
          const ks = [...s.bars.keys()].sort((a, b) => a - b);
          for (const k of ks.slice(0, s.bars.size - s.n)) s.bars.delete(k);
        }
        s.ok = true;
      } else if (j.m === 'symbol_error' || j.m === 'series_error') {
        const s = subOf(j.p && j.p[0]); // 그 차트만 실패 — 연결은 그대로 둔다
        if (s) s.err = j.m;
      } else if (/error/.test(j.m || '')) return lost('트레이딩뷰 오류 ' + j.m); // critical_error·protocol_error
    }
  };
  ws.onclose = e => lost('연결이 끊겼습니다', e);
  ws.onerror = e => lost('연결 오류', e);
}
// 지금 값 cur를 쓸지 — 야후 체결 시각의 NAS100FT(base)가 야후 체결가(yv)와 같은 수준일 때만
function vtPick(cur, base, yv) {
  if (!(cur > 0) || !(base > 0) || !(yv > 0)) return null;
  return Math.abs(base / yv - 1) > VT_MAX_GAP ? null : cur;
}
// NAS100FT 지금 값. 모르거나 야후 선물(yt 시각 체결가 yv)과 수준이 다르면 null(→ 추종 상품 방식으로).
async function vtQuote(yt, yv) {
  const now = Date.now();
  if (!(yt > 0) || now - yt > GAP_MAX_AGE) { vt.why = 'CME 선물 시세가 15분 넘게 멈춰 있습니다'; return null; }
  if (!vtEnsure()) return null;
  // 연 직후 10분은 체결 시각의 값이 기록에 없다 — 그동안은 1분봉으로 메운다
  const sub = tvSub(VT_SYM, '1', 20);
  if (!vt.hist.length || !sub.ok) await vtWait(() => vt.hist.length && sub.ok, VT_WAIT_MS);
  const h = vt.hist;
  if (!h.length) { vt.why = vt.ws ? '첫 시세를 기다리는 중입니다' : vt.why; return null; }
  const base = vtHistAt(h, yt) ?? gapBarAt([...sub.bars.values()].map(b => [b[0], b[1], b[4]]), yt);
  const v = vtPick(h[h.length - 1].v, base, yv);
  if (v) { vt.why = ''; vt.usedAt = Date.now(); }
  else vt.why = base > 0 ? `CME 선물과 ${(Math.abs(base / yv - 1) * 100).toFixed(2)}% 달라 쓰지 않습니다(다른 월물일 수 있음)`
    : 'CME 체결 시각의 값을 아직 모릅니다';
  return v;
}
// 설정 창용 상태 — 쓰고 있는지, 아니면 왜 안 쓰는지
function vtStatus() {
  return { used: !!vt.usedAt && Date.now() - vt.usedAt < 2 * 60e3, why: vt.why, open: !!vt.ws };
}

// ---------- 차트 봉 (/api/chart) ----------
// 지수·환율 카드와 ETF 상세 화면의 차트가 부른다. 봉은 [t(ms), 시, 고, 저, 종, 거래량], 오래된 것부터.
//  · 코스피·코스닥·ETF: 네이버(카드·시세와 같은 출처, 실시간). 1분봉은 약 6거래일치만 있어 3·5·15·60분은
//    1분봉을 묶어 만든다(그래서 60분봉은 40개 남짓). 일봉은 넉넉히, 주·월·연봉은 네이버가 주는 만큼(110·110·25개).
//  · 나스닥 선물·달러/원: 트레이딩뷰(위 연결에 차트 구독을 함께 싣는다). 나스닥 선물은 카드와 같은 Vantage NAS100FT.
//    트레이딩뷰의 KRX 종목은 20분 늦어 국내는 쓰지 않는다(실측 delay 1200) — 야간선물만 예외(nightChart).
// 화면은 차트가 열려 있는 동안만 몇 초마다 다시 묻는다 — 서버 쪽 캐시가 그 사이 외부 호출을 묶는다.
const CHART_RES = ['1', '3', '5', '15', '60', 'D', 'W', 'M', 'Y'];
const CHART_TV = { NQ: VT_SYM, USDKRW: 'FX_IDC:USDKRW' };
const CHART_KR_INDEX = new Set(['KOSPI', 'KOSDAQ']);
// 야간선물 카드 → 지수선물 차트. 트레이딩뷰 최근월 연결물(20분 지연, 야간 시간대 포함) + 그 뒤는 nightBars.
const CHART_NIGHT = { K200F: ['KRX:K2I1!', '^KS200'], KQ150F: ['KRX:KQI1!', '^KQ150'] };
const TV_RES = { 1: '1', 3: '3', 5: '5', 15: '15', 60: '60', D: 'D', W: 'W', M: 'M', Y: '12M' };
const CHART_N = 300;
async function chartBars(id, res) {
  if (!CHART_RES.includes(res)) throw new Error('알 수 없는 주기: ' + res);
  if (CHART_TV[id]) return { bars: await tvChart(CHART_TV[id], TV_RES[res]) };
  if (CHART_KR_INDEX.has(id)) return { bars: await naverChart('index', id, res) };
  if (CHART_NIGHT[id]) return nightChart(id, res);
  if (/^[0-9A-Z]{6}$/.test(id)) return { bars: await naverChart('item', id, res) };
  throw new Error('알 수 없는 차트: ' + id);
}
async function nightChart(id, res) {
  const [sym, key] = CHART_NIGHT[id];
  // 시세도 함께 물어 기록을 이어 간다(25초 캐시라 3초마다 물어도 밖으로는 25초에 한 번)
  const [bars] = await Promise.all([tvChart(sym, TV_RES[res]), nightFutures().catch(() => null)]);
  const live = [...nightBars[key].values()].sort((a, b) => a[0] - b[0]);
  return nightMerge(bars, live, res);
}
// 트레이딩뷰 봉(늦음) 뒤에 실시간 1분봉을 잇는다. 마지막 봉과 같은 구간이면 고·저·종만 고친다
// (거래량은 겹쳐 셀 수 있어 더하지 않는다). 둘 사이가 비면 note로 알린다.
function nightMerge(bars, live, res) {
  const out = bars.map(b => b.slice());
  if (!out.length || !live.length) return { bars: out };
  const tvLast = out[out.length - 1][0];
  const minute = /^\d+$/.test(res), n = minute ? +res * 60e3 : 0;
  let gap = false;
  for (const b of live) {
    const L = out[out.length - 1];
    const k = minute ? Math.floor(b[0] / n) * n : L[0];
    if (minute ? k < L[0] : b[0] < L[0]) continue; // 트레이딩뷰에 이미 있는 구간
    if (k === L[0]) { L[2] = Math.max(L[2], b[2]); L[3] = Math.min(L[3], b[3]); L[4] = b[4]; continue; }
    if (out[out.length - 1][0] === tvLast && b[0] - tvLast > n) gap = true; // 트레이딩뷰 끝과 기록 처음 사이가 빈다
    out.push([k, b[1], b[2], b[3], b[4], b[5]]);
  }
  return gap ? { bars: out, note: '선물 봉은 20분 늦게 옵니다. 최근 구간은 이 화면을 연 뒤 받은 시세로 채워 빠진 분이 있을 수 있습니다.' } : { bars: out };
}
async function tvChart(sym, res) {
  if (!vtEnsure()) throw new Error(vt.why || '트레이딩뷰에 연결하지 못했습니다');
  const s = tvSub(sym, res, CHART_N);
  if (!s.ok && !s.err) await vtWait(() => s.ok || s.err, 6000);
  if (s.err) throw new Error('차트를 받지 못했습니다(' + s.err + ')');
  if (!s.ok) throw new Error(vt.why || '차트를 기다리다 시간이 지났습니다');
  return [...s.bars.values()].sort((a, b) => a[0] - b[0]);
}
// 같은 키의 봉을 하나로 묶는다 — 시가는 첫 봉, 종가는 끝 봉, 고·저는 극값, 거래량은 합. 입력은 시간순.
function aggBars(bars, keyOf) {
  const out = [];
  let cur = null, ck = null;
  for (const b of bars) {
    const k = keyOf(b[0]);
    if (!cur || k !== ck) { cur = [k, b[1], b[2], b[3], b[4], b[5]]; ck = k; out.push(cur); continue; }
    cur[2] = Math.max(cur[2], b[2]); cur[3] = Math.min(cur[3], b[3]); cur[4] = b[4]; cur[5] += b[5];
  }
  return out;
}
// 네이버 시각 문자열(한국 시간 'yyyyMMdd' 또는 'yyyyMMddHHmmss') → epoch ms
const nvTime = s => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +(s.slice(8, 10) || 0) - 9, +(s.slice(10, 12) || 0));
// 거래가 없던 분은 시·고·저가 0으로 올 수 있다 — 종가로 채운다
function nvBar(x) {
  const c = x.currentPrice ?? x.closePrice;
  if (!(c > 0)) return null;
  const f = v => (v > 0 ? v : c);
  return [nvTime(x.localDateTime || x.localDate), f(x.openPrice), f(x.highPrice), f(x.lowPrice), c, x.accumulatedTradingVolume || 0];
}
const NV_CHART = 'https://api.stock.naver.com/chart/domestic/';
const kstStamp = (t, n) => new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-T:]/g, '').slice(0, n);
// 1분봉 — 처음(그리고 10분마다)은 8일치를 통째로, 그 사이에는 마지막 봉 2분 전부터만 받아 이어 붙인다
// (8일치는 150KB 남짓이라 몇 초마다 받을 크기가 아니다)
const nvMin = new Map();
function naverMinutes(kind, code) {
  return cached(`nvmin:${kind}:${code}`, 3e3, async () => {
    const key = kind + ':' + code, now = Date.now();
    let st = nvMin.get(key);
    const full = !st || !st.bars.size || now - st.fullAt > 10 * 60e3;
    if (full) st = { bars: new Map(), fullAt: now };
    const from = full ? now - 8 * 86400e3 : Math.max(...st.bars.keys()) - 2 * 60e3;
    const rows = await getJson(`${NV_CHART}${kind}/${code}/minute?startDateTime=${kstStamp(from, 12)}&endDateTime=${kstStamp(now + 60e3, 12)}`);
    for (const r of Array.isArray(rows) ? rows : []) { const b = nvBar(r); if (b) st.bars.set(b[0], b); }
    for (const t of st.bars.keys()) if (now - t > 10 * 86400e3) st.bars.delete(t);
    nvMin.set(key, st);
    return [...st.bars.values()].sort((a, b) => a[0] - b[0]);
  });
}
async function naverChart(kind, code, res) {
  if (/^\d+$/.test(res)) {
    const m = await naverMinutes(kind, code);
    const n = +res;
    // 분 단위로 epoch에 맞춰 자르면 한국 시간 정시에 맞는다(9시간은 60분의 배수)
    const bars = n === 1 ? m : aggBars(m, t => Math.floor(t / (n * 60e3)) * n * 60e3);
    return bars.slice(-CHART_N);
  }
  if (res === 'D') {
    const now = Date.now();
    return cached(`nvday:${kind}:${code}`, 30e3, async () => {
      const rows = await getJson(`${NV_CHART}${kind}/${code}/day?startDateTime=${kstStamp(now - 450 * 86400e3, 8)}&endDateTime=${kstStamp(now, 8)}`);
      return (Array.isArray(rows) ? rows : []).map(nvBar).filter(Boolean).slice(-CHART_N);
    });
  }
  const pt = { W: 'weekCandle', M: 'monthCandle', Y: 'yearCandle' }[res];
  return cached(`nv${pt}:${kind}:${code}`, 30e3, async () => {
    const d = await getJson(`${NV_CHART}${kind}/${code}?periodType=${pt}`);
    return ((d && d.priceInfos) || []).map(nvBar).filter(Boolean);
  });
}

// ---------- 한국투자증권 Open API (선택) — 나스닥 선물 실시간 ----------
// 무료로 열린 CME 선물 시세(야후·네이버·CNBC·TradingView)는 모두 10분 늦다. 사용자가 자기 한국투자증권
// 앱키를 넣으면 그 계정으로 해외선물 현재가를 받아 나스닥 선물 카드에 쓴다. 키가 없거나 실패하면 야후 그대로.
// 키는 사용자가 설정 창에 직접 넣는다 — 코드·저장소·배포본 어디에도 들어가지 않는다. 저장 위치는
// PC판은 서버 폴더의 kis.json(공개 저장소 .gitignore), 앱은 기기의 localStorage다. 화면으로는 키를 돌려주지 않는다.
const KIS_HOST = 'https://openapi.koreainvestment.com:9443';
const KIS_FILE = NODE ? process.env.ETF_KIS_FILE || __dirname + '/kis.json' : null;
const KIS_LS = 'kisKeys';
function kisLoad() {
  try {
    const raw = NODE ? fs.readFileSync(KIS_FILE, 'utf8') : localStorage.getItem(KIS_LS);
    const o = raw ? JSON.parse(raw) : null;
    return o && o.appKey && o.appSecret ? o : null;
  } catch (e) { return null; }
}
function kisPersist() {
  try {
    if (!kis) { if (NODE) fs.rmSync(KIS_FILE, { force: true }); else localStorage.removeItem(KIS_LS); return; }
    const j = JSON.stringify(kis);
    if (NODE) fs.writeFileSync(KIS_FILE, j, { mode: 0o600 }); else localStorage.setItem(KIS_LS, j);
  } catch (e) { console.error('한국투자증권 키 저장 실패:', e.message); }
}
let kis = kisLoad();              // { appKey, appSecret, token?, tokenExp? }
let kisLast = { ok: null, error: '', at: 0 }; // 마지막 호출 결과(키 값은 담지 않는다)
let kisFut = null; // 나스닥 선물 조회 결과 — ''이면 정상, 문자열이면 그 오류(CME 시세 미신청 등)
let kisTokenP = null, kisTokenFailAt = 0;

// 접근 토큰 — 하루 유효하고 발급은 1분에 한 번으로 제한된다. 그래서 받아 둔 토큰을 저장해 두고(재시작해도
// 다시 받지 않게) 만료 10분 전까지 쓴다. 발급이 실패하면 1분 동안은 다시 시도하지 않는다.
async function kisToken(force = false) {
  if (!kis) throw new Error('한국투자증권 키가 없습니다');
  if (!force && kis.token && Date.now() < kis.tokenExp - 10 * 60e3) return kis.token;
  if (kisTokenP) return kisTokenP;
  if (Date.now() - kisTokenFailAt < 60e3) throw new Error('토큰 발급 대기 중(1분에 한 번)');
  kisTokenP = (async () => {
    const res = await fetchOrThrow(KIS_HOST + '/oauth2/tokenP', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', appkey: kis.appKey, appsecret: kis.appSecret }),
    });
    const d = await res.json().catch(() => ({}));
    if (!d.access_token) { kisTokenFailAt = Date.now(); throw new Error(`토큰 발급 실패: ${d.error_description || d.msg1 || res.status}`); }
    kis.token = d.access_token;
    kis.tokenExp = Date.now() + (Number(d.expires_in) || 86400) * 1000;
    kisPersist();
    return kis.token;
  })().finally(() => { kisTokenP = null; });
  return kisTokenP;
}

// 시세 요청은 전부 이 함수를 거친다. 실전 계좌 한도(초당 20건) 아래로 줄을 세워 보낸다 — 넘기면 그 요청이
// 거부되고(EGW00201) 그 시세가 통째로 네이버·야후로 밀린다. 동시에 여러 ETF를 계산해도 이 줄 하나를 쓴다.
const KIS_GAP_MS = 70; // 초당 약 14건
let kisNext = 0;
async function kisSlot() {
  const now = Date.now(), at = Math.max(now, kisNext);
  kisNext = at + KIS_GAP_MS;
  if (at > now) await new Promise(r => setTimeout(r, at - now));
}
// 오류 응답은 JSON이 아닐 때가 있다 — 실측 EGW00550: {rt_cd:"1","msg1":"CME SUB거래소 신청 계좌가 아닙니다.",...}
// (키에 따옴표가 없다). 그대로 파싱하면 오류 코드를 잃으므로 그때는 코드·문구만 뽑는다.
function kisBody(t) {
  try { return JSON.parse(t); } catch (e) {}
  const g = k => (new RegExp(k + '"?\s*:\s*"([^"]*)"').exec(t) || [])[1];
  return { rt_cd: g('rt_cd'), msg_cd: g('msg_cd'), msg1: g('msg1') };
}
async function kisGet(path, trId) {
  const call = async tok => {
    await kisSlot();
    const res = await fetchOrThrow(KIS_HOST + path, {
      headers: { 'content-type': 'application/json; charset=utf-8', authorization: 'Bearer ' + tok,
        appkey: kis.appKey, appsecret: kis.appSecret, tr_id: trId, custtype: 'P' },
    });
    return [res, kisBody(await res.text())];
  };
  let [res, d] = await call(await kisToken());
  // 토큰이 만료·폐기됐으면(다른 곳에서 새로 발급하면 이전 토큰이 끊긴다) 한 번만 새로 받아 다시 부른다
  if (res.status === 401 || /EGW0012[13]/.test(d.msg_cd || '')) [res, d] = await call(await kisToken(true));
  if (d.rt_cd !== '0') throw new Error(`${d.msg_cd || res.status} ${d.msg1 || ''}`.trim());
  kisLast = { ...kisLast, ok: true, error: '', at: Date.now() };
  return d;
}
// 키가 있을 때 한국투자증권에서 받는 값의 캐시 — 네이버·야후 주기(30초 등)와 따로 짧게 둔다.
// 화면 갱신도 이 주기로 당긴다(KIS_REFRESH_MS). 네이버·야후 캐시는 그대로라 그쪽 호출은 늘지 않는다.
const KIS_QUOTE_TTL = 3e3;
const KIS_REFRESH_MS = 3000;

// 해외선물 현재가(해외선물-009, tr_id HHDFC55010000). 종목코드는 'NQZ26' 꼴(상품+월물+연도 두 자리).
// 계좌에 CME 시세 신청이 없으면 EGW00550으로 거부된다 — 그때는 야후 값을 쓴다.
async function kisFutQuote(srs) {
  return cached(`kisq:${srs}`, KIS_QUOTE_TTL, async () => {
    const d = await kisGet(`/uapi/overseas-futureoption/v1/quotations/inquire-price?SRS_CD=${srs}`, 'HHDFC55010000');
    const o = d.output1 || d.output;
    if (!o) throw new Error('응답에 시세가 없습니다');
    return o;
  });
}

// 국내 종목 시세 — 관심종목(멀티종목) 시세조회(국내주식-205)로 30종목씩 묶어 받는다.
// 토스 묶음 조회가 막힌 뒤로(invalid-client-state) 정규장 국내 시세를 네이버에 종목마다 따로 받았다
// (ETF 하나에 최대 400번). 이걸로 400종목이 14번이 된다. 정규장 체결가(KRX)라 정규장에만 쓴다.
// mk: J = KRX, UN = 통합(KRX·NXT 중 최근 체결). 장 마감 뒤에는 UN으로 받아야 애프터 체결이 잡힌다.
async function kisKrQuotes(codes, mk = 'J') {
  const out = {};
  for (let i = 0; i < codes.length; i += 30) {
    const part = codes.slice(i, i + 30);
    const qs = part.map((c, j) => `FID_COND_MRKT_DIV_CODE_${j + 1}=${mk}&FID_INPUT_ISCD_${j + 1}=${c}`).join('&');
    const d = await kisGet(`/uapi/domestic-stock/v1/quotations/intstock-multprice?${qs}`, 'FHKST11300006');
    for (const p of d.output || []) {
      const c = p.inter_shrn_iscd, last = num(p.inter2_prpr), prev = num(p.inter2_prdy_clpr);
      if (c && last > 0 && prev > 0) out[c] = { last, prevClose: prev, regClose: last, session: '본장' };
    }
  }
  return out;
}

// 국내 지수선물 최근월 코드 — 'A' + 상품(01 코스피200 · 06 코스닥150) + 연도 끝자리 + 월(분기월).
// 만기일(분기월 둘째 목요일, 휴장이면 앞 거래일) 저녁부터는 다음 월물이다. 자정~06시는 전날 저녁에 연 세션으로 친다.
function idxFutCode(prod, now = Date.now()) {
  const hm = kstHm(now), k = kstD(now - (hm < 600 ? 86400e3 : 0)), d8 = ymd8(k);
  let y = k.getUTCFullYear(), m = Math.ceil((k.getUTCMonth() + 1) / 3) * 3;
  for (let i = 0; i < 2; i++) {
    const first = new Date(Date.UTC(y, m - 1, 1));
    let exp = ymd8(new Date(Date.UTC(y, m - 1, 1 + (4 - first.getUTCDay() + 7) % 7 + 7)));
    if (!isKrBiz(exp)) exp = bizStep(exp, -1);
    if (d8 < exp || (d8 === exp && hm >= 600 && hm < 1800)) break;
    m += 3; if (m > 12) { m -= 12; y++; }
  }
  return 'A' + prod + (y % 10) + String(m).padStart(2, '0');
}
// 지수선물 현재가(FHMIF10000000, 시장 구분 CM). 등락의 기준은 futs_sdpr(정규장 종가)다.
// 세션 열림 여부는 응답에 없으므로 시계와 거래일 달력으로 정한다.
const IDX_FUT = [['01', '^KS200'], ['06', '^KQ150']];
async function kisIdxFut(now = Date.now()) {
  const hm = kstHm(now), sess = ymd8(kstD(now - (hm < 600 ? 86400e3 : 0)));
  const open = (hm >= 1800 || hm < 600) && !!(utcOf(sess).getUTCDay() % 6) && isKrBiz(sess);
  const out = {};
  for (const [prod, key] of IDX_FUT) {
    const d = await kisGet(`/uapi/domestic-futureoption/v1/quotations/inquire-price?FID_COND_MRKT_DIV_CODE=CM&FID_INPUT_ISCD=${idxFutCode(prod, now)}`, 'FHMIF10000000');
    const o = d.output1 || {}, c = num(o.futs_prpr), r = num(o.futs_sdpr);
    if (c > 0 && r > 0) out[key] = { value: c, chg: c - r, chgPct: (c / r - 1) * 100, open, ts: Date.now() };
  }
  return out;
}

// 미국 주간거래 시세 — 해외주식 현재가(HHDFS00000300)에 주간거래 거래소 코드를 넣는다.
// 야후 거래소 이름으로 주간거래 코드를 고른다(나스닥 BAQ · 뉴욕 BAY · 아멕스·아카 BAA). 종목마다 1건이라
// 비중 큰 순으로 상한을 둔다. 기준은 야후의 마지막 정규장 종가를 쓴다 — 한국투자증권 base는 하루 전 값일 때가
// 있다(실측 2026-11-26 16:40 AAPL: base 354.07, 직전 정규장 종가 355.58).
const KIS_DAY_EX = { NMS: 'BAQ', NGM: 'BAQ', NCM: 'BAQ', NAS: 'BAQ', NasdaqGS: 'BAQ', NasdaqGM: 'BAQ', NasdaqCM: 'BAQ',
  NYQ: 'BAY', NYS: 'BAY', NYSE: 'BAY', PCX: 'BAA', ASE: 'BAA', NYSEArca: 'BAA', AMEX: 'BAA', BTS: 'BAA' };
// 정규장 거래소 코드(나스닥 NAS · 뉴욕 NYS · 아멕스·아카 AMS)
const KIS_REG_EX = { NMS: 'NAS', NGM: 'NAS', NCM: 'NAS', NAS: 'NAS', NasdaqGS: 'NAS', NasdaqGM: 'NAS', NasdaqCM: 'NAS',
  NYQ: 'NYS', NYS: 'NYS', NYSE: 'NYS', PCX: 'AMS', ASE: 'AMS', NYSEArca: 'AMS', AMEX: 'AMS' };
const KIS_DAY_MAX = 60;
async function kisUsDay(sym, exch, map = KIS_DAY_EX) {
  const ex = map[exch];
  if (!ex) return null;
  return cached(`kisus:${ex}:${sym}`, KIS_QUOTE_TTL * 5, async () => {
    const d = await kisGet(`/uapi/overseas-price/v1/quotations/price?AUTH=&EXCD=${ex}&SYMB=${encodeURIComponent(sym.replace(/-/g, '/'))}`, 'HHDFS00000300');
    const v = num(d.output?.last);
    return v > 0 ? v : null;
  });
}

// ETF 현재가(국내주식-068) — 전일 기준가(prdy_last_nav)를 기준 NAV 후보로 쓴다. 후보일 뿐이라
// resolveNavRef가 'PDF 총액 = 기준NAV × CU'에 맞는지 보고서 고른다(맞지 않으면 버린다).
// 같은 응답의 nav(실시간 iNAV)·acml_vol(거래량)은 공식 iNAV·거래량으로 쓴다(kisEtfAsIg).
const kisEtfPrice = code => cached(`kisq:etf:${code}`, KIS_QUOTE_TTL, async () =>
  (await kisGet(`/uapi/etfetn/v1/quotations/inquire-price?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=${code}`, 'FHPST02400000')).output || {});
async function kisEtfPrevNav(code) {
  const v = num((await kisEtfPrice(code)).prdy_last_nav);
  return v > 0 ? v : null;
}
// 네이버 integration 응답과 같은 모양(totalInfos)으로 돌려줘 igVal·igNum을 그대로 쓴다
async function kisEtfAsIg(code) {
  const o = await kisEtfPrice(code), nav = num(o.nav);
  if (!(nav > 0)) throw new Error('한국투자증권 iNAV 없음');
  return { totalInfos: [{ code: 'nav', value: String(nav) },
    { code: 'accumulatedTradingVolume', value: num(o.acml_vol).toLocaleString('en-US') }] };
}

// 국내 지수 현재가(FHPUP02100000). 네이버 지수 응답과 같은 모양으로 돌려줘 아래 코드를 그대로 쓴다.
// 부호 코드는 네이버와 같은 체계다(1 상한 · 2 상승 · 3 보합 · 4 하한 · 5 하락).
const KIS_IDX = { KOSPI: '0001', KOSDAQ: '1001', KPI200: '2001' };
async function kisIndexAsNaver(code) {
  const d = await kisGet(`/uapi/domestic-stock/v1/quotations/inquire-index-price?FID_COND_MRKT_DIV_CODE=U&FID_INPUT_ISCD=${KIS_IDX[code]}`, 'FHPUP02100000');
  const o = d.output || {}, v = num(o.bstp_nmix_prpr), down = /^[45]$/.test(o.prdy_vrss_sign || '');
  if (!(v > 0)) throw new Error('한국투자증권 지수 없음');
  const sg = x => String(down ? -Math.abs(num(x)) : Math.abs(num(x)));
  return { closePrice: String(v), compareToPreviousClosePrice: sg(o.bstp_nmix_prdy_vrss), fluctuationsRatio: sg(o.bstp_nmix_prdy_ctrt),
    compareToPreviousPrice: { code: o.prdy_vrss_sign }, marketStatus: krSession() === '본장' ? 'OPEN' : 'CLOSE' };
}

// 거래일 달력 — 코스피 일봉이 있는 날이 거래일이다. 한 번에 50봉까지 오므로 두 번 받아 100거래일쯤 채운다.
async function kisKrDays() {
  const seen = new Set();
  let end = todayYmd();
  for (let i = 0; i < 2; i++) {
    const start = ymd8(new Date(utcOf(end) - 120 * 86400e3));
    const d = await kisGet(`/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice?FID_COND_MRKT_DIV_CODE=U&FID_INPUT_ISCD=0001&FID_INPUT_DATE_1=${start}&FID_INPUT_DATE_2=${end}&FID_PERIOD_DIV_CODE=D`, 'FHKUP03500100');
    const rows = (d.output2 || []).map(r => r.stck_bsop_date).filter(x => /^\d{8}$/.test(x || ''));
    if (!rows.length) break;
    rows.forEach(x => seen.add(x));
    end = ymd8(new Date(utcOf(rows.reduce((a, b) => a < b ? a : b)) - 86400e3));
  }
  return [...seen].sort();
}

// ETF 구성종목시세(국내주식-073) — 구성종목 수량·전일 종가 기준 평가금액·비중을 준다. 다만 비중 상위 30종목까지만
// 오고(이어받기 없음, 실측 KODEX 200: 202종목 중 30) 해외 종목 ETF는 0건이다. 그래서 운용사 자료를 대신하지는
// 못하고, 운용사·FunETF가 다 막혔을 때 네이버 상위 10종목보다 나은 대체 자료로만 쓴다.
async function kisTop30Pdf(code) {
  return cached(`kispdf:${code}`, 10 * 60e3, async () => {
    const d = await kisGet(`/uapi/etfetn/v1/quotations/inquire-component-stock-price?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=${code}&FID_COND_SCR_DIV_CODE=11216`, 'FHKST121600C0');
    const list = (d.output2 || []).map(r => ({
      jm: r.stck_shrn_iscd, name: r.hts_kor_isnm,
      qty: num(r.etf_cu_unit_scrt_cnt), valAm: num(r.etf_vltn_amt) || null, wg: num(r.etf_cnfg_issu_rlim),
    })).filter(r => /^[0-9A-Z]{6}$/.test(r.jm || '') && r.qty > 0 && r.wg > 0);
    if (!list.length) throw new Error('한국투자증권 구성종목 없음(해외형·채권형)');
    const total = num(d.output1?.etf_cnfg_issu_cnt);
    return { fundNm: '', stdDt: todayYmd('-'), list, partial: !(total > 0 && total <= list.length), altSource: '한국투자증권' };
  });
}
// 응답 필드 이름이 공개 문서마다 달라(last_price / last 등) 둘 다 본다
const kisLastPx = o => { const v = num(o.last_price ?? o.last ?? o.ovrs_futr_prpr); return v > 0 ? v : null; };

// 야후의 연결 선물 이름('Nasdaq 100 Dec 26')에서 월물을 읽어 한국투자증권 종목코드로 바꾼다 —
// 월물이 넘어가는 날짜를 따로 계산하지 않고 야후와 같은 월물을 쓴다(기준가 chartPreviousClose도 같은 월물이다).
const MONTH_CODE = { Jan: 'F', Feb: 'G', Mar: 'H', Apr: 'J', May: 'K', Jun: 'M', Jul: 'N', Aug: 'Q', Sep: 'U', Oct: 'V', Nov: 'X', Dec: 'Z' };
function futCodeOf(root, yahooName) {
  const m = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{2})\b/.exec(yahooName || '');
  return m ? root + MONTH_CODE[m[1]] + m[2] : null;
}

// 설정 창이 부르는 것들 — 상태에는 키 값을 넣지 않는다
function kisStatus() {
  return { set: !!kis, ok: kisLast.ok, error: kisLast.error, at: kisLast.at, fut: kisFut, refreshMs: kis ? KIS_REFRESH_MS : null, vt: vtStatus() };
}
async function kisSetKeys(b, probe = true) {
  const k = String(b?.appKey || '').trim(), s = String(b?.appSecret || '').trim();
  if (!k || !s || k.length > 200 || s.length > 600 || /\s/.test(k + s)) throw new Error('앱키·앱시크릿을 확인해 주세요');
  kis = { appKey: k, appSecret: s };
  kisLast = { ok: null, error: '', at: 0 }; kisFut = null;
  kisTokenFailAt = 0;
  for (const key of [...cache.keys()]) if (/^kis(q|us|nav|pdf):/.test(key)) cache.delete(key);
  kisPersist();
  if (probe) {
    try { await kisToken(); kisLast = { ok: true, error: '', at: Date.now() }; }
    catch (e) { kisLast = { ok: false, error: e.message, at: Date.now() }; }
  }
  return kisStatus();
}
function kisClear() {
  kis = null; kisLast = { ok: null, error: '', at: 0 }; kisFut = null;
  kisPersist();
  return kisStatus();
}

// ---------- 레버리지·인버스·합성: 기초 ETF 바스켓 × 배수로 추정 ----------
async function computeSynthetic(stockCode, baseCode, analysis, basic, levOverride) {
  const nm = basic.stockName;
  const lev = levOverride ?? (/인버스\s?2X/.test(nm) ? -2 : /인버스/.test(nm) ? -1 : /레버리지/.test(nm) ? 2
    : /\(합성/.test(nm) ? 1 : null); // 1배 합성형은 실물 형제 ETF 바스켓 그대로
  if (lev == null) throw new Error(`배수 판별 불가: ${nm}`);

  const base = await computeINav(baseCode, 1);
  for (const k of pdfKeysOf(baseCode)) notePdfKey(stockCode, k); // 기초가 거쳐 온 출처를 모두 잇는다
  // 기초 ETF가 제대로 추적돼야 배수를 곱할 값이 생긴다.
  //  - sumWg 0  → 0으로 나눠 NaN이 화면에 그대로 나간다(실측: KIWOOM 미국달러선물레버리지)
  //  - 반영률 0 → 변동이 0%로 나와 '기준 NAV 그대로'인 가짜 추정이 된다(실측: RISE 국채선물10년인버스)
  //  - 반영률이 낮으면 소수 종목에서 외삽한 오차가 배수만큼 증폭된다(실측: 차이나전기차 8% → 오차 1.2%p)
  const baseCov = base.coveragePct;
  if (base.isOfficial || !(base.sumWg > 0) || !Number.isFinite(base.inavChangePct) || !(baseCov >= 50)) {
    return officialOnly(stockCode, analysis, basic,
      `기초 ETF(${base.etfName})의 구성종목을 충분히 추적할 수 없음(반영률 ${(baseCov || 0).toFixed(0)}%)`);
  }
  // 기초 바스켓 수익률 분해: 현지가격 vs 환율
  // 기여도는 wgBase(정규화 기준)로 나눠야 한다 — 상위10 폴백이면 sumWg(≈50)와 어긋나 2배로 튄다
  const bw = base.wgBase || base.sumWg;
  const localRatio = 1 + (base.domContrib + base.frnContrib) / bw;
  const basketRatio = 1 + base.inavChangePct / bw; // 원화환산 누적
  // 합성형은 PDF가 스왑뿐이라 CU 역산이 불가. 기초 ETF가 최신 기준(재앵커·지연 보정)으로 옮겨졌다면
  // 자기 NAV도 같은 시점으로 맞춘다: ① integration API의 최신 기준가 ② 없으면 전영업일 수익률(D1)로 하루 굴림.
  let navRef = analysis.nav, navAdjusted = false, navRefDate = analysis.navPerformanceReferenceDate;
  if (base.navAdjusted) {
    const ig = await integrationOf(stockCode).catch(() => null);
    const igNav = igNum(ig, 'nav');
    // 본장 중 integration nav는 실시간 iNAV라 기준으로 못 쓴다 — 장외에 저장해 둔 잠정값으로 대체.
    // 잠정값은 프레임 날짜가 기초 ETF의 현재 프레임과 같을 때만(어제 값을 오늘 프레임에 붙이면 하루치 어긋남)
    const frameD = dig8(base.navRefDate);
    const provRec = cache.get(`provnav:${stockCode}`);
    const navAlt = krSession() !== '본장' ? igNav
      : (provRec && Date.now() - provRec.ts < provRec.ttl && provRec.data?.d === frameD ? provRec.data.nav : null);
    if (krSession() !== '본장' && igNav && Math.abs(igNav / analysis.nav - 1) > 0.001) {
      cache.set(`provnav:${stockCode}`, { ts: Date.now(), ttl: 2 * 86400e3, data: { nav: igNav, d: frameD } });
      saveCache();
    }
    if (navAlt && Math.abs(navAlt / analysis.nav - 1) > 0.001) {
      navRef = navAlt; navAdjusted = true; navRefDate = base.navRefDate; // 기초와 같은 최신 영업일
    } else if (base.staleNav && base.navRef !== base.staleNav) {
      // 기초 NAV가 프레임 이동한 비율에 배수를 적용해 자기 NAV를 같은 프레임으로 굴린다
      // (본장 중엔 integration nav가 실시간이라 못 쓰므로 이 경로가 주력)
      navRef = analysis.nav * (1 + lev * (base.navRef / base.staleNav - 1));
      navAdjusted = true; navRefDate = base.navRefDate;
    } else {
      const d1 = analysis.navPerformanceList?.find(x => x.periodTypeCode === 'D1')?.value;
      if (typeof d1 === 'number') { navRef = navRef * (1 + d1 / 100); navAdjusted = true; }
    }
  }
  // 배수는 '원화환산' 지수 수익률에 적용(환율도 L배) — 공식 iNAV 역산으로 검증됨. (H)면 환헤지라 현지수익률만.
  const combined = /\(합성\s*H\)|\(H\)/.test(nm) ? localRatio : basketRatio; // (H)=환헤지
  // ponytail: 일간 복리 리셋 무시(기준 NAV 이후 1거래일 가정) — 주말 낀 구간은 오차 가능
  const inav = navRef * (1 + lev * (combined - 1));
  const mp = await marketPxLive(basic, stockCode), marketPrice = mp.price;
  // 기초의 정규장 이후 세션분에 배수 적용 → 시장가(정규장 종가)와 시점을 맞춘 괴리율
  const sessContrib = lev * (base.sessContrib || 0);
  const inavRegular = inav / (1 + sessContrib / 100);

  return {
    ...base,
    etfName: basic.stockName, code: stockCode,
    issuer: analysis.issuerName, baseIndex: analysis.etfBaseIndex,
    navRef, navRefDate, navAdjusted,
    inav, marketPrice,
    marketChangePct: mp.changePct, marketChange: mp.change, marketOver: mp.over,
    premiumPct: premiumOf(basic, mp, inav, inavRegular, navRef).pct,
    premiumBasis: premiumOf(basic, mp, inav, inavRegular, navRef).basis,
    inavRegular, sessContrib,
    etfClose: etfCloseOf(basic), vsClosePct: etfCloseOf(basic) ? (inav / etfCloseOf(basic) - 1) * 100 : null,
    inavChangePct: (inav / navRef - 1) * 100,
    // 형제 ETF 대체(1배)는 기초의 국내/해외 분해를 그대로 승계, 배수형은 배수 적용.
    // localRatio는 '현지 통화 기준' 수익률이라 국내·해외가 섞여 있다 — 통째로 frnContrib에 넣으면
    // 기초가 전부 국내인 상품에서 국내 변동이 '해외 변동' 칸에 찍힌다
    // (실측 2026-08-24 KODEX 2차전지산업레버리지: 구성종목 25개가 모두 국내인데 해외 -1.20%p).
    // 기초의 국내:해외 비율대로 쪼갠다. 두 몫의 합은 종전과 같다(= lev × (localRatio-1) × 100).
    domContrib: levOverride === 1 ? base.domContrib : lev * (base.domContrib / bw) * 100,
    frnContrib: levOverride === 1 ? base.frnContrib : lev * (base.frnContrib / bw) * 100,
    fxContrib: levOverride === 1 ? base.fxContrib : lev * (combined - localRatio) * 100,
    returns: analysis.returnPerformanceList,
    aum: analysis.totalNav, fee: analysis.totalFee,
    volume: await volumeOf(stockCode),
    note: levOverride === 1
      ? `운용사 PDF를 받을 수 없어(사이트 차단) 같은 상품을 추종하는 ${base.etfName}(${base.code})의 구성종목으로 대체 계산했습니다. 아래 종목은 해당 ETF 구성.`
      : `합성 ETF — 기초 ETF(${base.etfName} ${base.code}) 원화환산 바스켓 × ${lev}배${combined === localRatio ? ' (환헤지)' : ''}로 추정. 아래 종목은 기초 ETF 구성.`,
    asOf: new Date().toISOString(),
  };
}

// ---------- 본체 ----------
async function computeINav(stockCode, depth = 0) {
  // etfAnalysis는 하루 단위 데이터(구성·NAV·성과)라 길게, basic은 시세라 갱신 주기에 맞춰 짧게 캐시
  const [analysis, basic] = await Promise.all([
    getAnalysis(stockCode),
    cached(`ba:${stockCode}`, QUOTE_TTL, () => getJson(`https://m.stock.naver.com/api/stock/${stockCode}/basic`)),
    loadKrDays(), // 거래일 달력 — 6시간 캐시라 실질 비용 없음. 아래 날짜 계산이 공휴일을 건너뛰려면 필요
  ]);
  noteKrStatus(basic.marketStatus); // 공휴일 판정 (ETF는 거래정지가 사실상 없어 시장 상태로 볼 수 있다)
  // 레버리지·인버스·합성형: PDF가 실물 바스켓이 아님(스왑/선물/TRS/레버리지ETF 혼합)
  // → 기초 ETF가 매칭되면 그 바스켓 × 배수로 추정
  if (depth === 0 && /레버리지|인버스|\(합성/.test(basic.stockName || '')) {
    // 국내지수 선물형을 먼저 판정 — 기초 ETF 바스켓(현물)으로 계산하면 선물 베이시스를 놓친다
    // (실측: 급락장에서 선물이 현물보다 1.8%p 더 하락 → 2배 상품은 오차 3.5%)
    const dom = await computeDomesticLev(stockCode, analysis, basic);
    if (dom) return dom;
    const baseCode = await findBaseCode(basic.stockName, stockCode, analysis.etfBaseIndex);
    if (baseCode) return computeSynthetic(stockCode, baseCode, analysis, basic);
    // 기초 ETF를 못 찾으면 여기서 멈춘다. 이런 상품의 PDF는 스왑·TRS·선물이라 실물 바스켓이 아니고
    // (비중 합이 음수이거나 200%이기도 하다) 그대로 계산하면 전혀 다른 값이 나온다.
    // 실측 — 423920: 비중 합 -47.8%, 반영률 -35.2%, 괴리율 +30.8%.
    // 전수 점검(179종목) 결과 이 경로로 내려온 것 중 쓸 만한 추정치는 하나도 없었다.
    return officialOnly(stockCode, analysis, basic, '레버리지·인버스·합성형이라 PDF가 스왑·선물로 구성됨');
  }

  const [issuerKey, adapter] = adapterOf(analysis.issuerName);
  let pdf, skipped = false;
  try {
    if (!adapter) throw new Error(`지원하지 않는 운용사: ${analysis.issuerName || '알 수 없음'}`);
    if (issuerBlocked(issuerKey)) { skipped = true; throw new Error(`${issuerKey} 자료를 오늘 받을 수 없음(차단)`); }
    pdf = await adapter.pdf(stockCode);
  } catch (e) {
    // 건너뛰어서 던진 것까지 다시 기록하면 차단 기한이 매번 새로 쓰여(24시간 → 10분) 계속 재시도한다
    if (!skipped) noteIssuerFail(issuerKey, e);
    // 폴백은 기초 ETF를 계산하는 중(depth 1)에도 필요하다. 예전엔 여기서 바로 throw해서
    // 레버리지 상품의 기초가 KODEX면 운용사 차단 한 번에 전체가 에러로 끝났다.
    // ① FunETF — 전 운용사 전체 PDF(실제 구성종목). 운용사 API와 같은 품질이라 최우선 대체.
    try { pdf = await funetfPdf(stockCode); pdf.altSource = 'FunETF'; }
    catch (e1) {
      // ② 같은 상품의 타 운용사 ETF 바스켓 — 재귀하므로 최상위에서만
      const sib = depth === 0 ? await findSiblingCode(basic.stockName, stockCode).catch(() => null) : null;
      if (sib) return computeSynthetic(stockCode, sib, analysis, basic, 1);
      // ③ 네이버 상위10
      try { pdf = kis ? await kisTop30Pdf(stockCode).catch(() => naverTop10Pdf(stockCode, analysis)) : await naverTop10Pdf(stockCode, analysis); }
      // ④ 그래도 안 되면 추정을 포기하고 KRX 공식 iNAV만 보여준다.
      //    대체 경로가 왜 실패했는지도 함께 남긴다 — 첫 실패만 적어 두면 나중에 원인을 못 찾는다
      //    (실측 2026-08-12 08:24 PLUS 글로벌HBM반도체가 이 상태였는데 이유가 화면에 없었다).
      catch (e2) { return officialOnly(stockCode, analysis, basic, `${e.message} · 대체 자료도 실패(${e1.message})`); }
    }
  }
  const rebal = notePdfSet(stockCode, pdf); // 리밸런싱 감지(설명은 notePdfSet 주석에)
  // 추적 상한은 시세 조회 비용에 맞춰 국내/해외를 따로 잡는다.
  // 국내는 토스 배치 1회(정규장) → 사실상 전량 추적 가능. 해외는 야후 종목별 호출이라 상위 비중만.
  // (코스닥150 같은 국내 다종목 ETF의 반영률이 78%에 머물던 원인)
  const isKrCode = jm => /^\d{6}$/.test(jm) || /^KR7\d{9}$/.test(jm);
  // 정규장엔 묶음 조회(한국투자증권·토스)라 넉넉히, 그 밖엔 네이버 개별 조회라 보수적으로.
  // 토스가 막혀 있고 한국투자증권 키도 없으면 정규장도 네이버 개별 조회라 같은 상한을 쓴다
  // (그대로 두면 ETF 하나에 네이버를 400번 동시에 부른다).
  const batchOk = kis || Date.now() - tossDownAt > 30 * 60e3;
  const MAX_KR = krSession() === '본장' && batchOk ? 400 : 100;
  const MAX_FRN = MAX_FRN_TRACK;
  const byWg = [...pdf.list].sort((a, b) => b.wg - a.wg);
  let nKr = 0, nFrn = 0;
  const trackable = new Set();
  for (const r of byWg) {
    if (isKrCode(r.jm || '')) { if (nKr++ < MAX_KR) trackable.add(r); }
    else if (nFrn++ < MAX_FRN) trackable.add(r);
  }
  const holdings = await Promise.all(pdf.list.map(async r => ({
    ...r, valRef: r.valAm,
    t: trackable.has(r) ? await resolveTicker(r.jm, r.name).catch(() => null) : null,
  })));

  // 시세 일괄 조회
  const fxCurs = [...new Set(holdings.filter(h => h.t && h.t.cur !== 'KRW').map(h => h.t.cur))];
  const krCodes = holdings.filter(h => h.t?.src === 'kr').map(h => h.t.sym);
  const yahooSyms = holdings.filter(h => h.t?.src === 'yahoo').map(h => h.t.sym);
  const [fxArr, krMap, ...yq] = await Promise.all([
    Promise.all(fxCurs.map(c => yahooQuote(`${c}KRW=X`))),
    krCodes.length ? krQuotes(krCodes) : {},
    ...yahooSyms.map(s => yahooQuote(s).catch(() => null)),
  ]);
  const fx = Object.fromEntries(fxCurs.map((c, i) => [c, fxArr[i]]));
  const yMap = Object.fromEntries(yahooSyms.map((s, i) => [s, yq[i]]));

  // 국내 ETF를 구성종목으로 담은 경우 — ETF는 시간외(NXT 프리·애프터, KRX 애프터마켓)에서 거래되지 않아 장외에는
  // 정규장 종가에 멈춰 있지만, 그 ETF의 바스켓은 시간외에도 움직인다. 그 ETF를 직접 계산해 나온 장외 변동
  // (sessContrib)을 종가에 얹어 추정한다(사용자 요청 2026-11-09: KIWOOM 코스닥150커버드콜액티브가 담은
  // KIWOOM 코스닥150 10.98%가 프리마켓 내내 +0.00%로 남았다).
  // 최상위 계산에서만 한다(재귀 없음). 레버리지·인버스·합성형은 PDF로 계산하면 안 되므로 뺀다.
  // 추적이 안 돼 공식 iNAV로 물러난 ETF(채권형 등)는 장외 변동을 모르므로 종가 그대로 둔다.
  if (depth === 0 && krSession() !== '본장') {
    const etfCodes = new Set((await etfList().catch(() => [])).map(x => x.code));
    const held = holdings.filter(h => h.t?.src === 'kr' && h.wg >= 1 && etfCodes.has(h.t.sym)
      && krMap[h.t.sym]?.regClose > 0 && !/레버리지|인버스|합성/.test(h.name || ''));
    await Promise.all(held.map(async h => {
      const sub = await computeINav(h.t.sym, 1).catch(() => null);
      if (!sub || sub.isOfficial || !Number.isFinite(sub.sessContrib)) return;
      const q = krMap[h.t.sym];
      krMap[h.t.sym] = { ...q, last: q.regClose * (1 + sub.sessContrib / 100), session: '추정' };
    }));
  }

  // 미국 종목: 야후가 휴장인 시간대(주간거래)엔 토스 시세로 대체
  const usHolds = holdings.filter(h => h.t?.src === 'yahoo' && h.t.cur === 'USD'
    && ['휴장', '장마감'].includes(yMap[h.t.sym]?.session)); // 장마감(당일 거래 있었음)도 주간거래 대상
  if (usHolds.length && kis && usDaySession()) {
    const top = [...usHolds].sort((a, b) => b.wg - a.wg).slice(0, KIS_DAY_MAX);
    await Promise.all(top.map(async h => {
      const q = yMap[h.t.sym];
      const v = await kisUsDay(h.t.sym, q?.exch).catch(() => null);
      if (v) yMap[h.t.sym] = { ...q, last: v, session: '주간' };
    }));
  } else if (usHolds.length) {
    try {
      const codes = await Promise.all(usHolds.map(h => tossCodeOf(h.t.sym).catch(() => null)));
      const codeMap = {};
      usHolds.forEach((h, i) => { if (codes[i]) codeMap[h.t.sym] = codes[i]; });
      const valid = Object.values(codeMap);
      if (valid.length) {
        const tp = await tossPrices(valid);
        const day = usDaySession();
        for (const [sym, code] of Object.entries(codeMap)) {
          const p = tp[code];
          if (!p || !p.close) continue;
          const q = yMap[sym];
          yMap[sym] = { ...q, last: p.close, regClose: p.base || q.regClose, session: day ? '주간' : '휴장' };
        }
      }
    } catch (e) { /* 주간거래 시세 실패 시 야후 마지막 체결가 유지 */ }
  }

  // 미국 정규장 — 키가 있으면 체결가를 한국투자증권 시세로 바꾼다. 기준가·세션은 야후 그대로.
  if (kis) {
    const top = holdings.filter(h => h.t?.src === 'yahoo' && h.t.cur === 'USD' && yMap[h.t.sym]?.session === '본장')
      .sort((a, b) => b.wg - a.wg).slice(0, KIS_DAY_MAX);
    await Promise.all(top.map(async h => {
      const q = yMap[h.t.sym];
      const v = await kisUsDay(h.t.sym, q?.exch, KIS_REG_EX).catch(() => null);
      if (v) yMap[h.t.sym] = { ...q, last: v };
    }));
  }

  const quoteOf = h => h.t ? (h.t.src === 'kr' ? krMap[h.t.sym] : yMap[h.t.sym]) : null;

  const navD = dig8(analysis.navPerformanceReferenceDate);

  // 평가금액 미제공 운용사(PLUS): 전일종가×수량 근사는 해외장이 새 세션을 열면 한 칸 밀리고,
  // 주말엔 두 세션까지 밀린다(실측 2026-08-02: 글로벌HBM 442580 해외 -2.1%p vs 실제 +11%).
  // 기준 NAV 날짜 직전의 확정 일봉 종가 × 그 시점 환율로 기준액을 만들어 시점을 고정한다.
  const noRef = holdings.filter(h => h.t && !h.valRef && h.qty && h.t.cur !== 'KRW' && h.t.src === 'yahoo');
  if (noRef.length && navD) {
    await Promise.all(noRef.map(async h => {
      const days = await dailyCloses(h.t.sym).catch(() => null);
      const bar = days && [...days].reverse().find(x => dig8(x.d) < navD);
      if (!bar) return;
      const fxBar = await fxFixOf(h.t.cur, bar.d).catch(() => null);
      if (!fxBar) return;
      h.valRef = h.qty * bar.c * fxBar;
    }));
  }

  // PDF에 내포된 기준환율을 역산 (통화별 중앙값).
  // 야후 환율의 chartPreviousClose는 외환 일봉 경계(23:00 UTC)라 "어제 한국장 마감" 시점이 아니다
  // (실측: 4일 전 값이 오기도 함). PDF 평가금액은 운용사가 실제로 쓴 환율을 품고 있으므로 그게 정답.
  let { fxRef, fxRefDate } = await resolveFxRef(holdings, quoteOf);

  // ---------- 기준 NAV 확정 ----------
  // 네이버의 nav 날짜 라벨(navPerformanceReferenceDate)은 아침에 값보다 먼저 갱신되기도 해 믿을 수 없다
  // (실측 2026-08-03 아침: 라벨은 07-31인데 값은 목요일 NAV 그대로 → PLUS 괴리 +12%로 표시).
  // 그래서 라벨이 아니라 데이터로 판정한다: CU 라운드 검사가 실패했거나 integration nav가 2% 이상
  // 다르면 igNav를 후보에 넣어 다시 채점하고, 현재 바스켓과 라운드로 맞아떨어지는 쪽을 쓴다.
  const targetD = navTargetD();
  const nextBizYmd = b => dotYmd(bizStep(b, +1)); // basis 다음 거래일 — 그 basis와 짝이 되는 NAV 날짜
  const kisNav = kis ? await kisEtfPrevNav(stockCode).catch(() => null) : null;
  let navInfo = resolveNavRef(analysis, pdf.list, kisNav ? [kisNav] : [], pdf.cashAm);
  let navRefDateOut = analysis.navPerformanceReferenceDate;
  const ig0 = await integrationOf(stockCode).catch(() => null);
  const igNavG = igNum(ig0, 'nav') || null;
  const pdfHasValAm = pdf.list.some(r => r.valAm > 0);
  const curBasis0 = Object.entries(fxRefDate).filter(([c]) => c !== 'JPY').map(([, d]) => dig8(d)).sort().pop()
    || dig8(fxRefDate.JPY);
  const targetBasis = await (async () => { // 목표 basis = targetD 직전의 확정 해외 종가일
    if (!curBasis0) return null;
    let best = null;
    const top = holdings.filter(h => h.t?.src === 'yahoo' && quoteOf(h)?.last).sort((a, b) => b.wg - a.wg).slice(0, 3);
    for (const h of top) {
      const days = await dailyCloses(h.t.sym).catch(() => null);
      const d = days && [...days].reverse().find(x => dig8(x.d) < targetD);
      if (d && (!best || dig8(d.d) > best)) best = dig8(d.d);
    }
    return best;
  })();
  // integration nav의 의미는 시간대에 따라 다르다(실측):
  //  - 본장(09:00~15:30): 실시간 iNAV — 계속 움직이므로 기준 NAV로 쓰면 안 된다
  //    (실측 2026-08-03 장중: PLUS가 장중 iNAV를 기준 삼아 괴리 +5.8%로 오표시)
  //  - 장외: 직전 마감(15:30) 시점 값으로 얼어 있음 → '잠정 기준 NAV'로 쓴다.
  //    장마감 후엔 이 잠정 NAV 기준으로 계산하고, 다음 영업일 공식 기준가가 나오면 자동 교체된다.
  //    본장 중에 기준이 필요하면 장외 시간에 저장해 둔 값(provnav)을 쓴다.
  const inKrMarket = krSession() === '본장';
  const provRec = cache.get(`provnav:${stockCode}`);
  // 저장해 둔 잠정 NAV는 그 프레임 날짜가 지금 목표 프레임과 같을 때만 쓴다 —
  // 다음 날 아침 본장에서 어제 잠정값을 오늘 프레임에 붙이면 하루치가 통째로 어긋난다
  // (실측 2026-08-04 09:29: 레버리지 기준 NAV가 어제 값 그대로 → 괴리 +7%로 표시)
  const expFrame = curBasis0 ? dig8(nextBizYmd(curBasis0)) : targetD;
  const provNav = provRec && Date.now() - provRec.ts < provRec.ttl
    && provRec.data?.d === expFrame ? provRec.data.nav : null;
  const refNavAlt = !inKrMarket ? igNavG : provNav;
  // 바스켓이 이미 최신 basis일 때만 NAV를 단독 교체한다 — 낡은 바스켓에 최신 NAV를 붙이면 짝이 어긋난다.
  // (낡은 바스켓은 아래 재앵커가 NAV와 함께 통째로 옮긴다)
  const basketCurrent = !targetBasis || !curBasis0 || curBasis0 >= targetBasis;
  if (basketCurrent && refNavAlt && (!navInfo.cuShares || Math.abs(refNavAlt / navInfo.navRef - 1) > 0.02)) {
    if (pdfHasValAm) {
      const retry = resolveNavRef(analysis, pdf.list, [refNavAlt], pdf.cashAm);
      if (retry.fresh) {
        navInfo = { ...retry, staleNav: analysis.nav, prov: true };
        if (curBasis0) navRefDateOut = nextBizYmd(curBasis0);
      }
    } else if (Math.abs(refNavAlt / navInfo.navRef - 1) > 0.02) {
      // 평가금액 없는 PDF(PLUS)는 CU 검사가 불가 — 2% 이상 다르면 잠정 NAV를 신뢰한다.
      navInfo = { navRef: refNavAlt, adjusted: true, staleNav: navInfo.navRef, prov: true };
      if (curBasis0) navRefDateOut = nextBizYmd(curBasis0);
    }
  }

  // ---------- 기준 시점 통일(재앵커) ----------
  // 운용사마다 PDF 갱신 시차가 있어(예: 미래에셋은 주말에 다음 거래일 PDF를 미리 올리고 삼성은 안 올림)
  // 같은 지수 ETF끼리 기준 NAV 날짜가 갈리고, 환율·해외 변동이 서로 다른 구간을 재게 된다.
  // 발동 조건은 날짜 라벨이 아니라 「해외 종가 기준일(basis)이 목표보다 낡았는가」 — 데이터만 본다.
  // 결과는 CU 라운드/바스켓 정합 검사로 검증 — 실패하면 원래 짝 유지.
  // 장외에는 구성과 무관하게 '마감 잠정 프레임'으로 옮긴다(아직 안 옮겼다면).
  // 예전엔 국내 전용(!curBasis0)만 대상이었는데, 해외 ETF도 해외 종가일이 그대로여도
  // (미국장이 아직 안 열려 마지막 확정 종가가 어제와 같은 경우) 환율 기준이 15:30 스팟으로 바뀐다.
  // 안 옮기면 '어제 기준가 vs 오늘 종가'를 비교해 괴리율이 하루치만큼 튄다
  // (실측 2026-08-04 18시 ACE 미국빅테크TOP7: 우리 +3.33% vs 공식 +0.06%).
  const provFrame = !inKrMarket && igNavG && dig8(navRefDateOut) && dig8(navRefDateOut) < targetD;
  reanchor: if ((curBasis0 && targetBasis && curBasis0 < targetBasis) || provFrame) {
    // 새 프레임의 기준 NAV 후보:
    //  - 장외: 얼어 있는 마감 iNAV(잠정) — 검증 통과 시 채택
    //  - 본장: integration nav는 해외 100% ETF에선 하루 고정(전일 해외종가×당일 고시환율 = 당일 기준가,
    //    실측: 토스 표기 NAV와 일치)이라 검증 통과 시 채택. 혼합형은 국내 레그 때문에 실시간으로
    //    움직여 검증에서 걸러진다 → 검증된 전일 NAV를 바스켓 변동으로 굴린 재구성값으로 대체
    //    (기준가 = 총액/CU/(1-현금) 이므로 navNew = navOld × 총액비 — 정의상 성립).
    const igNav = igNavG;
    // 국내 종목은 valRef가 없어도 '전일종가' 기준이 암묵 기준액이므로 함께 옮긴다(혼합 ETF·PLUS)
    const trackedHs = holdings.filter(h => h.t && quoteOf(h)?.last > 0
      && (h.valRef > 0 || (h.t.cur === 'KRW' && quoteOf(h).prevClose > 0)));
    if (!trackedHs.length) break reanchor;
    const oldRefOf = h => h.valRef ?? h.qty * quoteOf(h).prevClose;
    const newRef = new Map();
    await Promise.all(trackedHs.map(async h => {
      const q = quoteOf(h);
      if (h.t.cur === 'KRW') {
        // 국내 기준 종가: 본장 중엔 전일종가(당일 기준가 프레임), 장외엔 오늘 종가(잠정 프레임)
        const px = inKrMarket ? q.prevClose : q.regClose;
        if (px > 0) newRef.set(h, h.qty * px);
        return;
      }
      if (h.t.src !== 'yahoo') return;
      const days = await dailyCloses(h.t.sym).catch(() => null);
      const bar = days && [...days].reverse().find(x => dig8(x.d) < targetD);
      if (!bar) return;
      // 환율 기준: 잠정(마감 iNAV) 프레임은 마감 15:30 시점 스팟 — 마감 이후 환율 변동이
      // 그 시점부터 측정되도록. 본장(당일 기준가) 프레임은 고시환율(다른 ETF 역산값 우선).
      // ⚠ 기준일은 미국 종가일(bar.d)이 아니라 목표 프레임의 한국 날짜(targetD)다 —
      // 한국 8/6 기준가는 '미국 8/5 종가 × 8/6 고시환율'로 만들어진다. bar.d로 부르면 하루 밀려
      // 환율 변동이 통째로 어긋난다(실측 2026-08-06: 1,433.75가 잡혀 iNAV가 공식 대비 −1.2%).
      const fix = !inKrMarket
        ? await fxCloseSpot(h.t.cur, targetD).catch(() => fxFixOf(h.t.cur, targetD)).catch(() => null)
        : await fxFixOf(h.t.cur, targetD).catch(() => null);
      if (fix) newRef.set(h, h.qty * bar.c * fix);
    }));
    // 일봉을 못 구한 종목이 소수(비중 2% 이하)면 그 종목만 빼고 진행 — 일시적 야후 실패로
    // 전체 이동이 무산되던 문제(실측: 100종목 ETF에서 1종목 실패로 프레임 갱신 불발)
    const missWg = trackedHs.filter(h => !newRef.has(h)).reduce((s, h) => s + h.wg, 0);
    if (missWg > 2) break reanchor;
    const movedHs = trackedHs.filter(h => newRef.has(h));
    const oldSum = movedHs.reduce((s, h) => s + oldRefOf(h), 0);
    const newSum = movedHs.reduce((s, h) => s + newRef.get(h), 0);
    // ⚠ 추적분(주식) 변동률을 NAV 전체에 곱하면 안 된다 — 시세 소스가 없는 채권·현금은 그 사이
    // 변동을 알 수 없어 0으로 둬야 한다. 곱해 버리면 채권까지 주식처럼 움직인 셈이 된다
    // (실측 2026-09-07 RISE 삼성전자SK하이닉스채권혼합50: 주식 +6.97%가 그대로 곱해져 기준 NAV가
    //  13,226.55 → 14,148, 공식값 13,675.89 대비 +3.5%. 순자산 대비 주식 비중(50.08%)만큼만
    //  굴리면 13,688로 공식값과 0.09% 차이다).
    // 시세를 매길 수 있는 자산(t 있음)은 조회 실패분까지 함께 굴린다 — 그쪽은 외삽이 맞다.
    // ⚠ 선언이 아래 사용처보다 뒤로 가면 TDZ로 조용히 깨진다(이 파일에서 이미 한 번 당했다).
    const priceableWg = holdings.filter(h => h.t).reduce((s2, h) => s2 + h.wg, 0) / 100;
    const rollRatio = priceableWg > 0 ? 1 + priceableWg * (newSum / oldSum - 1) : newSum / oldSum;
    // PDF 총액을 새 시점으로 환산해 CU 좌수 역산 (평가금액 없는 PDF는 추적분 합으로 대신)
    const totalNew = (pdf.list.reduce((s, r) => s + (r.valAm || 0), 0) || oldSum) * rollRatio;
    // PDF가 순자산의 일부만 담는 상품(채권혼합)에서 (1−현금)을 쓰면 아래 두 검증이 모두 어긋난다
    // (실측 0186S0: cuEst 29,447 vs 실제 CU 50,000 → 검증 실패 후 재구성값이 공식 대비 +2.8%)
    const share = pdfShare(pdf.list, analysis);
    const basketChg = rollRatio - 1;
    let adoptNav = null, cuOk = false, cuEst = null, prov = !inKrMarket;
    if (igNav && Math.abs(igNav / navInfo.navRef - 1) <= 0.001) {
      // 이미 사실상 같은 값 — 검증할 게 없으니 공식값을 그대로 쓴다.
      // 예전엔 이 경우를 건너뛰어 아래 재구성(굴림)으로 갔는데, 그게 오히려 어긋났다
      // (실측 448330: igNav 16,913.64와 0.017% 차이인데 굴려서 16,935.80 → 괴리 −0.21%, 정답 −0.08%).
      adoptNav = { navRef: igNav };
    } else if (igNav) {
      // igNav 검증 ①: CU 좌수 라운드 ②: 두 시점 사이 바스켓 변동 ≒ NAV 변동
      cuEst = totalNew / (igNav * share);
      const cu = CU_ROUND.reduce((b, x) => Math.abs(x / cuEst - 1) < Math.abs(b / cuEst - 1) ? x : b);
      cuOk = Math.abs(cu / cuEst - 1) <= 0.015;
      const navChg = (igNav / navInfo.navRef - 1) / share;
      if (cuOk || Math.abs(basketChg - navChg) < 0.01) adoptNav = { navRef: igNav, cuShares: cuOk ? cu : undefined, cuEst: cuOk ? cuEst : undefined };
    }
    if (!adoptNav && !pdfHasValAm && igNav && inKrMarket) {
      // 평가금액 없는 PDF(PLUS)는 전일 NAV를 검증할 수 없어 굴림도 못 믿는다(실측: 네이버 nav가
      // 마감 iNAV 값으로 churn → 굴린 결과가 토스 기준가와 +4.4% 어긋남).
      // 대신 KRX 실시간 iNAV에서 국내 레그의 당일 변동분을 걷어내면 당일 기준가가 나온다
      // (KRX iNAV = 당일기준가 × (1 + 국내 당일변동 기여) — 해외 레그·환율은 하루 고정이므로).
      // 급변장에선 캐시된 iNAV와 지금 시세의 시점이 어긋나므로 iNAV를 새로 받아 짝을 맞춘다.
      const igF = await (kis ? kisEtfAsIg(stockCode) : Promise.reject()).catch(() => naverIg(stockCode)).catch(() => null);
      const igNavF = igNum(igF, 'nav') || igNav;
      const domLive = movedHs.filter(h => h.t.cur === 'KRW').reduce((s, h) => {
        const q = quoteOf(h); return s + h.wg * (q.last / q.prevClose - 1);
      }, 0);
      adoptNav = { navRef: igNavF / (1 + domLive / 100) };
      prov = false;
    }
    if (!adoptNav) {
      // 검증된 전일 NAV를 바스켓 변동으로 굴린 재구성(혼합형 본장 중 등). 평가금액 있는 PDF는
      // 전일 NAV가 CU 검증됐을 때만 — 안 됐으면 어긋난 값을 증폭시킬 뿐이다.
      // CU 검증이 안 됐으면 굴리지 않는다 — 어긋난 값을 증폭시킬 뿐이다. 다만 장외에 프레임을
      // 낡은 채로 두는 것도 나쁘다(하루 어긋난 기준과 오늘 종가를 비교하게 된다) → 그때는 공식
      // 잠정 NAV로 프레임만 맞춘다(실측 2026-09-07 KODEX 골드선물(H): 선물·달러선물이 sumWg
      // 118%라 CU 역산이 안 돼 9/4 NAV 25,185.65가 남아 괴리 -2.15%. 오늘 공식 24,837.14로
      // 맞추면 -0.77%다).
      const canRoll = pdfHasValAm ? !!navInfo.cuShares : !inKrMarket;
      if (!canRoll) {
        if (!inKrMarket && igNav) { navInfo = { navRef: igNav, adjusted: true, staleNav: navInfo.navRef, prov: false }; navRefDateOut = dotYmd(targetD); }
        break reanchor;
      }
      const rolled = navInfo.navRef * rollRatio;
      // 굴림은 어디까지나 추정이다. 장외에는 공식 잠정 NAV(igNav)가 있으니, 굴림값이 그것과 크게
      // 벌어지면 공식을 쓴다 — 평가금액 없는 PDF(PLUS)는 CU 검증이 불가해 위 검사가 늘 실패하고,
      // 그때 굴림값을 그대로 쓰면 앞 단계의 NAV 교체와 이중으로 적용된다
      // (실측 2026-09-07 15:47 PLUS 글로벌HBM반도체: 공식 9/4 96,481 → igNav 채택 99,467 →
      //  재앵커 ×1.0605 = 105,486. 공식 오늘값 102,075 대비 +3.34%, 괴리율이 -2.84%로 벌어졌다).
      adoptNav = (!inKrMarket && igNav && Math.abs(rolled / igNav - 1) > 0.01)
        ? { navRef: igNav } : { navRef: rolled };
      prov = false;
    }
    for (const h of movedHs) h.valRef = newRef.get(h);
    navInfo = { ...adoptNav, adjusted: true, staleNav: navInfo.navRef, prov };
    navRefDateOut = dotYmd(targetD);
    ({ fxRef, fxRefDate } = await resolveFxRef(holdings, quoteOf)); // 새 기준액으로 환율 기준 재역산
  }
  // 장외에서 잠정 NAV를 채택했으면 저장 — 다음 본장 중에도 같은 기준을 유지하기 위해
  if (navInfo.prov && !inKrMarket && igNavG) {
    cache.set(`provnav:${stockCode}`, { ts: Date.now(), ttl: 2 * 86400e3, data: { nav: igNavG, d: targetD } });
    saveCache();
  }
  const navRef = navInfo.navRef;

  // ---------- 기준 정합 보정(통화 공통) ----------
  // 정의상 기준 시점의 iNAV는 공식 NAV와 같아야 하는데, PDF 평가환율(아침 최초고시)과 기준가 산정
  // 환율이 다른 날이 있다 — 실측 2026-07-31: 원화가 하루 새 0.7% 움직여 서로 다른 운용사 두 곳의
  // CU 역산이 똑같이 +0.45% 어긋남(NAV 내포 환율 ≈ 1430.4 vs PDF 1424).
  // CU 좌수가 라운드 숫자라는 사실에서 어긋남(fit)을 잴 수 있지만, 종목별로 그대로 적용하면
  // 펀드 고유 잡음(보수·미수금)까지 흡수해 종목 간 일관성이 깨진다(실측: 괴리 군집 ±0.05→±0.2).
  // 그래서 단일 통화가 지배적인 ETF의 fit만 표본으로 모아 통화·기준일별 중앙값을 만들고,
  // 그 공통값을 모든 ETF에 똑같이 적용한다 — 중심은 NAV에 맞고 상대 비교는 흐트러지지 않는다.
  // 기준 NAV의 성격(확정 기준가 s / 마감 iNAV 잠정 p)에 따라 내포 환율이 다르므로 표본을 분리한다
  // (기준가=아침 최초고시, 마감 iNAV=15:30 스팟 — 섞으면 중앙값이 오염된다)
  const navSrc = navInfo.prov ? 'p' : 's';
  // 표본 칸은 '한국 기준일'로 가른다. 미국 종가일(fxRefDate)로 가르면 어제와 오늘 표본이 같은 칸에
  // 섞여, 지난 환율이 오늘 기준을 끌어당긴다(실측 2026-08-06: 1,416.6이 1,433.95로 밀려 iNAV −1.1%).
  const navFixKey = (cur, src) => `navfix:${cur}:${dig8(navRefDateOut)}:${src}`;
  const fit = navInfo.cuShares && navInfo.cuEst ? navInfo.cuShares / navInfo.cuEst : null;
  const wgByCur = {};
  for (const h of holdings) if (h.t && h.valRef > 0) wgByCur[h.t.cur] = (wgByCur[h.t.cur] || 0) + h.wg;
  const totW = Object.values(wgByCur).reduce((s, x) => s + x, 0);
  const domCur = Object.entries(wgByCur).filter(([c]) => c !== 'KRW').sort((a, b) => b[1] - a[1])[0];
  // 보정에 쓸 표본은 '이번 계산 결과를 넣기 전'의 것이어야 한다. 넣고 나서 읽으면 표본이 자기 하나뿐일 때
  // s = fit이 되어, CU 역산 오차를 그대로 기준액에 되돌려 넣는 자기참조가 된다
  // (실측 2026-08-06 ACE 미국빅테크TOP7 Plus: 환율 기준을 고쳐도 1,433.55로 되돌아와 iNAV가 공식 대비 −1.1%).
  const priorFix = {};
  for (const cur of Object.keys(fxRefDate)) {
    const rec = cache.get(navFixKey(cur, navSrc));
    if (rec && Date.now() - rec.ts < rec.ttl && rec.data.length) priorFix[cur] = medOf(rec.data);
  }
  // 기준 NAV를 우리가 재구성한 경우(재앵커·지연 보정)에는 fit이 환율 차이가 아니라 그 재구성 오차를
  // 담는다 — 그걸 표본에 넣으면 환율 보정이 엉뚱한 값을 따라간다. 공식 기준가를 그대로 쓸 때만 모은다.
  if (fit && !navInfo.adjusted && Math.abs(fit - 1) < 0.015 && domCur && domCur[1] / totW > 0.9
      && fxRef[domCur[0]] && fxRefDate[domCur[0]]) {
    const key = navFixKey(domCur[0], navSrc);
    const samples = (cache.get(key)?.data || []).slice(-14);
    samples.push(fxRef[domCur[0]] * fit);
    cache.set(key, { ts: Date.now(), ttl: 7 * 86400e3, data: samples });
    saveCache();
  }
  let refit = false;
  for (const cur of Object.keys(fxRefDate)) {
    const navFix = priorFix[cur] ?? null;
    if (!navFix || !fxRef[cur]) continue;
    const s = navFix / fxRef[cur];
    if (Math.abs(s - 1) < 0.0005 || Math.abs(s - 1) > 0.015) continue;
    for (const h of holdings) if (h.t?.cur === cur && h.valRef > 0) { h.valRef *= s; refit = true; }
  }
  if (refit) ({ fxRef, fxRefDate } = await resolveFxRef(holdings, quoteOf)); // 보정된 기준액으로 재역산

  let sumContrib = 0, sumWg = 0, coveredWg = 0, trackableWg = 0, up = 0, down = 0;
  let domContrib = 0, frnContrib = 0, fxContrib = 0, sessContrib = 0;
  let wDom = 0, wFrn = 0, fxPure = 0; // 부분별 변동률 계산용(가중치·순수 환율 변동)
  const rows = holdings.map(h => {
    sumWg += h.wg;
    // 시세 소스가 잡힌 자산만 외삽 대상이다 — 채권·현금은 애초에 t(소스 매핑)가 없다.
    // 주식인데 시세를 못 받은 것은 t가 있으므로 외삽으로 메꿔진다(종전과 같다).
    if (h.t) trackableWg += h.wg;
    const q = quoteOf(h);
    if (!q || !q.last) return { ...base(h), tracked: false };
    const fxNow = h.t.cur === 'KRW' ? 1 : fx[h.t.cur]?.last;
    if (!fxNow) return { ...base(h), tracked: false };
    coveredWg += h.wg;
    // 평가금액 미제공 운용사(PLUS): 전일종가×수량으로 기준액 근사 — 해외장 야간엔 1세션 오차 가능
    const valRef = h.valRef ?? h.qty * q.prevClose * (h.t.cur === 'KRW' ? 1 : fx[h.t.cur].prevClose);
    const ratio = h.qty * q.last * fxNow / valRef; // 기준 평가액 대비 현재 가치
    const contrib = h.wg * (ratio - 1);              // iNAV 기여(%p)
    sumContrib += contrib;
    ratio >= 1 ? up++ : down++;
    // 환율 변동은 PDF 기준환율(= 어제 한국장 마감 시점) 대비로 계산
    const fxRatio = h.t.cur === 'KRW' ? 1 : fxNow / (fxRef[h.t.cur] || fx[h.t.cur].prevClose);
    if (h.t.cur === 'KRW') { domContrib += contrib; wDom += h.wg; }
    else {
      frnContrib += h.wg * (ratio / fxRatio - 1); fxContrib += h.wg * (ratio - ratio / fxRatio);
      wFrn += h.wg; fxPure += h.wg * (fxRatio - 1);
    }
    // 등락률 분리: 정규장 마감 기준(전일종가→정규장종가) + 진행 중 세션(정규장종가→현재가)
    // 정규장 진행 중이면 분리 불필요 → 하나만
    const inReg = q.session === '본장';
    const reg = q.regClose || q.prevClose;
    // 세션이 끝났어도(예: 국내 시간외가 18:00에 닫힌 뒤) 마지막 체결가는 정규장 종가와 다르고,
    // 그 차이는 여전히 '정규장 이후 변동'이다. 세션 종료를 이유로 버리면 18:00을 넘기는 순간
    // 세션분이 0으로 접혀 괴리율 시점 보정과 레버리지 굴림이 함께 죽는다(실측 2026-08-05 19:20).
    // 시간외 체결이 없던 종목은 last === reg이므로 자동으로 0이 된다.
    // 시간외 세션이 열려 있으면 변동이 0이어도 보여준다 — '아직 안 움직였다'와 '애프터마켓에서
    // 거래되지 않는 종목이다'는 다른 정보다(사용자 지적). 세션이 닫힌 뒤(장마감)에는 종전대로
    // 정규장 종가와 다를 때만 표시한다.
    const inOver = q.session === '애프터' || q.session === '프리';
    const sessPct = (!inReg && reg && (inOver || q.last !== reg)) ? (q.last / reg - 1) * 100 : null;
    // 괴리율 시점 보정은 국내 시간외만. 미국 주간거래·프리는 한국 정규장 시간대와 겹쳐
    // ETF 종가에 이미 반영돼 있어 제거하면 오히려 어긋난다(실측 확인).
    if (sessPct != null && h.t.cur === 'KRW') sessContrib += h.wg * sessPct / 100;
    // 국내 프리장(오늘 정규장 시작 전)엔 '정규장 등락'이 어제종가÷어제종가=0%로 계산되는
    // 무의미한 값 — 데이터 없음(—)으로 표시한다. 미국 프리는 전일 정규장 등락이라 실제 데이터.
    // 개장 전 추정 ETF도 같다 — 등락은 아직 없고 추정분은 세션 변동 칸에만 나온다.
    const noRegYet = h.t.src === 'kr' && (q.session === '프리' || (q.session === '추정' && KR_PREOPEN.includes(krSession())));
    return {
      ...base(h), tracked: true, sym: h.t.sym, cur: h.t.cur,
      price: q.last, session: q.session,
      changePct: noRegYet ? null : (inReg ? q.last / q.prevClose : reg / q.prevClose) * 100 - 100,
      sessPct,
      trackPct: ratio * 100 - 100,
    };
  });
  function base(h) { return { name: h.name, jm: h.jm, qty: h.qty, wg: h.wg }; }


  // 한 종목도 시세를 못 구했으면 외삽할 바닥이 없다. 그대로 두면 변동 0%가 나와
  // '기준 NAV = 현재 iNAV'인 가짜 추정이 된다(실측: 인도·베트남 주식, 채권형).
  if (!(coveredWg > 0)) {
    return officialOnly(stockCode, analysis, basic,
      `구성종목 ${rows.length}개 중 실시간 시세를 구할 수 있는 종목이 없음`);
  }
  // 상위10 폴백은 바스켓의 일부만 보고 나머지를 외삽한다 — 반영률이 낮으면 오차가 그대로 커진다
  // (실측: TIGER 코스닥150을 상위10만으로 계산하면 반영률 33%에 변동 +6.1%. 실제와 무관한 숫자).
  // 기초 ETF 반영률 하한(50%)과 같은 기준을 적용하고, 못 미치면 공식 iNAV로 물러난다.
  if (pdf.partial && coveredWg < 50) {
    return officialOnly(stockCode, analysis, basic,
      `운용사 PDF를 받을 수 없고 네이버 상위 ${pdf.list.length}종목의 비중 합이 ${coveredWg.toFixed(0)}%뿐임`);
  }
  // 부분별 '변동률'(가중평균) — 기여도(%p)와 달리 해외비중에 희석되지 않아,
  // 같은 통화를 추종하면 어떤 ETF든 환율 변동률이 같은 숫자로 나온다(스케일 전 원값으로 계산).
  const domRate = wDom > 0 ? domContrib / wDom * 100 : null;
  const frnRate = wFrn > 0 ? frnContrib / wFrn * 100 : null;
  const fxRate = wFrn > 0 ? fxPure / wFrn * 100 : null;

  // 미추적 종목은 추적된 바스켓의 평균 변동으로 외삽 (커버리지 100%면 무영향)
  // 상위10 폴백(partial)은 목록 자체가 바스켓의 일부다. sumWg가 50%대인데 sumWg/coveredWg를 쓰면
  // 상위10을 전부 추적한 순간 scale=1이 되어 외삽이 아예 안 되고 변동폭이 절반으로 축소됐다
  // (커버리지도 100%로 표시돼 축소된 걸 알 방법이 없었다). 이 경우엔 순자산 100% 기준으로 되돌린다.
  // ⚠ 외삽은 '같은 유형' 안에서만 한다. 채권혼합형은 채권이 시세 소스가 없어 미추적으로 남는데,
  // 그걸 주식 평균으로 외삽하면 변동이 통째로 부풀려진다(실측 2026-09-07 RISE 삼성전자SK하이닉스
  // 채권혼합50: 주식 50%가 +5.3%인데 채권 46.7%까지 같이 움직인 셈이 되어 iNAV +5.15% —
  // 실제로는 +2.65%이고 괴리율도 -2.55%가 아니라 -0.20%였다). 채권은 변동 0으로 둔다.
  const wgBase = pdf.partial ? 100 : sumWg;                 // 반영률 표시는 전체 자산 기준 그대로
  const extrapWg = pdf.partial ? 100 : (trackableWg || sumWg); // 외삽 분모는 추적 가능한 자산만
  const scale = coveredWg > 0 ? extrapWg / coveredWg : 0;
  sumContrib *= scale; domContrib *= scale; frnContrib *= scale; fxContrib *= scale; sessContrib *= scale;
  const inav = navRef * (1 + sumContrib / 100);
  // ETF는 시간외 시세가 없다(개별 주식만 있음). 시장가가 정규장 종가면 iNAV도 정규장 시점으로 맞춰 괴리율 계산.
  const inavRegular = inav / (1 + sessContrib / 100);
  const mp = await marketPxLive(basic, stockCode), marketPrice = mp.price;

  return {
    etfName: basic.stockName, code: stockCode,
    issuer: analysis.issuerName, baseIndex: analysis.etfBaseIndex,
    navRef, navRefDate: navRefDateOut, navProvisional: !!navInfo.prov,
    navAdjusted: navInfo.adjusted, cuShares: navInfo.cuShares, staleNav: navInfo.staleNav,
    inav, marketPrice,
    marketChangePct: mp.changePct, marketChange: mp.change, marketOver: mp.over,
    premiumPct: premiumOf(basic, mp, inav, inavRegular, navRef).pct,
    premiumBasis: premiumOf(basic, mp, inav, inavRegular, navRef).basis,
    inavRegular, sessContrib,
    etfClose: etfCloseOf(basic), vsClosePct: etfCloseOf(basic) ? (inav / etfCloseOf(basic) - 1) * 100 : null,
    inavChangePct: sumContrib,
    domContrib, frnContrib, fxContrib, domRate, frnRate, fxRate,
    // 커버리지는 '기여도를 정규화한 기준(wgBase)' 대비로 낸다 — partial일 때 100%로 보이던 문제
    up, down, coveragePct: wgBase ? coveredWg / wgBase * 100 : 0, sumWg, wgBase,
    krSession: krSession(),
    fx: Object.fromEntries(fxCurs.map(c => [c, fx[c]?.last])),
    fxRef, fxRefDate, // PDF 기준환율과 그 기준이 된 해외 종가 세션 — 환율 변동 계산 기준
    fxChangePct: Object.fromEntries(fxCurs.filter(c => fxRef[c]).map(c => [c, (fx[c].last / fxRef[c] - 1) * 100])),
    returns: analysis.returnPerformanceList,
    aum: analysis.totalNav, fee: analysis.totalFee,
    volume: igVal(ig0, 'accumulatedTradingVolume'), // ig0은 위에서 이미 받은 응답 — 추가 호출 없음
    pdfDate: pdf.stdDt,
    // 전체 PDF를 받은 경우는 출처가 어디든 결과가 같으므로 화면에 알리지 않는다(source 필드로만 남김).
    // 상위10 추정처럼 정확도가 다른 경우에만 안내한다.
    note: pdf.partial
      ? `운용사 PDF를 받을 수 없어(사이트 차단) 네이버 상위 ${pdf.list.length}종목(비중 합 ${sumWg.toFixed(1)}%)으로 추정했습니다. 나머지 ${(100 - sumWg).toFixed(1)}%는 이 종목들의 평균 변동으로 외삽하므로, 상위 종목과 나머지가 다르게 움직인 날에는 오차가 큽니다.`
      // 기준 NAV가 새 PDF보다 앞선 날짜일 때만 경고한다 — 갱신되고 나면 정상이므로 계속 띄우지 않는다
      : rebal && dig8(navRefDateOut) < dig8(pdf.stdDt)
        ? `구성종목이 바뀌었습니다(${rebal.from} → ${rebal.to}` +
          (rebal.added.length ? ` · 편입 ${rebal.added.slice(0, 3).join('·')}${rebal.added.length > 3 ? ` 외 ${rebal.added.length - 3}` : ''}` : '') +
          (rebal.removed.length ? ` · 편출 ${rebal.removed.length}종목` : '') +
          `). 기준 NAV는 아직 ${analysis.navPerformanceReferenceDate} 기준이라 새로 편입된 종목의 기준 평가액과 시점이 어긋납니다 — 그 종목의 추적변동이 하루치만큼 부풀려져 iNAV 오차가 평소보다 큽니다. 다음 기준 NAV가 나오면 해소됩니다.`
        : undefined,
    source: pdf.altSource || issuerKey,
    rows: rows.sort((a, b) => b.wg - a.wg).slice(0, 80),
    moreCount: Math.max(0, rows.length - 80),
    asOf: new Date().toISOString(),
  };
}

// ---------- 서버 라우트·앱 브리지 공용 ----------
// 같은 응답을 서버(handler)와 안드로이드 브리지(build-android.js)가 만든다. 예전엔 브리지가 이 로직을
// 한 벌 더 갖고 있어 고칠 때마다 두 곳을 손으로 맞췄다 — 여기 한 곳에만 둔다.
const codesParam = s => String(s || '').split(',').filter(c => /^[0-9A-Z]{6}$/.test(c));

// 구성종목 자료 수동 초기화. 차단 기록(blk:)은 남긴다 — 수동 갱신마다 지우면 429로 막힌 운용사를
// 매번 다시 두드려 차단이 길어진다(차단 상태에서도 폴백으로 새 자료를 받으므로 갱신은 된다).
// codes를 주면 그 종목이 쓴 키만 지운다(pdfkey:<code>에 남겨 둔다) — 화면과 무관한 종목의
// 자료를 함께 날리지 않는다. codes가 없으면 전부 비운다.
function pdfClear(only) {
  let n = 0, miss = 0;
  if (only.length) {
    for (const c of only) {
      const keys = pdfKeysOf(c);
      if (!keys.length) { miss++; continue; } // 아직 한 번도 계산하지 않은 종목
      for (const k of keys) if (cache.delete(k)) n++; // 거쳐 온 출처를 모두 비운다
      // pdfset(전일 구성 기록)은 남긴다 — 리밸런싱 비교 기준이라 지우면 편입·편출을 못 잡는다
    }
  } else {
    for (const k of [...cache.keys()]) if (k.startsWith('pdf:')) { cache.delete(k); n++; }
  }
  saveCache();
  return { cleared: n, miss, scope: only.length ? 'codes' : 'all' };
}

// 구성종목 자료 상태. 건수는 아직 유효한 자료만 센다(만료분·폴백 중복은 '자료 건수'일 뿐 종목 수가 아니다).
// 기준일은 원본 응답이 아니라 정규화해 둔 pdfset에서 읽는다 — 어댑터마다 필드 이름이 달라
// 원본을 그대로 읽으면 일부 운용사가 빠진다(Codex 지적).
// codes를 주면 그 종목이 쓰는 자료만 센다 — 안 주면 과거에 조회한 종목까지 합쳐져
// 화면에 없는 종목 때문에 '지난 기준일 N종목'이 뜬다
function pdfStatus(only) {
  const wanted = only.length ? new Set(only.flatMap(c => pdfKeysOf(c))) : null;
  const items = [];
  for (const [k, v] of cache) {
    if (!k.startsWith('pdf:') || (wanted && !wanted.has(k))) continue;
    items.push({ at: v.ts, alive: Date.now() - v.ts < pdfTtlFor(v.data, v.ts) });
  }
  const live = items.filter(x => x.alive).map(x => x.at);
  const sets = [...cache.entries()]
    .filter(([k]) => k.startsWith('pdfset:') && (!only.length || only.includes(k.slice(7))))
    .map(([, v]) => dig8(v.data?.d)).filter(x => x.length === 8);
  return {
    count: live.length, total: items.length,
    oldest: live.length ? Math.min(...live) : null,
    newest: live.length ? Math.max(...live) : null,
    dates: [...new Set(sets)].sort(),
    stale: sets.filter(d => d < todayYmd()).length, // 종목별로 센다(중복 제거는 표시용 dates에만)
    retrying: pdfRetryTime(), ttlMs: pdfTtl(), marks: PDF_MARKS,
    blocked: [...cache.keys()].filter(k => k.startsWith('blk:') && issuerBlocked(k.slice(4))).map(k => k.slice(4)),
    scope: only.length ? 'codes' : 'all',
  };
}

// ETF 자체 시세만 — 구성종목을 훑지 않으므로 포트폴리오 현재가를 종목 화면과 같은 주기로 갱신할 수 있다
async function pxOf(codes) {
  const q = codes.length ? await krQuotes(codes) : {};
  const ref = dayRef();
  return Object.fromEntries(codes.map(c => [c, q[c] ? {
    price: q[c].last, prev: q[c].prevClose,
    // 어제 대비의 기준 종가와 그 라벨(오늘 종가보다 / 어제보다 / 금요일보다 / 직전 거래일보다)
    base: ref.useReg ? q[c].regClose : q[c].prevClose, dayLabel: ref.label, dayReg: ref.useReg,
    session: q[c].session,
  } : null]));
}

// ---------- HTML ----------
const HTML = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>iNAVnow</title>
<link rel="icon" id="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css">
<style>
  /* 색은 전부 변수로. 다크는 html[data-theme=dark]에서 값만 갈아끼운다(설정 → 자동/라이트/다크) */
  :root {
    color-scheme: light;
    --bg:#f0f1f5; --card:#fff; --fg:#222; --muted:#888; --muted2:#555;
    --line:#f0f0f3; --bd:#ddd; --bd2:#eceef3; --soft:#f7f8fa; --soft2:#e8e9ee; --hover:#f5f7fb;
    --up:#d63031; --down:#2e6be6; --upbg:#fdecec; --downbg:#eaf0fb;
    /* 강조색 — 런처 아이콘의 녹색(#008060 계열)에 맞춘다. 변수명은 gold를 유지(사용처가 많다). */
    --gold:#0b7a5a; --goldbg:#e8f6f1; --goldbd:#0b7a5a3a;
    --badge:#eef0f4; --badgefg:#778; --green:#1e8f45; --greenbg:#e3f3e8;
    --amber:#b07d00; --amberbg:#fdf1d7; --shadow:rgba(0,0,0,.06);
  }
  html[data-theme=dark] {
    color-scheme: dark;
    --bg:#14161a; --card:#1c1f26; --fg:#e4e6eb; --muted:#8b90a0; --muted2:#b0b4bf;
    --line:#282c34; --bd:#3a3f4a; --bd2:#2a2e37; --soft:#23272f; --soft2:#2f343d; --hover:#272c35;
    --up:#ff5f5f; --down:#6aa4ff; --upbg:#3a1e1e; --downbg:#1b2740;
    --gold:#4ec9a0; --goldbg:#122c25; --goldbd:#4ec9a03a;
    --badge:#2a2e37; --badgefg:#9aa1b0; --green:#5ec98a; --greenbg:#1d3527;
    --amber:#d9b25e; --amberbg:#332912; --shadow:rgba(0,0,0,.4);
  }
  * { box-sizing: border-box; }
  body { font-family: 'Pretendard Variable', Pretendard, -apple-system, 'Noto Sans KR', 'Malgun Gothic', sans-serif; background: var(--bg); color: var(--fg); max-width: 760px; margin: 0 auto; padding: 12px; }
  .big, .pricebig, td, .breakdown .v { font-variant-numeric: tabular-nums; }
  .card { background: var(--card); border-radius: 14px; padding: 18px 20px; margin-bottom: 14px; box-shadow: 0 1px 4px var(--shadow); }
  .row { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 6px; }
  h1 { font-size: 20px; margin: 0; }
  .muted { color: var(--muted); font-size: 13px; }
  .up { color: var(--up); } .down { color: var(--down); }
  /* 시장가와 iNAV는 같은 크기 — 한쪽만 크면 그 값이 더 중요해 보인다. 등락(.chg)은 한 단계 작게 */
  .big { font-size: 24px; font-weight: bold; margin: 6px 0; }
  .pricebig { font-size: 24px; font-weight: bold; }
  .chg { font-size: 16px; }
  .chips { margin-top: 8px; }
  .chip { display: inline-block; font-size: 12px; border: 1px solid var(--goldbd); background: var(--goldbg); color: var(--gold); border-radius: 6px; padding: 2px 8px; margin-right: 6px; margin-top: 4px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin-top: 12px; font-size: 14px; }
  .grid div b { float: right; }
  .breakdown { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 14px; text-align: center; }
  .breakdown .bx { background: var(--soft); border-radius: 10px; padding: 10px 6px; }
  .breakdown .bx .v { font-size: 20px; font-weight: bold; margin-top: 4px; }
  .cover { display: flex; align-items: center; gap: 10px; margin-top: 14px; font-size: 14px; }
  .bar { flex: 1; height: 8px; background: var(--soft2); border-radius: 4px; overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--gold); }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th, td { padding: 8px 6px; border-bottom: 1px solid var(--line); text-align: right; white-space: nowrap; }
  th { color: var(--muted); font-weight: normal; cursor: pointer; user-select: none; }
  td:first-child, th:first-child { text-align: left; max-width: 190px; overflow: hidden; text-overflow: ellipsis; }
  .badge { font-size: 11px; padding: 2px 7px; border-radius: 4px; background: var(--badge); color: var(--badgefg); }
  .badge.b본장, .badge.official { background: var(--greenbg); color: var(--green); }
  .badge.b프리, .badge.b애프터, .badge.bNXT프리, .badge.bNXT애프터, .badge.b주간, .badge.b시간외, .badge.b시간외프리, .badge.b추정 { background: var(--amberbg); color: var(--amber); }
  .badge.closed { background: var(--muted); color: var(--card); }
  /* 지수·환율 카드 — 넓으면 한 줄에 4개, 좁으면 2×2 */
  .mkt { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 12px; }
  .mkt .m { border: 1px solid var(--bd); border-radius: 14px; padding: 12px 8px; text-align: center; }
  /* '코스피200 야간선물'이 좁은 폭에서 두 줄로 감기면 같은 행 카드가 모두 커져 높이가 어긋난다 */
  .mkt .mn { font-size: 13px; color: var(--muted); display: flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; }
  @media (max-width: 360px) { .mkt .mn { font-size: 12px; } }
  .mkt .mv { font-size: 19px; font-weight: bold; margin-top: 5px; }
  .mkt .mc { font-size: 13px; margin-top: 2px; }
  @media (max-width: 620px) { .mkt { grid-template-columns: 1fr 1fr; } }
  /* 섹션 순서 변경 손잡이 — 이것만 드래그를 받는다(touch-action:none이라야 모바일에서 스크롤로 새지 않는다) */
  .grip { cursor: grab; color: var(--muted); font-size: 17px; line-height: 1; padding: 3px 6px; margin-right: 4px;
          border-radius: 7px; user-select: none; touch-action: none; }
  .grip:hover { background: var(--goldbg); color: var(--gold); }
  .sect.drag { opacity: .9; box-shadow: 0 10px 26px rgba(0,0,0,.2); position: relative; z-index: 5; }
  .sect.drag .grip { cursor: grabbing; background: var(--goldbg); color: var(--gold); }
  .sub { font-size: 11px; margin-top: 3px; padding: 1px 5px; border-radius: 4px; display: inline-block; background: var(--badge); color: var(--badgefg); }
  .sub.up { background: var(--upbg); color: var(--up); }
  .sub.down { background: var(--downbg); color: var(--down); }
  /* 칸을 절대좌표로 놓는다 — flex-wrap은 한 줄에 수십 개가 들어가면 소수점 오차로 줄바꿈이 어긋난다 */
  #tree { position: relative; width: 100%; height: 320px; margin-bottom: 8px; }
  #tree .cell { position: absolute; display: flex; flex-direction: column; justify-content: center; overflow: hidden; color: #fff; padding: 4px 7px; border: 1px solid var(--card); border-radius: 3px; font-size: 11.5px; line-height: 1.4; }
  #tree .cell b { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* 작은 칸용 — 숫자만 남기면 어느 종목인지 알 수 없으니 글씨를 줄여서라도 이름을 넣는다 */
  #tree .cell.sm { font-size: 9.5px; line-height: 1.3; padding: 2px 4px; }
  #tree .cell.sm b { font-size: 10px; }
  #err { color: var(--up); white-space: pre-wrap; margin: 8px 0; }
  #note { color: var(--gold); }
  .intro { font-size: 14px; line-height: 1.75; color: var(--muted2); margin: 4px 0 0; }
  .intro b { color: var(--fg); }
  .hsec { margin-top: 18px; }
  .hsec > .muted { font-size: 12px; margin-bottom: 6px; }
  .hitem { display: flex; justify-content: space-between; align-items: center; width: 100%;
    padding: 11px 13px; margin-bottom: 6px; border: 1px solid var(--bd2); border-radius: 10px;
    background: var(--card); color: var(--fg); font-size: 14.5px; text-align: left; }
  .hitem:hover { background: var(--hover); border-color: var(--bd); }
  .hitem .c { color: var(--muted); font-size: 12.5px; }
  .recent { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; align-items: center; margin-top: 8px; }
  .recent .lbl { font-size: 11px; color: var(--muted); }
  .recent button { font-size: 12px; padding: 3px 10px; border-radius: 14px; border: 1px solid var(--bd2);
    background: var(--soft); color: var(--muted2); max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .recent button:hover { background: var(--hover); border-color: var(--bd); }
  summary { cursor: pointer; user-select: none; list-style: none; }
  .mkt .m { cursor: pointer; }
  .mkt .m:hover { background: var(--hover); }
  #chdlg { width: 760px; max-width: 96vw; }
  .chres { display: flex; gap: 4px; margin: 2px 0 8px; overflow-x: auto; scrollbar-width: none; }
  .chres::-webkit-scrollbar { display: none; }
  .chres button { flex: none; font-size: 12px; padding: 3px 9px; border-radius: 12px; border: 1px solid var(--bd2); background: var(--soft); color: var(--muted2); }
  @media (max-width: 520px) { .chres { gap: 3px; } .chres button { padding: 3px 7px; } }
  .chres button.on { background: var(--fg); color: var(--card); border-color: var(--fg); }
  .chtip { font-size: 12px; min-height: 17px; margin-bottom: 2px; }
  @media (max-width: 520px) { .chtip { min-height: 34px; } } /* 두 줄로 감겨도 차트가 들썩이지 않게 */
  .chcv { display: block; width: 100%; height: 300px; touch-action: pan-y; }
  #chartcard .chcv { height: 260px; }
  .chst { margin: 4px 0 0; }
  summary::-webkit-details-marker { display: none; }
  .arrow { color: var(--muted); font-size: 12px; margin-left: 2px; }
  .arrow::before { content: '▼'; }
  details[open] .arrow::before { content: '▲'; }
  .legend { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 12px; }
  .legend i { flex: 1; height: 8px; border-radius: 4px;
    background: linear-gradient(to right, rgb(40,100,190), rgb(150,170,215), #9aa0ab, rgb(215,65,55), rgb(230,40,40)); }
  input, select { border: 1px solid var(--bd); border-radius: 8px; padding: 6px 10px; font-size: 14px;
    background: var(--card); color: var(--fg); font-family: inherit; }
  button { border: 1px solid var(--bd); border-radius: 8px; padding: 6px 12px; font-size: 13px; background: var(--card); color: var(--fg); cursor: pointer; font-family: inherit; }
  button.on { border-color: var(--goldbd); color: var(--gold); background: var(--goldbg); }
  /* 검색창 오른쪽 끝에 맞춰 왼쪽으로 펼친다 — left 기준이면 항목의 nowrap 폭 때문에
     화면 오른쪽(보이지 않는 영역)으로 넘어간다(실측: 폰에서 종목코드가 잘려 안 보임).
     max-width로 화면을 벗어나지 않게 묶고, 넘치는 항목명은 아래 규칙이 …으로 줄인다. */
  #sugg, #pfsugg { position: absolute; top: 36px; right: 0; min-width: min(250px, calc(100vw - 32px));
          max-width: calc(100vw - 28px); background: var(--card); border-radius: 10px;
          box-shadow: 0 4px 16px rgba(0,0,0,.15); z-index: 10; display: none; max-height: 320px; overflow-y: auto; }
  #pfsugg { min-width: 100%; max-width: 100%; }
  #sugg div, #pfsugg div { padding: 10px 14px; font-size: 14px; cursor: pointer; border-bottom: 1px solid var(--line); white-space: nowrap;
          overflow: hidden; text-overflow: ellipsis; }
  #sugg div:hover, #sugg div.sel, #pfsugg div:hover { background: var(--hover); }
  #sugg .muted, #pfsugg .muted { font-size: 12px; }
  footer { color: var(--muted); font-size: 12px; line-height: 1.7; padding: 4px 8px 20px; }
  .home { display: inline-block; font-size: 12.5px; color: var(--muted); text-decoration: none; margin-bottom: 5px; }
  .home:hover { color: var(--fg); }
  /* 폰 화면 — 글자를 한 단계 줄이고, 구성 종목 표는 가로 스크롤 대신 한 종목당 2줄로 접는다 */
  @media (max-width: 640px) {
    body { padding: 10px; }
    .card { padding: 14px 15px; margin-bottom: 11px; }
    h1 { font-size: 17px; }
    .big { font-size: 20px; }
    .pricebig { font-size: 20px; }
    .chg { font-size: 14px; }
    .muted { font-size: 12.5px; }
    .grid { grid-template-columns: 1fr; gap: 5px; font-size: 13px; } /* 2열은 375px에서 값이 줄바꿈된다 */
    .breakdown { gap: 7px; }
    .breakdown .bx .v { font-size: 17px; }
    .chip { font-size: 11.5px; }
    /* 폰은 폭이 좁아 같은 높이면 칸이 몇 개 안 남는다 — 세로로 늘려 면적을 확보한다 */
    #tree { height: 400px; }
    .intro { font-size: 13.5px; }
    .hitem { font-size: 13.5px; padding: 10px 12px; }
    footer { font-size: 11.5px; }
    #q { width: 150px; }
    #holdcard table { font-size: 12.5px; }
    #holdcard thead { display: none; } /* 접은 배치라 열 머리글이 맞지 않는다(정렬은 기본값 비중순) */
    #holdcard tbody tr { display: grid; grid-template-columns: 1fr auto auto auto;
      grid-template-areas: 'nm nm nm wg' 'pr ss ch tk'; gap: 3px 8px; padding: 9px 2px;
      border-bottom: 1px solid var(--line); }
    #holdcard td { border: 0; padding: 0; text-align: right; }
    #holdcard td:nth-child(1) { grid-area: nm; text-align: left; max-width: none; font-weight: 600; }
    #holdcard td:nth-child(2) { grid-area: ss; text-align: left; }
    #holdcard td:nth-child(3) { grid-area: pr; text-align: left; }
    #holdcard td:nth-child(4) { grid-area: ch; }
    #holdcard td:nth-child(5) { grid-area: tk; }
    #holdcard td:nth-child(6) { grid-area: wg; }
    /* 열 머리글이 없으니 숫자만 봐선 헷갈리는 두 칸에 꼬리표를 붙인다 */
    #holdcard td:nth-child(5)::before { content: '추적 '; color: var(--muted); font-weight: normal; }
    #holdcard td:nth-child(6)::before { content: '비중 '; color: var(--muted); }
    #holdcard td[colspan] { grid-column: 1 / -1; text-align: center; white-space: normal; }
    #holdcard .sub { margin: 0 0 0 4px; }
  }
  dialog { border: 0; border-radius: 14px; padding: 0; width: 360px; max-width: 92vw;
    background: var(--card); box-shadow: 0 10px 44px rgba(0,0,0,.28); color: var(--fg); font-family: inherit; }
  dialog::backdrop { background: rgba(0,0,0,.35); }
  .dlg { padding: 20px 22px 22px; }
  .dlg h2 { font-size: 17px; margin: 0; }
  .dlg .x { border: 0; background: none; font-size: 16px; color: var(--muted); padding: 2px 6px; }
  .dlg .sec { margin-top: 18px; }
  .dlg .sec > .muted { font-size: 12px; margin-bottom: 7px; }
  .dlg label { display: flex; align-items: center; gap: 8px; font-size: 14px; padding: 5px 0; cursor: pointer; }
  .dlg label .muted { font-size: 12px; }
  .dlg .hint { font-size: 12px; color: var(--muted); line-height: 1.5; margin: 4px 0 0 24px; }
  .dlg .btns { display: flex; gap: 8px; }
  .dlg .btns button { flex: 1; }
  .dlg #theme { width: 100%; }
  .dlg #otitle { width: calc(100% - 24px); margin: 4px 0 0 24px; }
  .dlg input[type=number], .dlg #pfq { width: 100%; }
  .dlg .kisin { width: 100%; margin-top: 6px; }
  .dlg .err { color: var(--up); font-size: 12px; margin-top: 8px; min-height: 16px; }
  .dlg button.primary { background: var(--gold); border-color: var(--gold); color: #fff; font-weight: 600; }
  html[data-theme=dark] .dlg button.primary { color: #1c1f26; }

  /* ---------- 포트폴리오 ---------- */
  #pfhead { gap: 10px; }
  #pfhead .ttl { display: flex; align-items: center; gap: 8px; }
  /* 새로고침 버튼 — 계산 중에는 회전만 한다(게이지와 같이 쓰면 어느 쪽을 봐야 할지 애매하다).
     완전한 원이라 테두리는 돌아도 그대로 보이고 ↻ 글리프만 회전한다. */
  #pfrf { width: 26px; height: 26px; padding: 0; border-radius: 50%; display: inline-flex;
    align-items: center; justify-content: center; font-size: 14px; line-height: 1; color: var(--muted2); }
  #pfrf[disabled] { cursor: default; color: var(--gold); animation: pfspin .9s linear infinite; }
  @keyframes pfspin { to { transform: rotate(360deg); } }
  /* '지금 다시 받기' 진행 게이지 — 종목을 하나씩 받을 때마다 왼쪽부터 찬다.
     반투명이라 버튼 글자가 그대로 읽힌다 */
  /* '지금 다시 받기' 진행 표시 — 버튼 배경을 왼쪽부터 채운다. 안에 막대를 넣는 방식은
     button 내부에서 절대배치 자식의 폭이 0으로 잡혀(px로 줘도) 쓸 수 없었다(실측). */
  #pdfrf { background-repeat: no-repeat; transition: background-position .2s linear; }
  #pfsum { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 14px 0 4px; text-align: center; }
  #pfsum .bx { background: var(--soft); border-radius: 10px; padding: 11px 8px; }
  #pfsum .bx > .muted { font-size: 12px; }
  #pfsum .v { font-size: 17px; font-weight: bold; margin-top: 3px; font-variant-numeric: tabular-nums; }
  #pfsum .v .pct { font-size: 12px; margin-left: 4px; font-weight: normal; }
  /* 현재가 / iNAV 전환 — 정규장 중엔 현재가, 그 밖에는 iNAV가 기본 */
  #pfbasis { display: inline-flex; border: 1px solid var(--bd); border-radius: 8px; overflow: hidden; }
  #pfbasis button { border: 0; border-radius: 0; padding: 6px 11px; font-size: 12.5px; background: none; color: var(--muted2); }
  #pfbasis button + button { border-left: 1px solid var(--bd); }
  #pfbasis button.on { background: var(--gold); color: #fff; font-weight: 600; }
  html[data-theme=dark] #pfbasis button.on { color: #1c1f26; }
  .pfrow { padding: 13px 0 0; border-top: 1px solid var(--line); margin-top: 13px; }
  .pfrow:first-child { border-top: 0; margin-top: 4px; }
  .pfrow .grip { font-size: 15px; padding: 2px 5px; margin: 0 -2px 0 -5px; }
  .pfrow.drag { background: var(--card); opacity: .92; box-shadow: 0 8px 22px rgba(0,0,0,.18);
                position: relative; z-index: 5; border-radius: 8px; }
  .pfrow.drag .grip { cursor: grabbing; background: var(--goldbg); color: var(--gold); }
  .pfrow .nm { display: flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; }
  .pfrow .nm a { color: inherit; text-decoration: none; }
  .pfrow .nm a:hover { text-decoration: underline; }
  .pfrow .act { margin-left: auto; display: flex; gap: 4px; }
  .pfrow .nm .pfac { font-size: 11px; font-weight: normal; color: var(--muted2); border: 1px solid var(--bd);
    border-radius: 5px; padding: 0 5px; white-space: nowrap; }
  #pfaccts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
  #pfaccts button { font-size: 12.5px; padding: 4px 11px; border-radius: 14px; background: none; color: var(--muted2); border: 1px solid var(--bd); }
  #pfaccts button.on { background: var(--gold); border-color: var(--gold); color: #fff; font-weight: 600; }
  html[data-theme=dark] #pfaccts button.on { color: #1c1f26; }
  .pfrow .act button { padding: 4px 6px; border-color: transparent; background: none; color: var(--muted); line-height: 0; }
  .pfrow .act button:hover { background: var(--hover); color: var(--fg); }
  .pfrow .act svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7;
    stroke-linecap: round; stroke-linejoin: round; }
  .pfbar { position: relative; height: 20px; border-radius: 6px; background: var(--soft2); overflow: hidden; margin: 8px 0 7px; }
  .pfbar i { position: absolute; inset: 0 auto 0 0; background: var(--gold); opacity: .82; border-radius: 6px; }
  .pfbar span { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    gap: 4px; font-size: 11.5px; font-weight: 600; color: var(--fg); }
  /* 평가금액은 비중보다 한 단계 작게 — 비중이 주 정보다 */
  .pfbar span b { font-size: 10px; font-weight: 500; opacity: .78; }
  .pfrow .dt { display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
    font-size: 13px; font-variant-numeric: tabular-nums; }
  .pfrow .dt .muted { font-size: 12.5px; }
  /* 어제 대비는 가격보다 한 단계, 등락률은 거기서 또 한 단계 작게 — 가격이 주 정보다 */
  .pfrow .dt .day { font-size: 11.5px; font-variant-numeric: tabular-nums; }
  .pfrow .dt .day .pct { font-size: 10.5px; margin-left: 3px; opacity: .9; }
  #pfsum .day { display: block; font-size: 11px; font-weight: 500; margin-top: 3px; }
  /* 간격 규칙이 .v 안쪽에만 있어 어제 대비 줄에서는 금액과 %가 붙어 나왔다 */
  #pfsum .day .pct { margin-left: 4px; }
  #pfempty { font-size: 13px; color: var(--muted); line-height: 1.7; margin: 12px 0 2px; }
  @media (max-width: 640px) {
    #pfsum { grid-template-columns: 1fr; gap: 6px; text-align: left; }
    #pfsum .bx { display: flex; justify-content: space-between; align-items: baseline; padding: 9px 12px; }
    #pfsum .v { font-size: 15px; margin: 0; }
    .pfrow .dt { flex-wrap: wrap; }
    #pfhead { gap: 8px; }
  }
</style>
<script>
  // 첫 페인트 전에 테마를 확정한다(스크립트가 body 끝에 있으면 밝은 화면이 한 번 번쩍인다)
  try {
    var c0 = JSON.parse(localStorage.getItem('cfg') || '{}'), t0 = c0.theme || 'auto';
    document.documentElement.dataset.theme =
      t0 === 'auto' ? (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light') : t0;
  } catch (e) {}
</script>
</head><body>
<div class="card">
  <a class="home" id="homelink" href="/">‹ Home</a>
  <div class="row">
    <h1 id="name">불러오는 중…</h1>
    <span style="display:flex;gap:8px;align-items:center">
      <button id="cfgbtn" title="설정" onclick="openCfg()">⚙</button>
      <span style="position:relative">
        <input id="q" placeholder="종목명·코드 검색" autocomplete="off" style="width:190px">
        <div id="sugg"></div>
      </span>
      <button id="fav" onclick="toggleFav()">☆ 관심</button>
    </span>
  </div>
  <div class="muted" id="meta"></div>
  <div class="recent" id="recent"></div>
  <div class="row" style="margin-top:10px" id="pricerow">
    <span class="pricebig" id="mkt"></span>
    <span class="muted" id="idx"></span>
  </div>
  <div class="grid" id="stats"></div>
  <div class="chips" id="rets"></div>
</div>
<div class="card" id="introcard" style="display:none">
  <p class="intro"><b>iNAVnow</b>는 한국에 상장된 ETF의 <b>지금 이 순간 iNAV(순자산가치)</b>를 보여줍니다.
  구성종목의 실시간 시세와 환율로 직접 계산하기 때문에, 하루 한 번만 갱신되는 공식 NAV나 장중에만 나오는
  공식 iNAV와 달리 <b>미국 프리·정규장·애프터·주간거래</b>와 <b>국내 시간외</b>까지 반영합니다.
  장이 열리기 전에 적정가를 미리 가늠하거나, 지금 시장가가 얼마나 비싸고 싼지(괴리율) 확인할 때 쓰세요.</p>
</div>
<!-- 홈의 세 섹션 — 순서를 바꿀 수 있어야 해서 한 컨테이너에 담는다(정렬은 이 안에서만 일어난다) -->
<div id="hsecs">
<div class="card sect" id="home" data-sec="lists" style="display:none">
  <div class="row"><span class="ttl">
    <span class="grip" onpointerdown="gripDown(event)" title="끌어서 순서 변경">≡</span><b>관심 · 최근 조회</b>
  </span></div>
  <div id="homeLists"></div>
</div>
<div class="card sect" id="mktcard" data-sec="mkt" style="display:none">
  <div class="row">
    <span class="ttl">
      <span class="grip" onpointerdown="gripDown(event)" title="끌어서 순서 변경">≡</span><b>지수 · 환율</b>
    </span>
    <span class="muted" id="mktclock"></span>
  </div>
  <div class="mkt" id="mktbody"></div>
</div>
<div class="card sect" id="pfcard" data-sec="pf" style="display:none">
  <div class="row" id="pfhead">
    <span class="ttl">
      <span class="grip" onpointerdown="gripDown(event)" title="끌어서 순서 변경">≡</span><b>내 포트폴리오</b>
      <span class="muted" id="pfclock">—</span>
      <button id="pfrf" title="지금 다시 계산" onclick="pfCalc()">↻</button>
    </span>
    <span class="ttl">
      <span id="pfbasis">
        <button type="button" data-b="price" onclick="pfBasis('price')" title="시장 체결가로 평가">현재가</button>
        <button type="button" data-b="inav" onclick="pfBasis('inav')" title="구성종목 실시간 시세로 계산한 추정 순자산으로 평가">iNAV</button>
      </span>
      <button id="pfaddbtn" onclick="pfOpen(-1)">+ 추가</button>
    </span>
  </div>
  <div id="pfaccts" style="display:none"></div>
  <div id="pfsum"></div>
  <div id="pfbody"></div>
</div>
</div>
<div class="card" id="trackcard">
  <div class="row"><b>실시간 iNAV</b><span class="muted" id="clock"></span></div>
  <div class="big" id="inav">—</div>
  <div class="muted" id="inavsub"></div>
  <div class="muted" id="note" style="margin-top:6px"></div>
  <div class="breakdown" id="bd">
    <div class="bx"><div class="muted">국내 변동</div><div class="v" id="dom"></div></div>
    <div class="bx"><div class="muted">해외 변동(현지)</div><div class="v" id="frn"></div></div>
    <div class="bx"><div class="muted">환율 변동</div><div class="v" id="fxc"></div></div>
  </div>
  <div class="muted" id="bdnote" style="margin-top:7px;font-size:12px"></div>
  <div class="cover" id="cov"><span id="updown"></span><span class="muted">반영률</span><div class="bar"><i id="coverbar"></i></div><span id="coverpct"></span></div>
</div>
<details class="card" id="chartcard">
  <summary class="row">
    <b>차트</b>
    <span class="arrow"></span>
  </summary>
  <div id="etfchart" style="margin-top:10px"></div>
</details>
<details class="card" id="holdcard">
  <summary class="row">
    <b>구성 종목</b>
    <span class="arrow"></span>
  </summary>
  <div id="err"></div>
  <div style="overflow-x:auto;margin-top:12px"><table>
    <thead><tr><th onclick="sortBy('wg')">종목 ▾</th><th>세션</th><th onclick="sortBy('price')">현재가</th><th onclick="sortBy('changePct')" title="위: 정규장 마감 등락률 · 아래: 진행 중 세션 변동">등락</th><th onclick="sortBy('trackPct')">추적변동</th><th>비중</th></tr></thead>
    <tbody id="rows"></tbody>
  </table></div>
</details>
<details class="card" id="treecard">
  <summary class="row">
    <b>트리맵</b>
    <span><span class="muted">칸 크기 = 비중 · 색 = 추적변동</span> <span class="arrow"></span></span>
  </summary>
  <div id="tree" style="margin-top:12px"></div>
  <div class="legend">
    <span class="muted">-5%</span><i></i><span class="muted">+5%</span>
  </div>
</details>
<footer id="foot"></footer>
<dialog id="cfgdlg"><div class="dlg">
  <div class="row"><h2>설정 <span class="muted" style="font-size:13px;font-weight:400">v${APP_VERSION}</span></h2><button class="x" onclick="cfgdlg.close()">✕</button></div>
  <div class="sec">
    <div class="muted">테마</div>
    <select id="theme">
      <option value="auto">자동 (시스템 설정)</option>
      <option value="light">라이트</option>
      <option value="dark">다크</option>
    </select>
  </div>
  <div class="sec">
    <div class="muted">목록 초기화</div>
    <div class="btns">
      <button onclick="clearFavs()">관심 목록</button>
      <button onclick="clearRecents()">최근 조회</button>
    </div>
  </div>
  <div class="sec" id="secTitle">
    <div class="muted">페이지 타이틀</div>
    <label><input type="radio" name="tm" value="default"> 기본 <span class="muted">종목명 · iNAVnow</span></label>
    <label><input type="radio" name="tm" value="noname"> 종목명 미표시 <span class="muted">iNAVnow 고정</span></label>
    <label><input type="radio" name="tm" value="office"> 오피스 모드</label>
    <input id="otitle" placeholder="표시할 타이틀" maxlength="60" autocomplete="off">
    <div class="hint" id="otHint">파비콘을 스프레드시트 아이콘으로, 제목을 입력한 이름으로 바꿉니다.</div>
  </div>
  <div class="sec" id="secInav">
    <label><input type="checkbox" id="showinav"> 타이틀에 현재 iNAV 표시</label>
    <div class="hint">갱신될 때마다 제목 뒤에 <b>_숫자</b>로 붙습니다(종목명 미표시 모드 제외).</div>
  </div>
  <div class="sec">
    <label><input type="checkbox" id="showday"> 포트폴리오에 어제 대비 표시</label>
    <div class="hint">직전 거래일 <b>종가</b>를 기준으로 오늘 얼마나 움직였는지 함께 보여줍니다(종목별·합계).</div>
  </div>
  <div class="sec">
    <label><input type="checkbox" id="pfhide"> 포트폴리오 외부 공개용</label>
    <div class="hint">원금·평가금액·손익 금액·보유수량을 <b>-</b>로 가리고 <b>수익률</b>만 보여줍니다. 평균단가·현재가는 그대로입니다. 화면을 캡처해 공유할 때 쓰세요.</div>
  </div>
  <div class="sec">
    <div class="muted">구성종목 자료(PDF)</div>
    <div class="row" style="gap:10px">
      <span class="hint" id="pdfinfo" style="margin:0">확인 중…</span>
      <button type="button" id="pdfrf" onclick="pdfReload()">지금 다시 받기</button>
    </div>
    <div class="hint">운용사가 올리는 때에 맞춰 <b>장 시작 전(08:00) · 마감 직후(15:40) · 저녁(19:00)</b> 세 번만 새로 받습니다. 리밸런싱이 늦게 반영됐을 때만 눌러 주세요.</div>
  </div>
  <div class="sec">
    <div class="muted">나스닥 선물 실시간 (Vantage NAS100FT)</div>
    <span class="hint" id="vtState" style="margin:0">확인 중…</span>
  </div>
  <div class="sec">
    <div class="muted">한국투자증권 Open API</div>
    <input id="kisKey" class="kisin" placeholder="앱키(App Key)" autocomplete="off" spellcheck="false">
    <input id="kisSecret" class="kisin" type="password" placeholder="앱시크릿(App Secret)" autocomplete="new-password" spellcheck="false">
    <div class="row" style="gap:8px;margin-top:6px">
      <span class="hint" id="kisState" style="margin:0;flex:1">확인 중…</span>
      <button type="button" id="kisSaveBtn" onclick="kisSave()">저장</button>
      <button type="button" id="kisDelBtn" onclick="kisDel()">지우기</button>
    </div>
    <div class="hint" style="margin-left:0">넣으면 시세를 본인 계정으로 받아 3초마다 갱신합니다(CME 시세를 신청한 계좌는 나스닥 선물까지). 키는 이 기기에만 저장되고 한국투자증권 서버에만 쓰입니다.</div>
  </div>
</div></dialog>
<dialog id="chdlg"><div class="dlg">
  <div class="row"><h2 id="chttl">차트</h2><button class="x" onclick="chdlg.close()">✕</button></div>
  <div id="chbox" style="margin-top:8px"></div>
</div></dialog>
<dialog id="pfdlg"><form class="dlg" method="dialog" onsubmit="return pfSave()">
  <div class="row"><h2 id="pfdlgh">포트폴리오 추가</h2><button type="button" class="x" onclick="pfdlg.close()">✕</button></div>
  <div class="sec">
    <div class="muted">종목</div>
    <span style="position:relative;display:block">
      <input id="pfq" placeholder="종목명·코드 검색" autocomplete="off">
      <div id="pfsugg"></div>
    </span>
  </div>
  <div class="sec">
    <div class="muted">평균단가 (원)</div>
    <input id="pfavg" type="number" step="any" min="0" inputmode="decimal" placeholder="예: 30423">
  </div>
  <div class="sec">
    <div class="muted">보유수량 (주)</div>
    <input id="pfqty" type="number" step="any" min="0" inputmode="decimal" placeholder="예: 150">
  </div>
  <div class="sec">
    <div class="muted">계좌 (선택)</div>
    <input id="pfacct" list="pfacctl" maxlength="20" autocomplete="off" placeholder="예: 연금저축, ISA">
    <datalist id="pfacctl"></datalist>
  </div>
  <div class="err" id="pferr"></div>
  <div class="sec btns">
    <button type="submit" class="primary" id="pfok">추가</button>
    <button type="button" onclick="pfdlg.close()">취소</button>
  </div>
</form></dialog>
<script>
const fmt = (n, d=2) => n==null||isNaN(n) ? '—' : n.toLocaleString('ko-KR',{minimumFractionDigits:d,maximumFractionDigits:d});
const sign = (n, d=2) => n==null ? '—' : (n>=0?'+':'')+fmt(n,d);
const cls = n => n>=0 ? 'up' : 'down';
const dp = v => Math.abs(v||0) < 1000 ? 2 : 0; // 저가 ETF(인버스2X 등)는 소수점 표시
// 세션 표시 이름 — 내부 값은 계산 분기 여러 곳이 비교하므로 그대로 두고 보일 때만 바꾼다.
// '한국장'이 앞에 붙으니 뒤에 '장'을 또 쓰지 않는다(한국장 장마감 → 한국장 마감).
const SESS_LABEL = {'NXT프리':'프리마켓','장전':'개장 전','본장':'정규장','NXT애프터':'애프터마켓','장마감':'마감'};
const sessLabel = s => SESS_LABEL[s] || s || '';
const CODE = new URLSearchParams(location.search).get('code') || '';
const HOME = !CODE; // ?code= 없이 들어오면 메인 화면
const SAMPLES = [
  {code:'069500', name:'KODEX 200'},
  {code:'360750', name:'TIGER 미국S&P500'},
  {code:'465580', name:'ACE 미국빅테크TOP7 Plus'},
  {code:'229200', name:'KODEX 코스닥150'},
];
let D = null, sortKey = 'wg', sortAsc = false;
function sortBy(k){ if(sortKey===k) sortAsc=!sortAsc; else {sortKey=k; sortAsc=false;} render(); }

// ---------- 검색·관심 ----------
let ETFS = [], selIdx = -1;
fetch('/api/etfs').then(r=>r.json()).then(d=>{ if(Array.isArray(d)) ETFS = d; });
const $q = document.getElementById('q'), $sugg = document.getElementById('sugg');
const favs = () => JSON.parse(localStorage.getItem('favs')||'[]');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; });

// 최근 조회 (localStorage) — 화면마다 최대 RECENT_MAX개. 종목 화면은 지금 종목을 빼고 보여주므로 하나 더 보관한다
const RECENT_MAX = 10;
let recentSaved = false;
const recents = () => JSON.parse(localStorage.getItem('recents')||'[]');
function pushRecent(code, name){
  const r = recents().filter(function(x){ return x.code !== code; });
  r.unshift({code: code, name: name});
  localStorage.setItem('recents', JSON.stringify(r.slice(0, RECENT_MAX + 1)));
}
function renderRecent(){
  const list = recents().filter(function(x){ return x.code !== CODE; }).slice(0, RECENT_MAX);
  const el = document.getElementById('recent');
  if(!list.length){ el.innerHTML = ''; return; }
  el.innerHTML = '<span class="lbl">최근</span>' + list.map(function(x){
    const nm = x.name.length > 14 ? x.name.slice(0,14)+'…' : x.name;
    return '<button data-code="'+esc(x.code)+'" title="'+esc(x.name)+' ('+esc(x.code)+')">'+esc(nm)+'</button>';
  }).join('');
  Array.prototype.forEach.call(el.querySelectorAll('button'), function(b){
    b.onclick = function(){ go(b.dataset.code); };
  });
}
function go(code){ location.search = '?code=' + code; }
function norm(s){ return s.toLowerCase().replace(/\\s+/g,''); }
function showSugg(items, title){
  selIdx = -1;
  if(!items.length){ $sugg.style.display='none'; return; }
  $sugg.innerHTML = (title?'<div class="muted">'+title+'</div>':'') +
    items.map(x=>'<div data-code="'+esc(x.code)+'">'+esc(x.name)+' <span class="muted">('+esc(x.code)+')</span></div>').join('');
  // 드롭다운은 검색창 오른쪽 끝에 맞춰 왼쪽으로 펼쳐진다. CSS의 100vw로는 검색창이 화면 어디에
  // 있는지 알 수 없어 왼쪽으로 넘칠 수 있다(실측 320px 화면에서 −19px) → 좌표를 재서 폭을 묶는다.
  $sugg.style.maxWidth = Math.max(160, Math.round($q.getBoundingClientRect().right) - 10) + 'px';
  $sugg.style.display = 'block';
  [...$sugg.querySelectorAll('div[data-code]')].forEach(el=>el.onmousedown=e=>{e.preventDefault(); go(el.dataset.code);});
}
function search(){
  const q = norm($q.value);
  if(!q){ showSugg(favs(), favs().length?'★ 관심':''); return; }
  showSugg(ETFS.filter(x=>norm(x.name).includes(q) || x.code.startsWith($q.value.trim())).slice(0,10));
}
$q.addEventListener('input', search);
$q.addEventListener('focus', search);
$q.addEventListener('blur', ()=>setTimeout(()=>$sugg.style.display='none',150));
$q.addEventListener('keydown', e=>{
  const opts = [...$sugg.querySelectorAll('div[data-code]')];
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();
    selIdx = (selIdx + (e.key==='ArrowDown'?1:-1) + opts.length) % (opts.length||1);
    opts.forEach((o,i)=>o.classList.toggle('sel', i===selIdx));
  } else if(e.key==='Enter'){
    const pick = opts[selIdx>=0?selIdx:0];
    if(pick) go(pick.dataset.code);
    else if(/^[0-9A-Z]{6}$/.test($q.value.trim())) go($q.value.trim());
  } else if(e.key==='Escape'){ $sugg.style.display='none'; }
});
function updateFavBtn(){
  const on = favs().some(f=>f.code===CODE);
  const b = document.getElementById('fav');
  b.textContent = (on?'★':'☆')+' 관심';
  b.classList.toggle('on', on);
}
function toggleFav(){
  let f = favs();
  if(f.some(x=>x.code===CODE)) f = f.filter(x=>x.code!==CODE);
  else if(D) f.push({code: CODE, name: D.etfName});
  localStorage.setItem('favs', JSON.stringify(f));
  updateFavBtn();
}
updateFavBtn();

// ---------- 설정 ----------
const OFFICE_ICON = 'https://ssl.gstatic.com/docs/spreadsheets/spreadsheets-2026-v2.ico';
const CFG = Object.assign({theme:'auto', titleMode:'default', officeTitle:'', showInav:false},
  JSON.parse(localStorage.getItem('cfg')||'{}'));
const darkMq = matchMedia('(prefers-color-scheme:dark)');
function applyTheme(){
  document.documentElement.dataset.theme =
    CFG.theme==='auto' ? (darkMq.matches?'dark':'light') : CFG.theme;
}
darkMq.addEventListener('change', function(){ if(CFG.theme==='auto') applyTheme(); });
let curIcon = '';
function setIcon(href, type){
  if(curIcon === href) return; // 매 갱신마다 <link>를 갈아끼우지 않게
  curIcon = href;
  const l = document.createElement('link');
  l.id = 'icon'; l.rel = 'icon'; l.type = type; l.href = href;
  document.getElementById('icon').replaceWith(l);
}
// 타이틀 위장은 회사 PC용 기능 — 폰에선 쓸 일이 없으니 설정째로 감추고 iNAVnow로 고정한다.
// (fine pointer인 좁은 데스크톱 창은 모바일로 보지 않는다)
const MOBILE = matchMedia('(pointer:coarse) and (max-width:820px)').matches;
function applyTitle(){
  if(MOBILE){ setIcon('/favicon.svg', 'image/svg+xml'); document.title = 'iNAVnow'; return; }
  const m = CFG.titleMode;
  setIcon(m==='office' ? OFFICE_ICON : '/favicon.svg', m==='office' ? 'image/x-icon' : 'image/svg+xml');
  const iv = (CFG.showInav && m!=='noname' && D && D.inav!=null) ? '_'+fmt(D.inav, dp(D.inav)) : '';
  if(m==='office') document.title = (CFG.officeTitle || '제목 없는 스프레드시트') + iv;
  else if(m==='noname' || HOME || !D) document.title = 'iNAVnow';
  else document.title = D.etfName + iv + ' · iNAVnow'; // 탭 여러 개 열었을 때 구분되게
}
function saveCfg(){ localStorage.setItem('cfg', JSON.stringify(CFG)); applyTheme(); applyTitle(); syncCfgUI(); }
function syncCfgUI(){
  const office = CFG.titleMode === 'office';
  document.getElementById('theme').value = CFG.theme;
  document.getElementById('secTitle').style.display = MOBILE ? 'none' : '';
  document.getElementById('secInav').style.display = MOBILE ? 'none' : '';
  [...document.querySelectorAll('input[name=tm]')].forEach(r=>{ r.checked = r.value===CFG.titleMode; });
  const ot = document.getElementById('otitle');
  ot.value = CFG.officeTitle;
  ot.style.display = office ? '' : 'none';
  document.getElementById('otHint').style.display = office ? '' : 'none';
  const si = document.getElementById('showinav');
  si.checked = CFG.showInav && CFG.titleMode!=='noname';
  si.disabled = CFG.titleMode === 'noname';
  document.getElementById('showday').checked = localStorage.getItem('pfDay') !== '0';
  document.getElementById('pfhide').checked = pfHidden();
}
function openCfg(){ syncCfgUI(); document.getElementById('cfgdlg').showModal(); pdfInfo(); kisInfo(); }
// 한국투자증권 키 — 저장된 키는 화면으로 돌아오지 않는다(있는지·마지막 호출 결과만 받는다)
function kisShow(d){
  // 나스닥 선물 카드가 Vantage 값을 쓰는지, 아니면 왜 못 쓰는지(그때는 추종 상품 '추정'·야후 '지연'으로 보인다)
  const vs = document.getElementById('vtState'), v = d.vt || {};
  vs.textContent = v.used ? '사용 중' : v.why ? '사용 안 함 · ' + v.why : '아직 받지 않았습니다(나스닥 선물 거래 시간에 받습니다)';
  vs.className = !v.used && v.why ? 'hint up' : 'hint';
  const el = document.getElementById('kisState');
  document.getElementById('kisDelBtn').disabled = !d.set;
  if(d.error && !d.set){ el.textContent = d.error; el.className = 'hint up'; return; }
  el.className = 'hint';
  el.textContent = !d.set ? '키 없음'
    : d.ok === false ? '저장됨 · 오류: ' + (d.error || '알 수 없음')
    : (d.ok ? '저장됨 · 연결됨' : '저장됨 · 아직 시세를 받지 않았습니다')
      + (d.fut ? ' · 나스닥 선물: ' + (/EGW00550/.test(d.fut) ? 'CME 시세 신청이 필요합니다' : d.fut) : '');
  if(d.ok === false) el.className = 'hint up';
  setFast(d.set && d.ok !== false ? d.refreshMs : null);
}
async function kisInfo(){
  try { kisShow(await (await fetch('/api/kis')).json()); }
  catch(e){ document.getElementById('kisState').textContent = '상태를 읽지 못했습니다.'; }
}
async function kisSave(){
  const k = document.getElementById('kisKey'), sc = document.getElementById('kisSecret');
  const btn = document.getElementById('kisSaveBtn');
  if(!k.value.trim() || !sc.value.trim()){ kisShow({set:false, error:'앱키와 앱시크릿을 모두 넣어 주세요'}); return; }
  btn.disabled = true; document.getElementById('kisState').textContent = '확인 중…';
  try {
    const r = await fetch('/api/kis', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({appKey: k.value.trim(), appSecret: sc.value.trim()})});
    const d = await r.json();
    if(!r.ok) kisShow({set:false, error: d.error || '저장하지 못했습니다'});
    else { kisShow(d); k.value = ''; sc.value = ''; if(HOME && typeof mktLoad === 'function') mktLoad(); }
  } catch(e){ kisShow({set:false, error:'저장하지 못했습니다'}); }
  btn.disabled = false;
}
async function kisDel(){
  if(!confirm('저장한 한국투자증권 키를 지울까요?')) return;
  try { kisShow(await (await fetch('/api/kis?clear=1', {method:'POST'})).json()); if(HOME && typeof mktLoad === 'function') mktLoad(); }
  catch(e){ kisShow({set:false, error:'지우지 못했습니다'}); }
}
// 하루 한 번만 받는 자료(구성종목 PDF)의 상태. 리밸런싱이 늦게 올라온 날 손으로 새로 받을 수 있게 한다.
// 설정 창은 지금 보고 있는 것만 이야기한다 — 홈이면 포트폴리오 종목, 종목 화면이면 그 종목.
// 이 범위가 '지금 다시 받기'가 실제로 다시 받는 범위와 같아야 숫자와 동작이 어긋나지 않는다.
function pdfScope(){ return HOME ? pfCodes() : [CODE]; }
async function pdfInfo(){
  const el = document.getElementById('pdfinfo');
  el.textContent = '확인 중…';
  try {
    const sc = pdfScope();
    const d = await (await fetch('/api/pdfinfo' + (sc.length ? '?codes=' + encodeURIComponent(sc.join(',')) : ''))).json();
    if(!d.count){ el.textContent = '아직 받은 자료가 없습니다.'; return; }
    const mins = Math.round((Date.now() - d.newest) / 60000);
    const ago = mins < 1 ? '방금' : mins < 60 ? mins+'분 전' : Math.floor(mins/60)+'시간 '+(mins%60)+'분 전';
    const nx = new Date(Date.now() + (d.ttlMs || 0));
    el.textContent = d.count+'건 보관'+((d.total||0) > d.count ? '(만료 '+(d.total-d.count)+')' : '')+' · 마지막 수신 '+ago
      + (d.dates.length ? ' · 기준일 '+d.dates.join(', ') : '')
      + ' · 다음 갱신 '+nx.toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'})
      + (d.stale ? ' · 아직 지난 기준일 '+d.stale+'종목'+(d.retrying ? '(30분 뒤 다시 확인)' : '(다음 갱신 때 확인)') : '')
      // 차단은 운용사 단위 상태라 종목 범위로 좁히지 않는다 — KODEX 종목은 차단되면 폴백 자료를
      // 쓰므로 '이 종목이 쓴 운용사'로 걸러 버리면 정작 차단됐다는 사실이 안 보인다. 대신 범위를 밝힌다
      + (d.blocked.length ? ' · 오늘 차단(전체 기준): '+d.blocked.join(',') : '');
  } catch(e){ el.textContent = '상태를 읽지 못했습니다.'; }
}
// 눌렀을 때 '다음 조회 때 받는다'고 미루지 않고, 지금 화면에 필요한 종목을 실제로 다시 받는다.
// 진행률은 종목 단위로 안다(홈이면 포트폴리오 종목, 종목 화면이면 그 종목 하나).
async function pdfReload(){
  const btn = document.getElementById('pdfrf'), el = document.getElementById('pdfinfo');
  if(btn.disabled) return;
  const bar = function(p){
    const pct = Math.round(p * 100) + '%';
    btn.style.backgroundImage = p > 0
      ? 'linear-gradient(to right, var(--goldbg) ' + pct + ', transparent ' + pct + ')' : '';
  };
  btn.disabled = true; bar(0);
  try {
    const codes = pdfScope();
    if(!codes.length){
      // 지울 대상도, 다시 받을 대상도 없다 — codes 없이 부르면 서버가 전체를 비우므로 요청하지 않는다
      el.textContent = '다시 받을 종목이 없습니다. 종목을 열면 그때 새로 받습니다.'; bar(1);
    } else {
      // 화면에 필요한 종목만 비운다 — 다른 종목 자료를 함께 날리면 그쪽이 다음에 느려진다
      const cl = await fetch('/api/pdfinfo?clear=1&codes=' + encodeURIComponent(codes.join(',')), { method: 'POST' });
      if(!cl.ok) throw new Error('clear ' + cl.status); // 비우지 못했는데 진행하면 다시 받은 척하게 된다
      const cj = await cl.json().catch(function(){ return null; });
      // 지울 위치를 못 찾은 종목이 있으면(한 번도 계산하지 않았거나 옛 버전에서 받아 둔 자료) 전부 비운다 —
      // 그대로 두면 남은 캐시를 재사용해 '새로 받은 척'하게 된다. '지정 종목만 비운다'는 원칙의 예외로,
      // 무관한 종목 자료도 함께 지워진다(대개 옛 캐시를 한 번 정리하고 끝난다)
      if(cj && cj.miss){
        const all = await fetch('/api/pdfinfo?clear=1', { method: 'POST' });
        if(!all.ok) throw new Error('full clear ' + all.status); // 여기서도 못 지웠으면 진행하면 안 된다
      }
      el.textContent = '다시 받는 중… (0/' + codes.length + ')';
      // officialOnly로 떨어진 응답은 PDF를 못 받은 것이다(공식 iNAV만 표시. coveragePct 0)
      const gotPdf = function(d){ return d && d.inav != null && !(d.isOfficial && d.coveragePct === 0); };
      const stale = [];
      for(let i = 0; i < codes.length; i++){
        const nm = HOME ? (PF.find(function(h){ return h.code === codes[i]; }) || {}).name || codes[i] : codes[i];
        try {
          const r = await fetch('/api/inav?code=' + encodeURIComponent(codes[i]));
          const d = r.ok ? await r.json() : null; // 500이면 {error}가 와서 조용히 성공처럼 보인다
          if(gotPdf(d)){
            dSave(codes[i], d);
            if(HOME) PFV[codes[i]] = { inav: d.inav, price: d.marketPrice };
            else { D = d; render(); }
          } else stale.push(nm);
        } catch(e){ stale.push(nm); } // 한 종목 실패가 나머지를 막지는 않지만, 숨기지도 않는다
        bar((i + 1) / codes.length);
        el.textContent = '다시 받는 중… (' + (i + 1) + '/' + codes.length + ')';
      }
      // 못 받은 종목이 있으면 계산 시각을 밀지 않는다(자동 계산과 같은 규칙)
      if(HOME){ pfMarkCalc(stale); pfRender(); }
      await pdfInfo(); // 새 상태(수신 시각·기준일)로 문구를 바꿔 준다
      if(stale.length) el.textContent = stale.length + '종목은 자료를 못 받아 이전 값입니다(곧 다시 시도) · ' + el.textContent;
    }
  } catch(e){ el.textContent = '다시 받지 못했습니다 — ' + (e && e.message ? e.message : '알 수 없는 오류'); }
  await new Promise(function(r){ setTimeout(r, 400); }); // 다 찬 모습이 눈에 보이도록 잠깐 둔다
  bar(0); btn.disabled = false;
}
document.getElementById('theme').onchange = function(){ CFG.theme = this.value; saveCfg(); };
[...document.querySelectorAll('input[name=tm]')].forEach(r=>{
  r.onchange = function(){ CFG.titleMode = r.value; saveCfg(); if(r.value==='office') document.getElementById('otitle').focus(); };
});
document.getElementById('otitle').oninput = function(){
  CFG.officeTitle = this.value;
  localStorage.setItem('cfg', JSON.stringify(CFG)); applyTitle(); // syncCfgUI는 생략(입력 중 커서 유지)
};
document.getElementById('showinav').onchange = function(){ CFG.showInav = this.checked; saveCfg(); };
// 어제 대비 표시 — 포트폴리오 화면에만 쓰는 값이라 CFG(타이틀 설정)와 따로 둔다
document.getElementById('showday').onchange = function(){
  localStorage.setItem('pfDay', this.checked ? '1' : '0');
  if(typeof pfRender === 'function' && HOME) pfRender();
};
// 외부 공개용 — 금액만 가리고 비율은 그대로. 기본은 꺼짐(지금과 같은 화면)
function pfHidden(){ try { return localStorage.getItem('pfHide') === '1'; } catch(e){ return false; } }
document.getElementById('pfhide').onchange = function(){
  try { localStorage.setItem('pfHide', this.checked ? '1' : '0'); } catch(e){}
  if(typeof pfRender === 'function' && HOME) pfRender();
};
function clearFavs(){
  if(!confirm('관심 목록을 모두 지울까요?')) return;
  localStorage.removeItem('favs');
  updateFavBtn(); if(HOME) showHome();
}
function clearRecents(){
  if(!confirm('최근 조회 목록을 모두 지울까요?')) return;
  localStorage.removeItem('recents');
  recentSaved = true; // 지운 직후 현재 종목이 다시 쌓이지 않게
  if(HOME) showHome(); else renderRecent();
}
applyTheme(); applyTitle();

function heat(p){ // -5%~+5% → 파랑~빨강
  if(p==null) return '#9aa0ab';
  const t = Math.max(-1, Math.min(1, p/5));
  return t>=0 ? 'rgb('+(190+40*t)+','+(90-50*t)+','+(70-30*t)+')' : 'rgb('+(70+30*t)+','+(120+20*t)+','+(210-20*t)+')';
}
// 구성 종목 접기/펼치기 — 주된 내용이라 기본은 펼침('0'이 저장돼 있을 때만 접는다)
const $hold = document.getElementById('holdcard');
$hold.open = localStorage.getItem('holdOpen') !== '0';
$hold.addEventListener('toggle', function(){ localStorage.setItem('holdOpen', this.open ? '1' : '0'); });

// 트리맵 접기/펼치기 — 네이티브 <details>(키보드·스크린리더 기본 지원). 기본 접힘, 선택은 유지.
const $tree = document.getElementById('treecard');
$tree.open = localStorage.getItem('treeOpen') === '1';
$tree.addEventListener('toggle', function(){
  localStorage.setItem('treeOpen', this.open ? '1' : '0');
  if(this.open && D) treemap(D.rows); // 접힌 상태에선 폭이 0이라 열릴 때 그린다
});

// 정사각화(squarified) 트리맵 — 남은 사각형의 짧은 변에 칸을 쌓고, 종횡비가 나빠지기 직전에 줄을 끊는다
// (Bruls et al. 1999). 비중 내림차순 입력을 가정한다.
function squarify(items, x, y, w, h, out){
  if(!items.length) return out;
  if(items.length === 1){ out.push({r: items[0], x, y, w, h}); return out; }
  const total = items.reduce((s,v)=>s+v.wg,0);
  const vert = w >= h;         // 가로가 길면 왼쪽에 세로 열을 세운다(그래야 칸이 정사각에 가까워진다)
  const side = vert ? h : w;   // 줄이 뻗는 방향의 길이
  const across = vert ? w : h; // 줄 두께 방향
  let sum = 0, best = Infinity, n = 1;
  for(let i=0;i<items.length;i++){
    const s2 = sum + items[i].wg;
    const thick = across * s2/total;
    let worst = 0; // 이 줄에 i까지 넣었을 때 가장 나쁜 종횡비
    for(let k=0;k<=i;k++){
      const len = side * items[k].wg/s2;
      worst = Math.max(worst, len > 0 ? Math.max(thick/len, len/thick) : Infinity);
    }
    if(worst > best) break;    // 더 넣으면 나빠진다 → 직전까지로 끊는다
    best = worst; sum = s2; n = i+1;
  }
  const thick = across * sum/total;
  let off = 0;
  for(let k=0;k<n;k++){
    const it = items[k], len = side * it.wg/sum;
    out.push(vert ? {r: it, x, y: y+off, w: thick, h: len}
                  : {r: it, x: x+off, y, w: len, h: thick});
    off += len;
  }
  return vert ? squarify(items.slice(n), x+thick, y, w-thick, h, out)
              : squarify(items.slice(n), x, y+thick, w, h-thick, out);
}

function treemap(rows){
  const el = document.getElementById('tree');
  el.innerHTML = '';
  const W = el.clientWidth, H = el.clientHeight || 320;
  if(!W) return; // 접혀 있으면 폭이 0
  const all = rows.filter(r=>r.wg>0).sort((a,b)=>b.wg-a.wg);
  const total = all.reduce((s,r)=>s+r.wg,0);
  if(!total) return;
  // 라벨이 들어갈 최소 면적보다 작아질 칸은 '기타'로 묶는다 — 안 묶으면 폭 몇 px짜리 조각이
  // 수십 개 생겨 트리맵이 읽히지 않는다(비중 0.1%대 종목이 100개 넘는 ETF가 흔하다).
  // 1700px² = 축약 라벨(40x26)이 종횡비 여유를 두고 들어가는 크기.
  // 기준을 화면 면적에서 뽑으므로 폰에서는 자동으로 더 많이 묶인다.
  const minWg = total * 1700 / (W * H);
  const big = all.filter(r=>r.wg>=minWg), small = all.filter(r=>r.wg<minWg);
  let items = all;
  if(small.length > 1){
    const wg = small.reduce((s,r)=>s+r.wg,0);
    const tr = small.filter(r=>r.tracked), trWg = tr.reduce((s,r)=>s+r.wg,0);
    const avg = trWg ? tr.reduce((s,r)=>s+r.wg*r.trackPct,0)/trWg : null; // 묶음 색은 비중 가중평균
    items = big.concat([{name:'기타 '+small.length+'종목', wg, trackPct: avg, tracked: avg!=null, more: small}])
      .sort((a,b)=>b.wg-a.wg);
  }
  for(const c of squarify(items, 0, 0, W, H, [])){
    const r = c.r, d = document.createElement('div');
    d.className = 'cell';
    d.style.cssText = 'left:'+c.x+'px;top:'+c.y+'px;width:'+c.w+'px;height:'+c.h+'px';
    d.style.background = heat(r.tracked ? r.trackPct : null);
    const chg = r.tracked ? sign(r.trackPct)+'%' : '—';
    // 칸 크기에 맞춰 표기를 줄인다(가로만 보면 납작한 칸에서 글자가 잘린다)
    // 해외 종목은 회사명 첫 단어보다 티커가 알아보기 쉽다(Micron→MU, Applied→AMAT). 국내는 종목명.
    const nm = r.more ? r.name
             : (r.cur && r.cur !== 'KRW' && r.sym) ? r.sym.split('.')[0]
             : r.name.split(' ')[0];
    // 이름이 안 들어가는 칸은 아예 비운다 — 숫자만 있으면 어느 종목인지 알 수 없어 읽을 수 없다(툴팁으로 대체)
    if (c.w>=68 && c.h>=46) d.innerHTML = '<b>'+esc(nm)+'</b>'+chg+'<br>'+fmt(r.wg,1)+'%';
    else if (c.w>=40 && c.h>=30) { d.className = 'cell sm'; d.innerHTML = '<b>'+esc(nm)+'</b>'+chg; }
    // \\n — 이 스크립트는 서버 쪽 템플릿 리터럴 안이라 \\n을 써야 클라이언트에 개행 이스케이프로 전달된다
    d.title = r.more
      ? r.name+' 합계 '+fmt(r.wg,1)+'% (가중평균 '+chg+')\\n'
        + r.more.slice(0,10).map(x=>'· '+x.name+' '+fmt(x.wg,2)+'%').join('\\n')
        + (r.more.length>10 ? '\\n… 외 '+(r.more.length-10)+'종목' : '')
      : r.name+' '+chg+' · '+fmt(r.wg,1)+'%';
    el.appendChild(d);
  }
}
function render(){
  if(!D) return;
  const d = D;
  document.getElementById('name').textContent = d.etfName;
  applyTitle();
  if(!recentSaved && d.etfName){ pushRecent(d.code, d.etfName); recentSaved = true; renderRecent(); }
  document.getElementById('meta').textContent = d.code+' · '+(d.issuer||'')+(d.pdfDate && d.pdfDate!=='-' ? ' · PDF '+d.pdfDate : '');
  document.getElementById('bd').style.display = d.isOfficial ? 'none' : '';
  document.getElementById('bdnote').style.display = d.isOfficial ? 'none' : '';
  // 세 칸은 '기준 NAV 이후 누적'이라 기준 시점이 다르면(운용사 PDF 갱신 시차) 같은 지수라도 값이 다르다.
  // 같은 지수 ETF끼리 환율 변동이 왜 다르냐는 혼동이 실제로 있어 구간을 명시한다.
  const bdDates = Object.values(d.fxRefDate||{});
  document.getElementById('bdnote').textContent = '기준 NAV('+(d.navRefDate||'')+') 이후 각 부분의 변동률'
    + (bdDates.length ? ' · 해외는 '+bdDates.sort()[0].slice(5)+' 종가부터' : '')
    + ' · 작은 값은 iNAV 기여분(비중·배수 반영)';
  document.getElementById('cov').style.display = d.isOfficial ? 'none' : '';
  document.getElementById('foot').style.display = d.isOfficial ? 'none' : '';
  // 등락액 표기 (▲250 / ▼735) — %만 있으면 실제로 얼마가 움직였는지 알 수 없다
  const amt = function(v,dd){ return v==null ? '' : (v>0?'▲':v<0?'▼':'')+fmt(Math.abs(v),dd); };
  // 개장 전엔 등락 자체가 없다(서버가 null로 준다) — '+0.00%'가 아니라 —로 둔다
  document.getElementById('mkt').innerHTML = fmt(d.marketPrice,dp(d.marketPrice))+'원 '
    + (d.marketChangePct==null ? '<span class="chg" style="color:var(--muted)">—</span>'
       : '<span class="chg '+cls(d.marketChangePct)+'">'
         + (d.marketChange!=null ? amt(d.marketChange,dp(d.marketPrice))+' ' : '')+sign(d.marketChangePct)+'%</span>')
    + (d.marketOver ? ' <span class="badge b시간외">'+esc(d.krSession==='NXT프리'?'프리':d.krSession==='NXT애프터'?'애프터':'시간외')+'</span>' : '');
  document.getElementById('idx').textContent = d.baseIndex||'';
  // 첫 칸은 등락의 기준이 된 종가 — 등락액은 바로 위 가격줄에 이미 있고, iNAV는 아래 카드에 있어 중복이었다.
  // 시간외 시세일 땐 등락 기준이 당일 정규장 종가라 라벨을 구분한다.
  // 개장 전엔 등락액이 없어도 전일 종가는 안다(etfClose = 최근 확정 종가)
  const refClose = d.marketChange!=null ? d.marketPrice - d.marketChange : d.etfClose || null;
  document.getElementById('stats').innerHTML =
    '<div>'+(d.marketOver?'당일 종가':'전일 종가')+' <b>'+(refClose!=null?fmt(refClose,dp(d.marketPrice))+'원':'—')+'</b></div>'+
    // 공식 iNAV를 쓰는 상품은 기준 NAV가 전영업일 값이라 괴리율 기준이 '마감 공식 iNAV'다 — 라벨도 그렇게
    '<div>괴리율'+(d.premiumBasis==='regular'?'(정규장 기준)':d.premiumBasis==='close'?(d.isOfficial?'(종가↔공식iNAV)':'(종가↔기준NAV)'):'(시장가)')+' <b class="'+cls(d.premiumPct)+'">'+sign(d.premiumPct)+'%</b></div>'+
    '<div>기준 NAV('+esc(d.navRefDate||'')+') <b>'+fmt(d.navRef)+'</b></div>'+
    '<div>순자산 <b>'+esc(d.aum||'—')+'</b></div>'+
    '<div>거래량 <b>'+esc(d.volume||'—')+'</b></div>'+
    '<div>운용보수 <b>'+(d.fee!=null?esc(d.fee)+'%':'—')+'</b></div>';
  document.getElementById('rets').innerHTML = (d.returns||[]).map(r=>'<span class="chip">'+esc(r.periodTypeCode)+' '+sign(r.value,1)+'%</span>').join('');
  document.getElementById('clock').textContent = new Date(d.asOf).toLocaleTimeString('ko-KR')+' KST · 한국장 '+sessLabel(d.krSession);
  // 종가 대비: 최근 확정 종가에서 iNAV가 얼마나 움직였나 — "내일 시초가가 얼마나 뜰지"의 가늠자
  document.getElementById('inav').innerHTML = fmt(d.inav,dp(d.inav))+'원 <span class="chg '+cls(d.inavChangePct)+'">'
    + (d.navRef ? amt(d.inav-d.navRef,dp(d.inav))+' ' : '')+sign(d.inavChangePct)+'%</span>'
    + (d.vsClosePct!=null && d.krSession!=='본장' ? ' <span class="sub '+cls(d.vsClosePct)+'" style="font-size:13px;vertical-align:middle;padding:3px 8px" title="최근 영업일 종가 '+fmt(d.etfClose,dp(d.etfClose))+'원 대비">종가 대비 '+sign(d.vsClosePct)+'%</span>' : '')
    // 장외에 1배수로 굴린 값은 순수 공식값이 아니다 — 배지로 구분한다(설명은 아래 note에)
    + (d.isOfficial ? ' <span class="badge official" style="font-size:12px;vertical-align:middle">'
        + (d.levRolled ? 'KRX 공식 + 장외 추정' : 'KRX 공식')+'</span>' : '');
  const hasRows = !!(d.rows && d.rows.length);
  document.getElementById('holdcard').style.display = hasRows ? '' : 'none';
  document.getElementById('treecard').style.display = hasRows ? '' : 'none';
  const fxTxt = Object.entries(d.fx||{}).map(function(e){
    const c=e[0], v=e[1], chg=(d.fxChangePct||{})[c];
    return c+' '+fmt(v,1)+(chg!=null ? '('+sign(chg)+'%)' : '');
  }).join(' · ');
  // 환율 변동의 기준 시점 — 잠정(마감 iNAV) 프레임이면 장마감 15:30 스팟, 그 외엔 해외 종가일의 고시가
  const fxDates = Object.values(d.fxRefDate||{});
  const fxBasis = !fxDates.length ? '' : d.navProvisional ? ' [장마감 15:30 기준]'
    : ' [기준 '+fxDates.sort()[0].slice(5)+' 종가]';
  document.getElementById('inavsub').textContent = '기준 NAV '+fmt(d.navRef)+'원('+(d.navRefDate||'')
    +(d.navProvisional?', 장마감 잠정':d.navAdjusted?', PDF로 재계산':'')+') 대비'+(fxTxt?' · 환율 '+fxTxt+fxBasis:'')
    + (d.sessContrib ? ' · 이 중 정규장 이후 세션분 '+sign(d.sessContrib)+'%p (정규장 시점 iNAV '+fmt(d.inavRegular,dp(d.inavRegular))+'원)' : '');
  document.getElementById('note').textContent = d.note || '';
  // 주 숫자 = 그 부분의 변동률(같은 통화면 어떤 ETF든 동일) · 작은 값 = iNAV 기여(해외비중·배수 반영)
  const rateHtml = function(rate, contrib){
    if(rate==null && !contrib) return '<span class="muted">—</span>';
    if(rate==null) return '<span class="'+cls(contrib)+'">'+sign(contrib)+'%p</span>';
    // 변동률과 기여가 사실상 같으면(단일 구성) 기여 줄은 생략 — 같은 숫자 반복일 뿐
    const same = Math.abs(rate - contrib) < 0.005;
    return '<span class="'+cls(rate)+'">'+sign(rate)+'%</span>'
      + (same ? '' : '<div class="muted" style="font-size:11px;margin-top:2px;font-weight:normal">기여 '+sign(contrib)+'%p</div>');
  };
  document.getElementById('dom').innerHTML = rateHtml(d.domRate, d.domContrib);
  document.getElementById('frn').innerHTML = rateHtml(d.frnRate, d.frnContrib);
  document.getElementById('fxc').innerHTML = rateHtml(d.fxRate, d.fxContrib);
  document.getElementById('updown').innerHTML = '<span class="up">▲'+d.up+'</span> <span class="down">▼'+d.down+'</span>';
  document.getElementById('coverbar').style.width = d.coveragePct+'%';
  document.getElementById('coverpct').textContent = fmt(d.coveragePct,1)+'%';
  const rows = [...d.rows].sort((a,b)=>{const va=a[sortKey]??-1e9, vb=b[sortKey]??-1e9; return sortAsc?va-vb:vb-va;});
  document.getElementById('rows').innerHTML = rows.map(r=>{
    const curFmt = r.cur==='KRW'?'원':(' '+esc(r.cur||''));
    return '<tr><td title="'+esc(r.name)+'">'+esc(r.name)+(r.sym?' <span class="muted">'+esc(r.sym)+'</span>':'')+'</td>'+
    '<td>'+(r.tracked?'<span class="badge b'+esc(r.session)+'"'+(r.session==='추정'?' title="ETF는 시간외에 거래되지 않아, 그 ETF 구성종목의 시간외 시세로 추정한 값입니다"':'')+'>'+esc(r.session)+'</span>':'<span class="badge">미추적</span>')+'</td>'+
    '<td>'+(r.tracked?fmt(r.price, r.cur==='JPY'||r.cur==='KRW'?0:2)+curFmt:'—')+'</td>'+
    '<td class="'+cls(r.changePct)+'">'+(r.tracked?(r.changePct==null?'<span class="muted" title="오늘 정규장이 아직 시작 전입니다">—</span>':sign(r.changePct)+'%'):'—')
      + (r.sessPct!=null ? '<div class="sub '+(r.sessPct===0?'muted':cls(r.sessPct))
        +'" title="'+(r.sessPct===0?'진행 중인 세션에서 아직 정규장 종가와 같습니다':'현재 진행 중인 세션 변동(정규장 종가 대비)')
        +'">'+sign(r.sessPct)+'%</div>' : '')+'</td>'+
    '<td class="'+cls(r.trackPct)+'">'+(r.tracked?sign(r.trackPct)+'%':'—')+'</td>'+
    '<td>'+fmt(r.wg,2)+'%</td></tr>';
  }).join('') + (d.moreCount ? '<tr><td colspan="6" class="muted" style="text-align:center">…외 '+d.moreCount+'종목 (비중 하위, 미추적분은 추적 바스켓 평균으로 외삽)</td></tr>' : '');
  if ($tree.open) treemap(d.rows); // 접혀 있으면 폭이 0 → 펼칠 때 그린다
  document.getElementById('foot').textContent = 'iNAV = 기준NAV × (1 + Σ 비중×(주수×현재가×환율÷PDF평가액 − 1)) · PDF: 운용사 공식 · 시세: Yahoo(미/일/홍콩/중, 프리·애프터), 토스(미국 주간거래), 네이버(국내 시간외) · 15초 갱신 · 등락 위=정규장 마감, 아래 작은값=진행 중 세션 · 추적변동 = PDF 평가시점 대비 누적(환율 포함)';
}
// 종목 페이지도 매 방문이 '새 문서'라 아무것도 남기지 않으면 들어갈 때마다 처음부터 다시 받는다.
// 마지막 응답을 종목별로 남겨 두고, 들어오면 그걸 먼저 그린다(빈 화면 없음).
// 갱신 주기 안이면 조회를 아예 건너뛰고, 지났으면 화면을 보여준 뒤 뒤에서 새로 받는다.
const DSTORE = 'inavLast', DKEEP = 10; // 종목 10개까지 보관(용량 방어)
function dLoad(code){
  try {
    const all = JSON.parse(localStorage.getItem(DSTORE) || '{}');
    return all[code] || null; // {at, d}
  } catch(e){ return null; }
}
function dSave(code, d){
  try {
    const all = JSON.parse(localStorage.getItem(DSTORE) || '{}');
    all[code] = { at: Date.now(), d: d };
    // 오래된 것부터 버린다
    const keys = Object.keys(all).sort(function(a,b){ return all[b].at - all[a].at; });
    const keep = {};
    keys.slice(0, DKEEP).forEach(function(k){ keep[k] = all[k]; });
    localStorage.setItem(DSTORE, JSON.stringify(keep));
  } catch(e){
    // 용량 초과 — 이번 종목만 남기고 다시 시도(실패해도 화면 동작에는 지장 없음)
    try { localStorage.setItem(DSTORE, JSON.stringify({ [code]: { at: Date.now(), d: d } })); } catch(e2){}
  }
}

async function refresh(){
  if(HOME) return; // 메인 화면에선 종목 데이터를 불러오지 않는다(탭 복귀 시 기본종목이 덮어쓰던 문제)
  try{
    const r = await fetch('/api/inav?code='+CODE);
    const d = await r.json();
    if(d.error) throw new Error(d.error);
    D = d; document.getElementById('err').textContent = '';
    dSave(CODE, d);
    render();
  }catch(e){
    document.getElementById('err').textContent = '오류: '+e.message;
    if(!D){ // 첫 로드 실패 — 헤더가 '불러오는 중'에 멈추지 않게
      document.getElementById('name').textContent = CODE+' 조회 실패';
      document.getElementById('inav').textContent = '—';
      document.getElementById('meta').textContent = e.message;
      // 오류 메시지(#err)는 접힌 부분 안에 있으므로 강제로 펼친다
      document.getElementById('holdcard').style.display = '';
      document.getElementById('holdcard').open = true;
      document.getElementById('treecard').style.display = 'none';
    }
  }
}
// 보이지 않는 탭은 갱신하지 않는다 — 켜둔 채 잊어버린 탭이 외부 API를 계속 긁는 걸 막는다.
// 다시 보이면 즉시 1회 갱신해 최신 상태로 맞춘다.
// 단, 로컬 서버는 예외 — 탭을 뒤로 넘겨두고 제목의 iNAV만 보는 용도라 계속 돌린다.
// (브라우저가 숨은 탭 타이머를 1분 단위로 묶으므로 실제 갱신은 약 1분 간격)
const BG_OK = ${LOCAL};
let timer = null;
// 갱신 주기 — 한국투자증권 키가 살아 있으면 그쪽 주기(3초)로 당긴다(setFast). 네이버·야후 값은 서버 캐시가
// 제 주기대로 묶어 두므로 화면이 자주 물어도 그쪽 호출은 늘지 않는다.
const BASE_MS = ${REFRESH_MS};
let REFRESH = BASE_MS;
function startLoop(){ if(!timer) timer = setInterval(refresh, REFRESH); }
function stopLoop(){ if(timer){ clearInterval(timer); timer = null; } }
// 마지막 응답이 갱신 주기 안이면 다시 받지 않는다(있으면 그걸 그린다).
// 재진입·탭 복귀마다 무조건 refresh()를 부르면 12초 전에 받아 둔 값이 있어도 전체를 다시 훑는다.
// 재사용 창은 갱신 주기보다 넉넉하게 둔다 — 포트폴리오 계산은 종목당 몇 초씩 걸려서, 주기(10초)로
// 자르면 계산이 끝날 즈음 첫 종목은 이미 만료다. 그러면 방금 받은 값을 두고 또 받게 된다.
// 창 안이면 그 값으로 그리고 조회를 건너뛴다 — 어차피 정기 타이머가 한 주기 안에 갱신한다.
const REUSE_MS = 60000;
function refreshIfStale(){
  const last = dLoad(CODE);
  if(last && last.d && Date.now() - last.at < REUSE_MS){
    if(!D){ D = last.d; render(); }
    return;
  }
  refresh();
}
document.addEventListener('visibilitychange', function(){
  if(HOME || BG_OK) return;
  if(document.hidden) stopLoop(); else { refreshIfStale(); startLoop(); }
});
// ---------- 메인 화면 ----------
function itemHtml(x){
  return '<button class="hitem" data-code="'+esc(x.code)+'"><span>'+esc(x.name)+'</span><span class="c">'+esc(x.code)+'</span></button>';
}
function showHome(){
  document.getElementById('name').textContent = 'iNAVnow';
  document.getElementById('meta').textContent = '한국 상장 ETF의 실시간 iNAV · 종목명이나 코드로 검색해 보세요';
  ['homelink','pricerow','stats','rets','recent','fav','trackcard','chartcard','holdcard','treecard'].forEach(function(id){
    const el = document.getElementById(id); if(el) el.style.display = 'none';
  });
  document.getElementById('foot').style.display = 'none';
  ['introcard','home','mktcard'].forEach(function(id){ document.getElementById(id).style.display = ''; });
  applySecOrder();
  mktStart();

  const f = favs();
  const r = recents().filter(function(x){ return !f.some(function(y){ return y.code === x.code; }); });
  let html = '';
  if(f.length) html += '<div class="hsec"><div class="muted">★ 관심</div>' + f.map(itemHtml).join('') + '</div>';
  if(r.length) html += '<div class="hsec"><div class="muted">최근 조회</div>' + r.slice(0, RECENT_MAX).map(itemHtml).join('') + '</div>';
  if(!f.length && !r.length) html += '<div class="hsec"><div class="muted">이런 종목으로 시작해 보세요</div>' + SAMPLES.map(itemHtml).join('') + '</div>';
  const box = document.getElementById('homeLists');
  box.innerHTML = html;
  Array.prototype.forEach.call(box.querySelectorAll('button'), function(b){
    b.onclick = function(){ go(b.dataset.code); };
  });
}

// ---------- 지수 · 환율 ----------
// 국내 지수는 정규장에만 움직여 그 밖에는 '마감'이 붙고, 나스닥 선물·달러원은 24시간 돌아
// 주말·휴장에만 붙는다(판단은 서버에서). 값은 localStorage에 남겨 홈 재진입 때 빈 칸이 없게 한다.
// 지수·환율은 종목 화면과 같은 주기로 그린다. 실제 외부 호출 간격은 서버 캐시가 정한다 —
// 국내 지수는 이 주기 그대로, 야후(선물·환율)는 15초, 야간선물은 25초로 각각 묶인다.
let MKT_MS = BASE_MS;
let MKT = null, MKTAT = 0, mktTimer = null;
let pxTimer = null;
function setFast(ms){
  const next = ms || BASE_MS;
  if(next === REFRESH) return;
  REFRESH = MKT_MS = next;
  if(timer){ stopLoop(); startLoop(); }
  if(mktTimer){ clearInterval(mktTimer); mktTimer = null; mktStart(); }
  if(pxTimer){ clearInterval(pxTimer); pxTimer = setInterval(pxTickVisible, MKT_MS); }
}
function pxTickVisible(){ if(BG_OK || !document.hidden) pfPxTick(); }
function mktStart(){
  if(!MKT){
    try { const c = JSON.parse(localStorage.getItem('mktLast')||'null');
      if(c && Array.isArray(c.d)){ MKT = c.d; MKTAT = c.at || 0; mktRender(); } } catch(e){}
  }
  mktLoad();
  if(!mktTimer) mktTimer = setInterval(function(){ if(!document.hidden || BG_OK) mktLoad(); }, MKT_MS);
}
async function mktLoad(){
  // 갱신 주기 안이면 그냥 둔다 — 앱은 홈에 올 때마다 새 문서라 이게 없으면 매번 다시 받는다
  if(Date.now() - MKTAT < MKT_MS - 1500){ mktRender(); return; }
  try {
    const d = await (await fetch('/api/market')).json();
    if(Array.isArray(d)){
      MKT = d; MKTAT = Date.now();
      try { localStorage.setItem('mktLast', JSON.stringify({at: MKTAT, d: d})); } catch(e){}
    }
  } catch(e){ /* 실패하면 직전 값을 그대로 둔다 */ }
  mktRender();
}
function mktRender(){
  if(!MKT) return;
  document.getElementById('mktbody').innerHTML = MKT.map(function(m){
    const amt = m.chg == null ? '—' : (m.chg>0?'▲':m.chg<0?'▼':'')+fmt(Math.abs(m.chg),2);
    const ch = chCardId(m.name);
    return '<div class="m"'+(ch ? ' data-ch="'+ch+'" title="차트 보기"' : '')+'><div class="mn">'+esc(m.name)+(m.closed?'<span class="badge closed">마감</span>':m.est?'<span class="badge b추정" title="10분 늦은 선물 체결가에 그 뒤 움직임(나스닥100 추종 상품)을 반영한 추정값입니다">추정</span>':m.delayed?'<span class="badge b추정" title="10분 늦은 시세입니다">지연</span>':'')+'</div>'
      + '<div class="mv">'+(m.value==null?'—':fmt(m.value,2))+'</div>'
      + '<div class="mc '+(m.chg?cls(m.chg):'muted')+'">'+amt+(m.chgPct==null?'':' '+sign(m.chgPct)+'%')+'</div></div>';
  }).join('');
  document.getElementById('mktclock').textContent = MKTAT ? new Date(MKTAT).toLocaleTimeString('ko-KR')+' 기준' : '';
}

// ---------- 차트 ----------
// 외부 라이브러리 없이 캔버스에 직접 그린다(앱은 오프라인 에셋이라 CDN을 못 쓴다).
// 열려 있는 동안만 /api/chart를 다시 묻는다 — 분봉은 3초, 일봉 이상은 15초마다.
// 조작: 끌기 = 지난 봉 보기, 휠·두 손가락 = 확대/축소, 탭(마우스는 올리기) = 그 봉의 시·고·저·종.
// (이 코드는 서버 템플릿 문자열 안에 있다 — 역슬래시·백틱·달러+중괄호를 쓰지 않는다)
const CH_RES = [['1','1분'],['3','3분'],['5','5분'],['15','15분'],['60','60분'],['D','일'],['W','주'],['M','월'],['Y','년']];
const CH_AX = 58, CH_TB = 18; // 오른쪽 가격 축, 아래 시간 축
function chCss(n){ return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
function chP2(n){ return (n<10?'0':'')+n; }
function chMinute(res){ return res !== 'D' && res !== 'W' && res !== 'M' && res !== 'Y'; }
// 봉 시각은 한국 시간으로 적는다(나스닥 선물·환율도)
function chLabel(t, res, full){
  const d = new Date(t + 9*3600e3), Y = d.getUTCFullYear(), M = chP2(d.getUTCMonth()+1), D = chP2(d.getUTCDate());
  if(res==='Y') return ''+Y;
  if(res==='M') return full ? Y+'-'+M : String(Y).slice(2)+'.'+M;
  if(res==='W' || res==='D') return full ? Y+'-'+M+'-'+D : M+'/'+D;
  const hm = chP2(d.getUTCHours())+':'+chP2(d.getUTCMinutes());
  return full ? Y+'-'+M+'-'+D+' '+hm : hm;
}
function chStep(r){ const p = Math.pow(10, Math.floor(Math.log10(r))), f = r/p; return (f<1.5?1:f<3?2:f<7?5:10)*p; }
function makeChart(box, id, dec){
  const c = { id: id, dec: dec, res: '5', bars: [], end: 0, bw: 8, hover: -1, timer: null, on: false, err: '', seq: 0 };
  try { const r = localStorage.getItem('chRes'); if(r && CH_RES.some(function(x){ return x[0]===r; })) c.res = r; } catch(e){}
  box.innerHTML = '<div class="chres">' + CH_RES.map(function(r){ return '<button type="button" data-r="'+r[0]+'">'+r[1]+'</button>'; }).join('') + '</div>'
    + '<div class="chtip"></div><canvas class="chcv"></canvas><div class="hint chst"></div>';
  const cv = box.querySelector('canvas'), tip = box.querySelector('.chtip'), stEl = box.querySelector('.chst');
  const btns = box.querySelectorAll('.chres button');
  function mark(){ btns.forEach(function(b){ b.classList.toggle('on', b.dataset.r === c.res); }); }
  btns.forEach(function(b){ b.onclick = function(){
    c.res = this.dataset.r; try { localStorage.setItem('chRes', c.res); } catch(e){}
    c.bars = []; c.end = 0; c.hover = -1; c.err = ''; stEl.textContent = ''; mark(); draw(); load();
  }; });
  mark();
  function geom(){ const w = cv.clientWidth, h = cv.clientHeight, pw = w - CH_AX; return { w: w, h: h, pw: pw, n: Math.max(5, Math.floor(pw / c.bw)) }; }
  function vis(g){ const last = c.bars.length - 1 - c.end; return { first: Math.max(0, last - g.n + 1), last: last }; }
  function xOf(g, v, i){ return g.pw - (v.last - i + 0.5) * c.bw; }
  function clampEnd(){ c.end = Math.max(0, Math.min(Math.max(0, c.bars.length - 5), c.end)); }
  function draw(){
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if(!w || !h) return;
    if(cv.width !== Math.round(w*dpr) || cv.height !== Math.round(h*dpr)){ cv.width = Math.round(w*dpr); cv.height = Math.round(h*dpr); }
    const x = cv.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, w, h);
    const up = chCss('--up'), dn = chCss('--down'), mu = chCss('--muted'), bd = chCss('--bd');
    x.font = '11px system-ui, -apple-system, sans-serif'; x.lineWidth = 1;
    if(!c.bars.length){
      x.fillStyle = mu; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(c.err ? '차트를 받지 못했습니다' : '불러오는 중…', w/2, h/2); tip.innerHTML = '&nbsp;'; return;
    }
    const g = geom(), v = vis(g);
    let lo = Infinity, hi = -Infinity, vmax = 0;
    for(let i = v.first; i <= v.last; i++){ const b = c.bars[i]; if(b[3] < lo) lo = b[3]; if(b[2] > hi) hi = b[2]; if(b[5] > vmax) vmax = b[5]; }
    if(hi === lo){ hi += Math.abs(hi)*0.001 || 1; lo -= Math.abs(lo)*0.001 || 1; }
    const ph = h - CH_TB, volH = vmax > 0 ? ph*0.18 : 0, top = 6, pBot = ph - volH - 6;
    const pad = (hi - lo)*0.06; hi += pad; lo -= pad;
    const Y = function(p){ return top + (hi - p) / (hi - lo) * (pBot - top); };
    // 가격 눈금
    const step = chStep((hi - lo)/5), sd = Math.max(c.dec, step < 1 ? Math.ceil(-Math.log10(step)) : 0);
    x.strokeStyle = bd; x.fillStyle = mu; x.textAlign = 'left'; x.textBaseline = 'middle';
    for(let p = Math.ceil(lo/step)*step; p <= hi; p += step){
      const y = Math.round(Y(p)) + 0.5;
      x.beginPath(); x.moveTo(0, y); x.lineTo(g.pw, y); x.stroke(); x.fillText(fmt(p, sd), g.pw + 6, y);
    }
    // 시간 눈금 — 최근 봉부터 약 90px마다
    const every = Math.max(1, Math.round(90 / c.bw));
    x.textAlign = 'center'; x.textBaseline = 'top';
    for(let i = v.last; i >= v.first; i -= every){
      const xx = Math.round(xOf(g, v, i)) + 0.5;
      x.globalAlpha = 0.5; x.beginPath(); x.moveTo(xx, top); x.lineTo(xx, ph); x.stroke(); x.globalAlpha = 1;
      if(xx > 18 && xx < g.pw - 10) x.fillText(chLabel(c.bars[i][0], c.res), xx, ph + 4);
    }
    // 봉 — 오르면 빨강, 내리면 파랑(종가가 시가 이상이면 오름)
    const body = Math.max(1, c.bw*0.7);
    for(let i = v.first; i <= v.last; i++){
      const b = c.bars[i], xx = xOf(g, v, i), col = b[4] >= b[1] ? up : dn;
      x.strokeStyle = col; x.fillStyle = col;
      x.beginPath(); x.moveTo(Math.round(xx) + 0.5, Y(b[2])); x.lineTo(Math.round(xx) + 0.5, Y(b[3])); x.stroke();
      const y1 = Y(Math.max(b[1], b[4])), y2 = Y(Math.min(b[1], b[4]));
      x.fillRect(xx - body/2, y1, body, Math.max(1, y2 - y1));
      if(volH && b[5] > 0){ const vh = b[5]/vmax*volH; x.globalAlpha = 0.3; x.fillRect(xx - body/2, ph - vh, body, vh); x.globalAlpha = 1; }
    }
    // 현재가 선과 축 표시
    const L = c.bars[c.bars.length - 1], ly = Y(L[4]), lc = L[4] >= L[1] ? up : dn;
    if(ly >= top && ly <= pBot){
      x.strokeStyle = lc; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(0, Math.round(ly) + 0.5); x.lineTo(g.pw, Math.round(ly) + 0.5); x.stroke(); x.setLineDash([]);
      x.fillStyle = lc; x.fillRect(g.pw + 1, ly - 8, CH_AX - 1, 16);
      x.fillStyle = '#fff'; x.textAlign = 'left'; x.textBaseline = 'middle'; x.fillText(fmt(L[4], c.dec), g.pw + 5, ly);
    }
    // 고른 봉(없으면 마지막 봉)의 시·고·저·종 — 등락은 앞 봉 종가 대비
    const hv = c.hover >= v.first && c.hover <= v.last ? c.hover : -1;
    if(hv >= 0){
      const xx = Math.round(xOf(g, v, hv)) + 0.5;
      x.strokeStyle = mu; x.setLineDash([2, 3]); x.beginPath(); x.moveTo(xx, top); x.lineTo(xx, ph); x.stroke(); x.setLineDash([]);
    }
    const k = hv >= 0 ? hv : c.bars.length - 1, tb = c.bars[k], pb = c.bars[k - 1];
    const chg = pb ? (tb[4]/pb[4] - 1)*100 : null;
    tip.innerHTML = '<span class="muted" style="white-space:nowrap">'+esc(chLabel(tb[0], c.res, true))+'</span> <span style="white-space:nowrap">시 '+fmt(tb[1], c.dec)+' 고 '+fmt(tb[2], c.dec)+' 저 '+fmt(tb[3], c.dec)
      +' 종 <b class="'+(chg == null ? '' : cls(chg))+'">'+fmt(tb[4], c.dec)+(chg == null ? '' : ' '+sign(chg)+'%')+'</b></span>';
  }
  function idxAt(e){
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, g = geom(), v = vis(g);
    if(px > g.pw || !c.bars.length) return -1;
    return Math.max(v.first, Math.min(v.last, v.last - Math.floor((g.pw - px) / c.bw)));
  }
  // 끌기·두 손가락·탭. 세로로 밀면 브라우저가 화면을 굴린다(touch-action: pan-y)
  const pts = new Map(); let drag = null, pinch = null;
  cv.addEventListener('pointerdown', function(e){
    try { cv.setPointerCapture(e.pointerId); } catch(err){}
    pts.set(e.pointerId, e.clientX);
    if(pts.size === 1) drag = { x: e.clientX, end: c.end, moved: false };
    else if(pts.size === 2){ const a = Array.from(pts.values()); pinch = { d: Math.abs(a[0] - a[1]) || 1, bw: c.bw }; drag = null; }
  });
  cv.addEventListener('pointermove', function(e){
    if(pts.has(e.pointerId)) pts.set(e.pointerId, e.clientX);
    if(pinch && pts.size === 2){
      const a = Array.from(pts.values());
      c.bw = Math.max(2, Math.min(40, pinch.bw * (Math.abs(a[0] - a[1]) || 1) / pinch.d)); clampEnd(); draw(); return;
    }
    if(drag){
      const dx = e.clientX - drag.x;
      if(Math.abs(dx) > 5) drag.moved = true;
      if(drag.moved){ c.end = drag.end + Math.round(dx / c.bw); clampEnd(); draw(); }
      return;
    }
    if(e.pointerType === 'mouse'){ c.hover = idxAt(e); draw(); }
  });
  function lift(e){
    const tap = drag && !drag.moved && pts.size === 1;
    pts.delete(e.pointerId);
    if(pts.size < 2) pinch = null;
    if(!pts.size){
      if(tap && e.type === 'pointerup' && e.pointerType !== 'mouse'){ const i = idxAt(e); c.hover = c.hover === i ? -1 : i; draw(); }
      drag = null;
    }
  }
  cv.addEventListener('pointerup', lift);
  cv.addEventListener('pointercancel', lift);
  cv.addEventListener('pointerleave', function(e){ if(e.pointerType === 'mouse' && !drag){ c.hover = -1; draw(); } });
  cv.addEventListener('wheel', function(e){
    e.preventDefault(); c.bw = Math.max(2, Math.min(40, c.bw * (e.deltaY < 0 ? 1.15 : 1/1.15))); clampEnd(); draw();
  }, { passive: false });
  async function load(){
    const seq = ++c.seq, res = c.res;
    try {
      const d = await (await fetch('/api/chart?id='+encodeURIComponent(c.id)+'&r='+res)).json();
      if(seq !== c.seq || res !== c.res) return; // 그 사이 주기를 바꿨거나 더 새 응답이 있다
      if(d.error) throw new Error(d.error);
      // 지난 봉을 보고 있으면(끌어 둔 상태) 새 봉이 붙어도 보던 자리를 지킨다
      const prev = c.bars.length ? c.bars[c.bars.length - 1][0] : null;
      if(c.end > 0 && prev != null) c.end += d.bars.filter(function(b){ return b[0] > prev; }).length;
      c.bars = d.bars || []; c.err = ''; clampEnd();
      stEl.textContent = !c.bars.length ? '봉이 없습니다.' : (d.note || '');
    } catch(e){
      if(seq !== c.seq) return;
      c.err = e.message; stEl.textContent = '차트를 받지 못했습니다: ' + e.message;
    }
    draw();
  }
  function tick(){
    if(!c.on) return;
    if(!document.hidden) load();
    c.timer = setTimeout(tick, chMinute(c.res) ? 3000 : 15000);
  }
  c.start = function(){ if(c.on) return; c.on = true; draw(); tick(); };
  c.stop = function(){ c.on = false; clearTimeout(c.timer); };
  window.addEventListener('resize', function(){ if(c.on) draw(); });
  return c;
}
// 지수·환율 카드 → 팝업 차트. 코스피·코스닥 카드가 야간선물을 보여 줄 때는 지수선물 차트다.
const CH_CARD = { KOSPI: '코스피', KOSDAQ: '코스닥', K200F: '코스피200 선물', KQ150F: '코스닥150 선물', NQ: '나스닥 선물 · Vantage NAS100FT', USDKRW: '달러/원' };
function chCardId(name){
  if(/나스닥/.test(name)) return 'NQ';
  if(/달러/.test(name)) return 'USDKRW';
  const night = /야간선물/.test(name); // 정규장이 끝나면 지수 카드가 야간선물 카드로 바뀐다
  if(/코스닥/.test(name)) return night ? 'KQ150F' : 'KOSDAQ';
  if(/코스피/.test(name)) return night ? 'K200F' : 'KOSPI';
  return '';
}
let CHPOP = null;
function chOpen(id){
  if(!CH_CARD[id]) return;
  document.getElementById('chttl').textContent = CH_CARD[id];
  if(CHPOP) CHPOP.stop();
  CHPOP = makeChart(document.getElementById('chbox'), id, 2);
  document.getElementById('chdlg').showModal();
  CHPOP.start();
}
document.getElementById('chdlg').addEventListener('close', function(){ if(CHPOP){ CHPOP.stop(); CHPOP = null; } });
document.getElementById('mktbody').addEventListener('click', function(e){
  const m = e.target.closest('.m');
  if(m && m.dataset.ch) chOpen(m.dataset.ch);
});
// ETF 상세 — 실시간 iNAV 아래 접힌 차트. 펼칠 때만 받기 시작하고 접으면 멈춘다.
let CHETF = null;
document.getElementById('chartcard').addEventListener('toggle', function(){
  if(this.open){ if(!CHETF) CHETF = makeChart(document.getElementById('etfchart'), CODE, 0); CHETF.start(); }
  else if(CHETF) CHETF.stop();
});

// ---------- 홈 섹션 순서 ----------
// HTML5 drag&drop은 모바일 WebView에서 동작하지 않아 pointer 이벤트로 직접 옮긴다.
// 드래그 중 카드를 실제로 DOM에서 이동시키므로 미리보기가 곧 결과다.
const SEC_DEF = ['lists','mkt','pf'];
function secOrder(){
  try {
    const a = JSON.parse(localStorage.getItem('secOrder'));
    if(Array.isArray(a) && a.length === SEC_DEF.length && SEC_DEF.every(function(k){ return a.indexOf(k) >= 0; })) return a;
  } catch(e){}
  return SEC_DEF.slice();
}
function applySecOrder(){
  const box = document.getElementById('hsecs');
  secOrder().forEach(function(k){
    const el = box.querySelector('[data-sec="'+k+'"]');
    if(el) box.appendChild(el); // 순서대로 뒤에 붙이면 그 순서가 된다
  });
}
// 끌어서 순서 바꾸기 — 홈 섹션과 포트폴리오 행이 같이 쓴다. 손잡이를 누른 항목을 같은 부모 안에서
// 옮기고, 놓으면 바뀐 순서의 항목들을 done에 넘긴다. 숨어 있는 항목은 자리 계산에서 건너뛴다.
function dragSort(e, itemSel, done){
  const item = e.target.closest(itemSel);
  if(!item) return;
  e.preventDefault(); // 손잡이에서 시작한 터치는 스크롤로 넘기지 않는다
  const box = item.parentNode;
  const items = function(){ return Array.prototype.filter.call(box.children, function(s){ return s.matches(itemSel); }); };
  item.classList.add('drag');
  function move(ev){
    const y = ev.clientY;
    const sibs = items().filter(function(s){ return s !== item && s.offsetParent; });
    for(let i = 0; i < sibs.length; i++){
      const r = sibs[i].getBoundingClientRect();
      if(y > r.top && y < r.bottom){
        box.insertBefore(item, y < r.top + r.height/2 ? sibs[i] : sibs[i].nextSibling);
        break;
      }
    }
  }
  function up(){
    item.classList.remove('drag');
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', up);
    done(items());
  }
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
}
function gripDown(e){
  dragSort(e, '.sect', function(els){
    try { localStorage.setItem('secOrder', JSON.stringify(els.map(function(s){ return s.dataset.sec; }))); } catch(e){}
  });
}
// 포트폴리오 행 — 끄는 동안 15초 갱신이 목록을 다시 그리면 잡고 있던 행이 사라지므로 그리기를 멈춘다
let PFDRAG = false;
function pfGrip(e){
  PFDRAG = true;
  dragSort(e, '.pfrow', function(els){
    PFDRAG = false;
    const pos = els.map(function(el){ return +el.dataset.i; });
    const slots = pos.slice().sort(function(a, b){ return a - b; });
    const l = PF.slice();
    slots.forEach(function(p, k){ l[p] = PF[pos[k]]; });
    if(l.some(function(h, i){ return h !== PF[i]; })) pfSet(l);
    pfRender();
  });
  if(!e.defaultPrevented) PFDRAG = false; // 행을 못 찾아 시작하지 않았다
}

// ---------- 내 포트폴리오 ----------
// 보유 종목의 실시간 iNAV로 지금 평가금액을 낸다. 수량·단가는 localStorage에만 두고 서버로 보내지 않는다.
const ICON_EDIT = '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.6 3.4a2 2 0 0 1 2.9 2.9L7.5 18.3 3.5 19.4l1.1-4Z"/></svg>';
const ICON_DEL  = '<svg viewBox="0 0 24 24"><path d="M3.5 6.5h17"/><path d="M18.5 6.5 17.4 20a1 1 0 0 1-1 .9H7.6a1 1 0 0 1-1-.9L5.5 6.5"/><path d="M9.8 10.5v6M14.2 10.5v6"/><path d="M9 6.5V4.4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2.1"/></svg>';
const PFSTORE = 'pf';
// 공개 서버(auth.js로 띄운 경우)는 서버 파일에 저장한다 — 집·폰에서 같은 포트폴리오를 본다.
// 로컬판은 이 브라우저에만 저장한다(서버로 아무것도 보내지 않는다).
const PF_REMOTE = ${!LOCAL && !ANDROID};
const pfLocal = () => { try { return JSON.parse(localStorage.getItem(PFSTORE)||'[]'); } catch(e){ return []; } };
let PF = PF_REMOTE ? [] : pfLocal();
let PF_OK = !PF_REMOTE; // 서버 저장을 실제로 쓸 수 있는지
let PF_DOWN = '';    // 서버 모드에서 목록을 못 불러온 상태 — 편집을 막는다(빈 목록으로 덮어쓰면 원본이 날아간다)
let PFV = {};        // code → 최근 계산한 {inav, price}
let PFAT = null;     // 화면에 보이는 기준 시각(현재가만 갱신해도 움직인다)
let PFCAT = null;    // iNAV 전체 계산 시각 — 재계산 판단은 이걸로 한다
                     // (현재가 갱신이 PFAT를 밀면 PF_TTL 조건이 매번 리셋돼 iNAV가 영영 안 바뀐다)
let PFERR = '';      // 저장 실패 안내
let PFSTALE = [];    // 이번 계산에서 못 받아 이전 값을 그대로 쓰는 종목명들
let PFBUSY = false, pfEditIdx = -1, pfPick = null;
const PF_TTL = 60e3; // iNAV 전체 재계산 간격. 더 줄여도 외부 호출은 시세 캐시(30초)에 묶여 늘지 않지만,
                     // 장외에는 3종목 계산에 4.7초가 들어 30초로 하면 거의 쉬지 않고 돈다
const PF_RETRY = 20e3; // 일부 종목을 못 받았을 때 다음 재계산까지. PFCAT을 아예 안 밀면 즉시 재계산이
                       // 끝없이 돌고, 그냥 밀면 실패한 값이 다음 주기까지 최신인 척한다
// 계산 한 판의 끝을 한 곳에서 확정한다 — 화면 시각·재계산 시각·낡은 종목 안내가 어긋나지 않게.
// 자동 계산과 수동 '지금 다시 받기'가 같은 규칙을 쓴다.
function pfMarkCalc(staleNames){
  PFSTALE = staleNames || [];
  PFAT = new Date();
  PFCAT = PFSTALE.length ? new Date(Date.now() - PF_TTL + PF_RETRY) : PFAT;
  pfSaveCalc();
}
// 종목 상세 ↔ 홈 이동은 매번 '새 문서'라 PFV·PFAT가 메모리에서 사라진다(앱은 file:// 이동이라 특히).
// 남겨 두지 않으면 재계산 간격(PF_TTL)이 안 지났는데도 홈에 올 때마다 전 종목을 다시 조회한다.
const PFCSTORE = 'pfCalc';
(function pfLoadCalc(){
  try {
    const d = JSON.parse(localStorage.getItem(PFCSTORE) || 'null');
    if(d && d.at && d.v){ PFV = d.v; PFAT = new Date(d.at); PFCAT = new Date(d.cat || d.at); PFSTALE = d.stale || []; }
  } catch(e){}
})();
function pfSaveCalc(){
  try {
    const v = {}; // 지운 종목의 값은 남기지 않는다
    PF.forEach(function(h){ if(PFV[h.code]) v[h.code] = PFV[h.code]; });
    localStorage.setItem(PFCSTORE, JSON.stringify({at: PFAT ? +PFAT : Date.now(), cat: PFCAT ? +PFCAT : null, v: v, stale: PFSTALE}));
  } catch(e){}
}
// 평가 기준: 정규장 중엔 '현재가'(실제로 팔릴 값), 그 밖에는 'iNAV'(체결가가 멈춰 있어 유일한 단서)가 기본.
// 첫 렌더는 시계로 추정하고, 첫 조회 응답의 krSession으로 교정한다(공휴일은 시계로 알 수 없다).
// 직접 누르면 그 선택을 지키고, 새로 열면 다시 기본값으로 돌아간다.
function pfDefBasis(sess){
  if(sess) return sess === '본장' ? 'price' : 'inav';
  const k = new Date(Date.now() + 9 * 3600e3);
  const hm = k.getUTCHours() * 100 + k.getUTCMinutes(), wd = k.getUTCDay();
  return (wd >= 1 && wd <= 5 && hm >= 900 && hm < 1530) ? 'price' : 'inav';
}
let PFB = pfDefBasis(null), pfBPinned = false;
function pfBasis(b){ PFB = b; pfBPinned = true; pfRender(); }
async function pfLoad(){
  if(!PF_REMOTE) return;
  let r;
  try { r = await fetch('/api/pf'); }
  catch(e){ PF_DOWN = '서버에 연결할 수 없어 포트폴리오를 불러오지 못했습니다.'; PF_OK = false; PF = []; return; }
  if(r.status === 404){ // 래퍼 없이 ETF_SERVER=1로 띄운 구성 — 저장 API 자체가 없다 → 브라우저 저장
    PF_OK = false; PF = pfLocal(); return;
  }
  if(!r.ok){
    // 파일 손상·권한 오류 등. 여기서 브라우저 저장으로 조용히 넘어가면, 이후 수정한 내용이
    // 서버가 살아난 뒤 사라진다. 그래서 오류를 그대로 보여주고 편집을 막는다.
    let msg = '';
    try { msg = (await r.json()).error || ''; } catch(e){}
    PF_DOWN = msg || ('포트폴리오를 불러오지 못했습니다 (HTTP '+r.status+')');
    PF_OK = false; PF = [];
    return;
  }
  try {
    const d = await r.json();
    if(!Array.isArray(d.items)) throw new Error('형식이 올바르지 않습니다');
    PF = d.items; PF_OK = true; PF_DOWN = '';
  } catch(e){ PF_DOWN = '서버 응답을 해석할 수 없습니다.'; PF_OK = false; PF = []; }
}
// 저장 요청을 한 줄로 세운다 — 빠르게 연달아 고치면 PUT 순서가 뒤바뀌어 옛 목록이 최종본이 될 수 있다
let pfQueue = Promise.resolve();
function pfSet(l){
  PF = l;
  if(!(PF_REMOTE && PF_OK)){ localStorage.setItem(PFSTORE, JSON.stringify(l)); return; }
  const body = JSON.stringify(l);
  pfQueue = pfQueue.then(function(){
    return fetch('/api/pf', {method:'PUT', headers:{'Content-Type':'application/json'}, body: body})
      .then(function(r){
        if(!r.ok) throw new Error(r.status);
        if(PFERR){ PFERR = ''; pfRender(); }
      });
  }).catch(function(){ // 체인이 끊기지 않게 여기서 흡수하고 안내만 띄운다
    PFERR = '서버에 저장하지 못했습니다 — 새로고침하면 되돌아갑니다.'; pfRender();
  });
}
// 계좌 — 같은 종목도 계좌마다 따로 담는다. 고른 계좌는 이 기기에만 기억한다(null = 전체, '' = 계좌 미지정).
const PFACCT = 'pfAcct';
let PFACC = (function(){ try { const v = localStorage.getItem(PFACCT); return v == null ? null : JSON.parse(v); } catch(e){ return null; } })();
let PFACCL = [];
function pfCodes(){ // 같은 종목은 한 번만 조회한다
  const s = [];
  PF.forEach(function(h){ if(s.indexOf(h.code) < 0) s.push(h.code); });
  return s;
}
function pfAccts(){ // 담은 순서대로, 계좌 미지정은 맨 뒤
  const s = []; let none = false;
  PF.forEach(function(h){ const a = h.acct || ''; if(!a) none = true; else if(s.indexOf(a) < 0) s.push(a); });
  if(none) s.push('');
  return s;
}
function pfAcc(a){
  PFACC = a;
  try { if(a == null) localStorage.removeItem(PFACCT); else localStorage.setItem(PFACCT, JSON.stringify(a)); } catch(e){}
  pfRender();
}
const amtHtml = (v, c) => (v>0?'▲':v<0?'▼':'')+fmt(Math.abs(v),0)+(c||'원');

function pfRender(){
  if(PFDRAG) return;
  const sum = document.getElementById('pfsum'), box = document.getElementById('pfbody');
  const ck = document.getElementById('pfclock'), bad = PF_DOWN || PFERR;
  ck.textContent = bad ? bad
    : PFAT ? PFAT.toLocaleTimeString('ko-KR')+' KST 기준'
        + (PFSTALE.length ? ' · '+PFSTALE.length+'종목 이전 값' : '') : PF.length ? '계산 중…' : '';
  ck.title = PFSTALE.length ? PFSTALE.join(', ')+' — 자료를 못 받아 이전 값입니다(곧 다시 시도)' : '';
  ck.className = bad ? 'up' : 'muted';
  // 불러오기에 실패했으면 추가·수정을 막는다 — 빈 목록 상태로 저장하면 서버의 원본이 날아간다
  document.getElementById('pfaddbtn').disabled = !!PF_DOWN;
  document.getElementById('pfrf').disabled = !!PF_DOWN;
  Array.prototype.forEach.call(document.querySelectorAll('#pfbasis button'), function(b){
    b.classList.toggle('on', b.dataset.b === PFB);
  });
  sum.style.display = PF.length && !PF_DOWN ? '' : 'none';
  // 계좌가 둘 이상일 때만 계좌 선택 줄을 보인다
  const accts = pfAccts(), acEl = document.getElementById('pfaccts');
  const acc = accts.length > 1 && accts.indexOf(PFACC) >= 0 ? PFACC : null;
  PFACCL = accts.length > 1 ? [null].concat(accts) : [];
  acEl.style.display = PFACCL.length && !PF_DOWN ? '' : 'none';
  acEl.innerHTML = PFACCL.map(function(a, k){
    return '<button type="button" class="'+(a === acc ? 'on' : '')+'" onclick="pfAcc(PFACCL['+k+'])">'
      + (a == null ? '전체' : a === '' ? '계좌 미지정' : esc(a))+'</button>';
  }).join('');
  if(PF_DOWN){
    sum.innerHTML = '';
    box.innerHTML = '<div id="pfempty">지우거나 덮어쓰지 않도록 편집을 잠갔습니다. 서버의 <b>portfolio.json</b>을 확인한 뒤 새로고침해 주세요.</div>';
    return;
  }
  if(!PF.length){
    sum.innerHTML = '';
    box.innerHTML = '<div id="pfempty">보유한 ETF를 추가하면 구성종목의 실시간 시세로 계산한 <b>지금 이 순간의 평가금액</b>을 보여줍니다.<br>'
      + (PF_REMOTE && PF_OK
          ? '수량·평균단가는 이 서버에 저장되어 어느 기기로 접속해도 같은 목록을 봅니다.'
          : '수량·평균단가는 이 브라우저에만 저장되며 서버로 전송되지 않습니다.')
      + '</div>';
    return;
  }
  const bLbl = PFB === 'price' ? '현재가' : 'iNAV';
  const sel = [];
  PF.forEach(function(h, i){ if(acc == null || (h.acct || '') === acc) sel.push({h: h, i: i}); });
  let cost = 0, val = 0, allKnown = true;
  const rows = sel.map(function(x){
    const h = x.h;
    const c = h.avg * h.qty, q = PFV[h.code] || null;
    const u = q ? (PFB === 'price' ? q.price : q.inav) : null; // 선택한 기준의 단가
    cost += c;
    if(u == null) allKnown = false; else val += u * h.qty;
    // 종목별 어제 대비는 1주 기준(가격 옆에 붙으므로) — 합계와 달리 아는 종목만 표시한다
    const pv = q && q.base > 0 ? q.base : null;
    const dd = (u != null && pv) ? u - pv : null;
    return { h: h, i: x.i, cost: c, unit: u, val: u != null ? u * h.qty : null,
      dayD: dd, dayP: dd != null ? dd / pv * 100 : null };
  });
  const total = allKnown ? val : null;
  const diff = total != null ? total - cost : null;
  const pct = (diff != null && cost > 0) ? diff / cost * 100 : null;
  // 어제 대비 — 기준은 직전 거래일 종가다. 어제 그 수량을 종가로 들고 있었다면 얼마였는지와 견준다.
  // 하나라도 전일 종가를 모르면 합계를 내지 않는다(일부만 더하면 틀린 금액이 된다).
  let dayBase = 0, dayKnown = total != null, dayLbl = '어제보다', dayReg = false;
  sel.forEach(function(x){
    const h = x.h, q = PFV[h.code];
    if(q && q.dayLabel){ dayLbl = q.dayLabel; dayReg = !!q.dayReg; } // 종목마다 같다(서버가 달력으로 정한다)
    if(q && q.base > 0) dayBase += q.base * h.qty; else dayKnown = false;
  });
  const dayDiff = dayKnown ? total - dayBase : null;
  const dayPct = (dayDiff != null && dayBase > 0) ? dayDiff / dayBase * 100 : null; // 평가액이 얼마나 늘었나
  // 변동 카드는 '원금 대비 손익률' 카드다 — 그 아래 어제 대비도 같은 지표의 변화여야 한다.
  // 평가액 증가율을 여기 적으면 카드 숫자에서 빼도 어제 손익률이 나오지 않는다
  // (실측: 손익률 23.41%, 어제 22.01% → 차이 1.40%p인데 평가액 증가율은 1.14%).
  const dayPp = (dayDiff != null && cost > 0) ? dayDiff / cost * 100 : null;
  const dayOn = localStorage.getItem('pfDay') !== '0';
  // 외부 공개용이면 금액만 '-'로 — 비율(수익률·비중·%p)과 1주 가격(평단·현재가·주당 등락)은 그대로
  const hide = pfHidden();
  // 가린 자리는 '-'도 남기지 않고 비운다(사용자 요청) — 큰 숫자 칸은 높이만 지키게 빈칸을 둔다
  const M = function(html){ return hide ? '' : html; };
  // 기준이 '오늘 종가'인데 차이가 0이면 아무것도 보여주지 않는다 — 장이 끝나면 현재가는 시간외
  // 체결이 없는 한 종가 그대로여서 '오늘 종가보다 0원 +0.00%'가 종일 붙어 있다(사용자 지적).
  // iNAV는 장외에도 계속 움직이므로 그대로 나온다. 시간외 체결이 있으면 현재가도 값이 생긴다.
  const dayShow = dayOn && dayDiff != null && !(dayReg && Math.round(dayDiff) === 0);
  const dayHtml = function(inner){ return dayShow
    ? '<span class="day '+cls(dayDiff)+'">'+inner+'</span>' : ''; };
  sum.innerHTML =
    '<div class="bx"><div class="muted">원금</div><div class="v">'+(hide ? '&nbsp;' : fmt(cost,0)+'원')+'</div></div>'+
    '<div class="bx"><div class="muted">현재가치 <span style="font-size:10.5px">'+bLbl+' 기준</span></div>'+
      '<div class="v">'+(hide ? '&nbsp;' : total!=null ? fmt(total,0)+'원' : '—')+'</div>'+
      (hide ? '' : dayHtml(dayLbl+' '+amtHtml(dayDiff)))+'</div>'+
    '<div class="bx"><div class="muted">변동</div><div class="v '+(diff!=null?cls(diff):'')+'">'+
      // 금액을 가리면 수익률이 그 자리를 큰 글씨로 차지한다
      (diff==null ? '—' : hide ? sign(pct)+'%' : amtHtml(diff)+'<span class="pct">'+sign(pct)+'%</span>')+'</div>'+
      dayHtml(dayLbl+' '+sign(dayPp)+'%p')+'</div>';
  // 비중은 선택한 기준의 평가금액 — 값이 움직이면 막대도 따라 움직인다. 아직 못 구했으면 원금 기준.
  const base = (total != null && total > 0) ? total : cost;
  box.innerHTML = rows.map(function(r){
    const i = r.i;
    const mine = r.val != null ? r.val : r.cost;
    const w = base > 0 ? Math.min(100, mine / base * 100) : 0;
    const d = r.val != null ? r.val - r.cost : null;
    const p = (d != null && r.cost > 0) ? d / r.cost * 100 : null;
    return '<div class="pfrow" data-i="'+i+'">'+
      '<div class="nm">'+(rows.length > 1 ? '<span class="grip" onpointerdown="pfGrip(event)" title="끌어서 순서 변경">≡</span>' : '')+
        '<a href="?code='+esc(r.h.code)+'" title="'+esc(r.h.name)+' 상세 보기">'+esc(r.h.name)+'</a>'+
        (acc == null && r.h.acct ? '<span class="pfac">'+esc(r.h.acct)+'</span>' : '')+
        '<span class="act">'+
          '<button type="button" title="수정" onclick="pfOpen('+i+')">'+ICON_EDIT+'</button>'+
          '<button type="button" title="삭제" onclick="pfDel('+i+')">'+ICON_DEL+'</button>'+
        '</span></div>'+
      '<div class="pfbar" title="'+(r.val!=null?bLbl:'원금')+' 기준 비중 '+fmt(w,1)+'%">'+
        '<i style="width:'+w.toFixed(1)+'%"></i><span>'+fmt(w,1)+'%'+
        (mine!=null && !hide ? '<b>('+fmt(mine,0)+')</b>' : '')+'</span></div>'+
      '<div class="dt"><span class="muted">'+M(fmt(r.h.qty,0)+'주 · ')+'평균 '+fmt(r.h.avg,dp(r.h.avg))+'원'+
        (r.unit!=null ? ' → '+bLbl+' '+fmt(r.unit,dp(r.unit))+'원' : '')+
        (dayOn && r.dayD != null && !(dayReg && Math.round(r.dayD) === 0)
          ? ' <span class="day '+cls(r.dayD)+'" title="'+esc(dayLbl)+'">'+amtHtml(r.dayD)
          + '<span class="pct">'+sign(r.dayP)+'%</span></span>' : '')+'</span>'+
        '<span class="'+(d!=null?cls(d):'muted')+'">'+
          (d!=null ? M(amtHtml(d)+' ')+'<span style="font-size:12px">'+sign(p)+'%</span>' : '계산 중…')+'</span>'+
      '</div></div>';
  }).join('');
}

// 현재가만 갱신 — /api/px는 ETF 시세 배치 한 번이라 종목 화면과 같은 주기로 돌려도 부담이 없다.
// iNAV는 그대로 두고 price만 바꾸므로, 현재가 기준으로 보고 있으면 값이 즉시 따라 움직인다.
async function pfPxTick(){
  if(!PF.length || PF_DOWN || PFBUSY) return;
  try {
    const d = await (await fetch('/api/px?codes='+encodeURIComponent(pfCodes().join(',')))).json();
    let any = false;
    PF.forEach(function(h){
      const v = d && d[h.code];
      // prev(직전 거래일 종가)는 여기서만 온다 — 상세 응답의 등락 기준은 시간외에 당일 종가로 바뀌어 섞으면 안 된다
      if(v && v.price > 0){ PFV[h.code] = Object.assign({}, PFV[h.code],
        { price: v.price, prev: v.prev, base: v.base, dayLabel: v.dayLabel, dayReg: v.dayReg }); any = true; }
    });
    if(any){ PFAT = new Date(); pfSaveCalc(); pfRender(); } // PFCAT은 그대로 — 현재가 갱신은 재계산이 아니다
  } catch(e){ /* 실패하면 다음 주기에 다시 */ }
}

async function pfCalc(){
  if(PFBUSY || PF_DOWN || !PF.length) return;
  PFBUSY = true;
  const btn = document.getElementById('pfrf');
  btn.disabled = true; // disabled인 동안만 CSS가 회전시킨다
  // 순차 조회 — 한꺼번에 던지면 ETF 하나가 구성종목 수백 개를 훑으므로 외부 API 부담이 크다.
  // 앞 종목이 채운 시세 캐시를 뒤 종목이 재사용하는 이점도 있다.
  // 순차로 둔다. 병렬로 바꿔 봤지만 종목마다 구성종목 시세를 각자 100건씩 동시에 던져
  // 커넥션 풀에서 밀려 오히려 3배 느렸다(실측 3종목: 순차 4.7초·100회 → 병렬 13.4초·263회).
  // in-flight 병합은 같은 키만 합치므로 서로 다른 종목의 조회는 합쳐지지 않는다.
  const stale = [];
  for(const code of pfCodes()){
    const h = PF.find(function(x){ return x.code === code; });
    if(!h) continue; // 계산 도중 지운 종목
    await (async function(h){
    try {
      // 종목 페이지가 갱신 주기 안에 받아 둔 게 있으면 그대로 쓴다 — 같은 응답을 두 번 받지 않는다
      const cached = dLoad(h.code);
      const fresh = cached && cached.d && Date.now() - cached.at < REUSE_MS;
      const d = fresh ? cached.d : await (await fetch('/api/inav?code='+encodeURIComponent(h.code))).json();
      if(d && d.inav != null) PFV[h.code] = Object.assign({}, PFV[h.code], { inav: d.inav, price: d.marketPrice }); // prev는 유지
      // 반대로 여기서 받은 응답도 남긴다 — 이 종목을 눌러 들어가면 다시 받지 않는다
      if(!fresh && d && d.inav != null) dSave(h.code, d);
      if(!pfBPinned && d && d.krSession) PFB = pfDefBasis(d.krSession); // 공휴일 교정
      if(d && d.etfName && d.etfName !== h.name){ // 운용사 개명 반영 — 같은 종목의 다른 계좌 행도 함께
        PF.forEach(function(x){ if(x.code === h.code) x.name = d.etfName; }); pfSet(PF);
      }
      if(!(d && d.inav != null)) stale.push(h.name); // 응답이 왔지만 계산이 안 된 경우도 낡은 값이다
    } catch(e){ stale.push(h.name); /* 한 종목 실패가 나머지 계산을 막지 않는다 */ }
    pfRender(); // 끝난 종목부터 화면에 채운다
    })(h);
  }
  pfMarkCalc(stale); // 못 받은 종목이 있으면 계산 시각을 밀지 않는다 — 낡은 값이 최신인 척하지 않게
  PFBUSY = false; btn.disabled = false;
  pfRender();
}

function pfOpen(i){
  if(PF_DOWN) return; // 불러오기 실패 상태에서는 편집을 막는다
  pfEditIdx = i;
  const h = i >= 0 ? PF[i] : null;
  pfPick = h ? {code: h.code, name: h.name} : null;
  document.getElementById('pfdlgh').textContent = h ? '보유 종목 수정' : '포트폴리오 추가';
  document.getElementById('pfok').textContent = h ? '저장' : '추가';
  document.getElementById('pfq').value = h ? h.name : '';
  document.getElementById('pfavg').value = h ? h.avg : '';
  document.getElementById('pfqty').value = h ? h.qty : '';
  // 새로 담을 때는 지금 보고 있는 계좌를 미리 채운다
  document.getElementById('pfacct').value = h ? (h.acct || '') : (pfAccts().length > 1 && PFACC ? PFACC : '');
  document.getElementById('pfacctl').innerHTML = pfAccts().filter(Boolean).map(function(a){
    return '<option value="'+esc(a)+'">';
  }).join('');
  document.getElementById('pferr').textContent = '';
  document.getElementById('pfsugg').style.display = 'none';
  pfdlg.showModal();
  (h ? document.getElementById('pfavg') : document.getElementById('pfq')).focus();
}
function pfSave(){
  const err = document.getElementById('pferr');
  const avg = parseFloat(document.getElementById('pfavg').value);
  const qty = parseFloat(document.getElementById('pfqty').value);
  if(!pfPick){ err.textContent = '종목을 검색해 목록에서 선택해 주세요.'; return false; }
  if(!(avg > 0)){ err.textContent = '평균단가를 0보다 큰 값으로 입력해 주세요.'; return false; }
  if(!(qty > 0)){ err.textContent = '보유수량을 0보다 큰 값으로 입력해 주세요.'; return false; }
  const acct = document.getElementById('pfacct').value.trim().slice(0, 20);
  const rec = {code: pfPick.code, name: pfPick.name, avg: avg, qty: qty};
  if(acct) rec.acct = acct;
  const l = PF.slice();
  if(pfEditIdx >= 0) l[pfEditIdx] = rec; else l.push(rec);
  pfSet(l);
  // 지금 보고 있는 계좌 밖으로 담았으면 전체로 돌려 방금 담은 행이 보이게 한다
  if(PFACC != null && acct !== PFACC) pfAcc(null);
  pfdlg.close();
  pfRender();
  pfCalc();
  return false; // 닫기는 위에서 했다 — form의 기본 동작은 막는다
}
function pfDel(i){
  const h = PF[i];
  if(!h || !confirm(h.name+(h.acct ? ' ('+h.acct+')' : '')+'을(를) 포트폴리오에서 삭제할까요?')) return;
  const l = PF.slice(); l.splice(i, 1); pfSet(l);
  pfRender();
}
function pfSearch(){
  const el = document.getElementById('pfsugg'), raw = document.getElementById('pfq').value.trim(), q = norm(raw);
  if(!q){ el.style.display = 'none'; return; }
  if(!ETFS.length){
    el.innerHTML = '<div class="muted" style="cursor:default">종목 목록을 불러오는 중…</div>';
    el.style.display = 'block'; return;
  }
  const list = ETFS.filter(function(x){ return norm(x.name).includes(q) || x.code.startsWith(raw); }).slice(0, 8);
  if(!list.length){
    el.innerHTML = '<div class="muted" style="cursor:default">검색 결과가 없습니다</div>';
    el.style.display = 'block'; return;
  }
  el.innerHTML = list.map(function(x){
    return '<div data-code="'+esc(x.code)+'" data-name="'+esc(x.name)+'">'+esc(x.name)+' <span class="muted">('+esc(x.code)+')</span></div>';
  }).join('');
  el.style.display = 'block';
  Array.prototype.forEach.call(el.querySelectorAll('div[data-code]'), function(d){
    d.onmousedown = function(e){ e.preventDefault(); pfChoose(d.dataset.code, d.dataset.name); };
  });
}
function pfChoose(code, name){
  pfPick = {code: code, name: name};
  document.getElementById('pfq').value = name;
  document.getElementById('pfsugg').style.display = 'none';
  document.getElementById('pferr').textContent = '';
  document.getElementById('pfavg').focus();
}
(function(){
  const $pfq = document.getElementById('pfq');
  $pfq.addEventListener('input', function(){ pfPick = null; pfSearch(); });
  $pfq.addEventListener('keydown', function(e){
    if(e.key === 'Enter'){ // 엔터로 폼이 먼저 submit되지 않게 첫 후보를 고른다
      const first = document.querySelector('#pfsugg div[data-code]');
      if(first){ e.preventDefault(); pfChoose(first.dataset.code, first.dataset.name); }
    } else if(e.key === 'Escape'){ document.getElementById('pfsugg').style.display = 'none'; e.stopPropagation(); }
  });
})();

if(HOME){
  showHome();
  document.getElementById('pfcard').style.display = '';
  pfRender();
  // 남겨 둔 계산이 PF_TTL(60초)보다 오래됐을 때만 다시 조회한다. 40초 전에 계산했다면 그 값을 그대로
  // 보여주고 20초 뒤에 갱신한다 — 홈에 올 때마다 전 종목을 다시 훑던 문제(앱에서 특히 두드러짐).
  // 별도 타이머를 관리하지 않고 30초마다 나이만 재는 방식이라 이중 발화가 없다.
  function pfTick(){
    if(!(BG_OK || !document.hidden)) return; // 안 보이는 탭에서는 건너뛴다
    if(!PFCAT || Date.now() - +PFCAT >= PF_TTL) pfCalc();
  }
  pfLoad().then(function(){ pfRender(); pfTick(); pfPxTick(); }); // 서버 저장이면 목록을 받아온 뒤 판단
  setInterval(pfTick, 30e3);
  // 현재가는 ETF 자체 시세만 있으면 되므로(구성종목을 훑지 않는다) 종목 화면과 같은 주기로 돌린다.
  // iNAV 전체 재계산은 위 pfTick이 PF_TTL 주기로 맡는다.
  pxTimer = setInterval(pxTickVisible, MKT_MS);
}
else {
  renderRecent();
  // 남겨 둔 응답이 있으면 먼저 그려서 빈 화면을 없앤다(주기가 지났으면 그 뒤에 새로 받는다)
  const last = dLoad(CODE);
  if(last && last.d){ D = last.d; render(); }
  refreshIfStale();
  if(BG_OK || !document.hidden) startLoop();
}
// 한국투자증권 키가 있으면 갱신 주기를 당긴다(설정 창을 열지 않아도)
kisInfo();
</script></body></html>`;

const handler = async (req, res) => {
  const u = new URL(req.url, 'http://x');

  if (u.pathname === '/favicon.svg') {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
    return res.end(FAVICON);
  }

  if (u.pathname === '/api/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(stats, null, 1));
  }
  if (u.pathname === '/api/etfs') {
    try {
      const list = await etfList();
      send(req, res, JSON.stringify(list), JSON_T);
    } catch (e) {
      console.error('/api/etfs 실패:', e.message);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  if (u.pathname === '/api/chart') {
    try {
      send(req, res, JSON.stringify(await chartBars(u.searchParams.get('id') || '', u.searchParams.get('r') || '')), JSON_T);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  if (u.pathname === '/api/market') {
    try {
      send(req, res, JSON.stringify(await marketQuotes()), JSON_T);
    } catch (e) {
      console.error('/api/market 실패:', e.message);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  if (u.pathname === '/api/pdfinfo') {
    // 하루 한 번만 받아도 되는 자료(구성종목 PDF·차단 기록)의 상태와 수동 초기화
    const only = codesParam(u.searchParams.get('codes'));
    if (u.searchParams.get('clear') === '1') {
      // 지우는 요청은 POST만 받고 출처를 확인한다 — GET이면 다른 사이트가 <img src>로도 캐시를 비울 수
      // 있고(브라우저가 쿠키를 실어 보낸다), 공개 서버에서는 로그인한 세션이 그대로 쓰인다
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'POST' });
        res.end(JSON.stringify({ error: 'POST로 요청해 주세요' }));
        return;
      }
      const org = req.headers.origin;
      if (org && org !== 'null' && new URL(org).host !== req.headers.host) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '다른 출처의 요청입니다' }));
        return;
      }
      send(req, res, JSON.stringify(pdfClear(only)), JSON_T);
      return;
    }
    send(req, res, JSON.stringify(pdfStatus(only)), JSON_T);
    return;
  }
  if (u.pathname === '/api/kis') {
    // 키를 바꾸거나 지우는 요청은 POST + 같은 출처만 — 다른 사이트가 사용자 키를 바꿔 넣지 못하게
    if (req.method === 'POST') {
      const org = req.headers.origin;
      if (org && org !== 'null' && new URL(org).host !== req.headers.host) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '다른 출처의 요청입니다' }));
        return;
      }
      try {
        if (u.searchParams.get('clear') === '1') return send(req, res, JSON.stringify(kisClear()), JSON_T);
        let raw = '';
        for await (const ch of req) { raw += ch; if (raw.length > 4096) throw new Error('요청이 너무 큽니다'); }
        send(req, res, JSON.stringify(await kisSetKeys(JSON.parse(raw || '{}'))), JSON_T);
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }
    send(req, res, JSON.stringify(kisStatus()), JSON_T);
    return;
  }
  if (u.pathname === '/api/px') {
    try {
      send(req, res, JSON.stringify(await pxOf(codesParam(u.searchParams.get('codes')).slice(0, 30))), JSON_T);
    } catch (e) {
      console.error('/api/px 실패:', e.message);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  if (u.pathname === '/api/inav') {
    try {
      const before = stats.calls;
      const code = u.searchParams.get('code') || DEFAULT_CODE;
      let data = await computeINav(code);
      // 공식값만 쓰는 상품(레버리지·채권형)은 원래 inav가 있다 — 여기서 null이면 계산이 깨진 것이다
      if (data && data.inav == null && dropBadPdf(code)) data = await computeINav(code);
      const body = JSON.stringify(data);
      stats.reqs++; stats.bytesOut += body.length;
      stats.lastReqCalls = stats.calls - before; // 이번 요청이 유발한 외부 호출 수
      send(req, res, body, JSON_T);
    } catch (e) {
      // 세션 0(숨김 실행)에선 이 로그가 문제를 알 수 있는 유일한 창구다
      console.error('/api/inav 실패:', u.searchParams.get('code') || DEFAULT_CODE, '-', e.message);
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  send(req, res, HTML, HTML_T);
};

// 안드로이드에서는 HTTP 서버가 없다 — 페이지가 이 함수들을 직접 부른다(에셋 index.html의 fetch shim).
if (!NODE) {
  // 브리지가 실제로 부르는 것만 내놓는다 — 라우트 로직은 위의 공용 함수에 있다
  globalThis.ENGINE = { computeINav, etfList, marketQuotes, chartBars, stats, codesParam, pdfClear, pdfStatus, pxOf,
    kisStatus, kisSetKeys, kisClear, DEFAULT_CODE };
} else {

// async 핸들러가 던지면 unhandled rejection으로 프로세스가 죽는다 — 요청 하나로 서비스가 내려간다.
// 라우트별 try/catch와 별개로 마지막 그물을 둔다(잘못된 request-target, 소켓 조기 종료 등).
const server = http.createServer((req, res) => {
  handler(req, res).catch(e => {
    console.error('요청 처리 실패:', req.method, req.url, e.message);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    if (!res.writableEnded) res.end('서버 오류');
  });
});

// test.js·auth.js가 require해서 쓸 수 있게 직접 실행일 때만 포트를 연다
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`http://localhost:${PORT}`);
    // manage.ps1이 '우리 서버'만 골라 죽일 수 있게 PID를 남긴다 (포트 점유자를 무작정 죽이지 않기 위해)
    try { fs.writeFileSync(__dirname + '/server.pid', String(process.pid)); } catch (e) {}
  });
}
module.exports = { APP_VERSION, vtStatus, chartBars, nightMerge, nightRecord, aggBars, nvTime, nvBar, gapHistAt, gapBarAt, gapCombine, nqGapRatio, vtPush, vtHistAt, vtPick, vtQuote, kisKrDays, kisIndexAsNaver, kisEtfAsIg, idxFutCode, kisBody, kisStatus, kisSetKeys, kisClear, kisKrQuotes, kisUsDay, kisEtfPrevNav, kisTop30Pdf, futCodeOf, kisLastPx, keepOnLoad, bizStep, navTargetD, dig8, codesParam, pdfClear, pdfStatus, pxOf, server, handler, PORT, HTML, cached, cache, pdfCached, notePdfKey, pdfKeysOf, dropBadPdf, krSession, quoteSession, omOffHours, resolveTicker, idxSettled, fxMarketOpen, spotFirst, KR_PREOPEN, dayRef, marketPx, navIdxChg, pdfTtl, pdfTtlFor, pdfStdDt, pdfRetryTime, PDF_MARKS, notePdfSet, noteKrStatus, todayYmd, resolveNavRef, nearestFxDate, parseMinClose, needRegFix, parseKrDays, loadKrDays, isKrBiz, calClosedToday, SECTIGO_OV_CA };

}

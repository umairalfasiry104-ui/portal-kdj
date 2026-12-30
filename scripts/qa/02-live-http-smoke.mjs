import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const DEFAULT_BASE_URL = 'https://pendaftaran.kuliahdijordan.com';
const UUID_FIXTURE = '00000000-0000-4000-8000-000000000001';

function parseOptions(argv) {
    const options = { baseUrl: DEFAULT_BASE_URL };
    for (let index = 0; index < argv.length; index += 1) {
        const value = argv[index];
        if (value.startsWith('--base-url=')) options.baseUrl = value.slice('--base-url='.length);
        else if (value === '--base-url' && argv[index + 1]) options.baseUrl = argv[++index];
    }
    return options;
}

function walkRoutes(directory) {
    if (!fs.existsSync(directory)) return [];
    const results = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) results.push(...walkRoutes(fullPath));
        else if (entry.name === 'route.js' || entry.name === 'route.jsx' || entry.name === 'route.mjs') results.push(fullPath);
    }
    return results;
}

function escapeSegment(segment) {
    const reserved = '.^$|?*+()[]{}\\';
    return segment.split('').map((character) => reserved.includes(character) ? '\\' + character : character).join('');
}

function routePattern(routeFile) {
    const relative = path.relative(path.join(ROOT, 'app', 'api'), path.dirname(routeFile)).split(path.sep).join('/');
    const segments = relative === '.' ? [] : relative.split('/');
    const pattern = segments.map((segment) => {
        if (/^\[\.\.\..+\]$/.test(segment)) return '.+';
        if (/^\[\[?\.\.\..+\]?\]$/.test(segment)) return '.*';
        if (/^\[.+\]$/.test(segment)) return '[^/]+';
        return escapeSegment(segment);
    });
    return new RegExp('^/api/' + pattern.join('/') + '/?$');
}

function routeMethods(routeFile) {
    const source = fs.readFileSync(routeFile, 'utf8');
    const methods = new Set();
    const matcher = /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|export\s+const\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g;
    let match;
    while ((match = matcher.exec(source))) methods.add(match[1] || match[2]);
    return methods;
}

function findRoute(apiRoutes, pathname, method) {
    for (const routeFile of apiRoutes) {
        if (!routePattern(routeFile).test(pathname)) continue;
        const methods = routeMethods(routeFile);
        if (methods.has(method)) return { route_file: path.relative(ROOT, routeFile).split(path.sep).join('/'), method_available: true };
        return { route_file: path.relative(ROOT, routeFile).split(path.sep).join('/'), method_available: false };
    }
    return null;
}

function pageExists(pathname) {
    if (pathname === '/') return ['page.js', 'page.jsx', 'page.tsx'].some((name) => fs.existsSync(path.join(ROOT, 'app', name)));
    const relative = pathname.replace(/^\/+|\/+$/g, '');
    return ['page.js', 'page.jsx', 'page.tsx'].some((name) => fs.existsSync(path.join(ROOT, 'app', relative, name)));
}

async function readBodyBounded(response, maxBytes = 65536) {
    if (!response.body) return { text: '', bytes: 0, truncated: false };
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    let truncated = false;
    try {
        while (bytes < maxBytes) {
            const part = await reader.read();
            if (part.done) break;
            const chunk = part.value;
            const remaining = maxBytes - bytes;
            if (chunk.byteLength > remaining) {
                chunks.push(chunk.slice(0, remaining));
                bytes += remaining;
                truncated = true;
                break;
            }
            chunks.push(chunk);
            bytes += chunk.byteLength;
        }
        if (truncated) await reader.cancel().catch(() => {});
    } finally {
        reader.releaseLock();
    }
    const combined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return { text: new TextDecoder().decode(combined), bytes, truncated };
}

async function requestCase(baseUrl, testCase) {
    const url = new URL(testCase.path, baseUrl);
    const started = performance.now();
    try {
        const response = await fetch(url, {
            method: testCase.method,
            headers: { Accept: 'application/json,text/html;q=0.9,*/*;q=0.8' },
            redirect: 'manual',
            signal: AbortSignal.timeout(10000)
        });
        const body = await readBodyBounded(response);
        const elapsed = Math.round((performance.now() - started) * 10) / 10;
        const contentType = response.headers.get('content-type') || '';
        const vercelId = response.headers.get('x-vercel-id') || null;
        let pass = false;
        let reason = '';
        if (testCase.expected === 'public-html') {
            const title = (body.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
            const visibleText = body.text
                .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
                .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
                .replace(/<[^>]+>/g, ' ');
            const looksLikeError = /404|not found|application error|internal server error/i.test(title)
                || /application error|internal server error|this page couldn't load|this page could not be found/i.test(visibleText.slice(0, 20000));
            pass = response.status === 200 && /text\/html/i.test(contentType) && !looksLikeError;
            reason = pass ? 'HTTP 200 HTML, no known error document.' : 'Expected HTTP 200 HTML without a framework error page.';
        } else if (testCase.expected === 'public-json') {
            let validJson = false;
            try { JSON.parse(body.text); validJson = true; } catch {}
            pass = response.status === 200 && /application\/json/i.test(contentType) && validJson;
            reason = pass ? 'HTTP 200 JSON.' : 'Expected HTTP 200 application/json with valid JSON.';
        } else {
            pass = response.status === 401 || response.status === 403;
            reason = pass ? 'Unauthenticated request denied.' : 'Expected 401 or 403 without a session; received ' + response.status + '.';
        }
        return {
            id: testCase.id,
            method: testCase.method,
            path: testCase.path,
            classification: testCase.expected,
            status: pass ? 'PASS' : 'FAIL',
            http_status: response.status,
            latency_ms: elapsed,
            content_type: contentType,
            x_vercel_id: vercelId,
            body_bytes_read: body.bytes,
            body_truncated: body.truncated,
            reason
        };
    } catch (error) {
        return {
            id: testCase.id,
            method: testCase.method,
            path: testCase.path,
            classification: testCase.expected,
            status: 'FAIL',
            latency_ms: Math.round((performance.now() - started) * 10) / 10,
            error: error.name === 'TimeoutError' || error.name === 'AbortError' ? 'Request timed out at 10 seconds.' : String(error.message).slice(0, 240)
        };
    }
}

export async function runLiveHttpSmoke(options = {}) {
    const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
    let parsedBase;
    try {
        parsedBase = new URL(baseUrl);
        if (!['http:', 'https:'].includes(parsedBase.protocol)) throw new Error('Unsupported protocol');
    } catch {
        return { id: 'live-http-smoke', status: 'FAIL', base_url: baseUrl, error: 'Invalid --base-url. Use an absolute http(s) URL.' };
    }

    const pageCases = [
        { id: 'home', method: 'GET', path: '/', expected: 'public-html' },
        { id: 'admin', method: 'GET', path: '/admin', expected: 'public-html' },
        { id: 'admin-archive', method: 'GET', path: '/admin/arsip', expected: 'public-html' }
    ];
    const protectedCases = [
        { id: 'applicant-submit', method: 'POST', path: '/api/pendaftar', expected: 'private' },
        { id: 'document-upload', method: 'POST', path: '/api/upload-dokumen', expected: 'private' },
        { id: 'financial-documents', method: 'GET', path: '/api/financial-documents', expected: 'private' },
        { id: 'departure-payments-read', method: 'GET', path: '/api/departure-payments', expected: 'private' },
        { id: 'departure-payments-write', method: 'POST', path: '/api/departure-payments', expected: 'private' },
        { id: 'applicant-refunds', method: 'GET', path: '/api/refunds', expected: 'private' },
        { id: 'admin-referral-codes', method: 'GET', path: '/api/admin/referral-codes', expected: 'private' },
        { id: 'admin-lead-retention', method: 'GET', path: '/api/admin/lead-retention', expected: 'private' },
        { id: 'admin-financial-prerender', method: 'GET', path: '/api/admin/financial-documents/prerender', expected: 'private' },
        { id: 'admin-financial-dispatch-email', method: 'GET', path: '/api/admin/financial-documents/dispatch-email', expected: 'private' },
        { id: 'admin-departure-batches', method: 'GET', path: '/api/admin/departure-batches', expected: 'private' },
        { id: 'admin-departure-packages', method: 'GET', path: '/api/admin/departure-packages', expected: 'private' },
        { id: 'admin-manual-delete-preview', method: 'GET', path: '/api/admin/pendaftar/' + UUID_FIXTURE + '/manual-delete', expected: 'private' },
        { id: 'admin-archive', method: 'POST', path: '/api/admin/pendaftar/' + UUID_FIXTURE + '/archive', expected: 'private' },
        { id: 'admin-delete-empty-preview', method: 'GET', path: '/api/admin/pendaftar/' + UUID_FIXTURE + '/delete-empty', expected: 'private' }
    ];

    const availablePages = pageCases.filter((item) => pageExists(item.path));
    const skippedPages = pageCases.filter((item) => !pageExists(item.path)).map((item) => ({
        id: item.id, method: item.method, path: item.path, status: 'SKIPPED', reason: 'Page route tidak ditemukan di app/ pada repo ini.'
    }));
    const routeFiles = walkRoutes(path.join(ROOT, 'app', 'api'));
    const healthCase = { id: 'health', method: 'GET', path: '/api/health', expected: 'public-json' };
    const healthMatch = findRoute(routeFiles, healthCase.path, healthCase.method);
    const availableHealth = healthMatch?.method_available ? { ...healthCase, route_file: healthMatch.route_file } : null;
    const skippedHealth = availableHealth ? [] : [{
        id: healthCase.id, method: healthCase.method, path: healthCase.path, status: 'SKIPPED',
        reason: healthMatch ? 'Route tersedia tetapi handler GET tidak diekspor.' : 'Route exact tidak ditemukan di repo.'
    }];
    const availablePrivate = [];
    const skippedPrivate = [];
    for (const item of protectedCases) {
        const match = findRoute(routeFiles, item.path, item.method);
        if (match?.method_available) availablePrivate.push({ ...item, route_file: match.route_file });
        else skippedPrivate.push({
            id: item.id, method: item.method, path: item.path, status: 'SKIPPED',
            reason: match ? 'Route tersedia tetapi handler method ' + item.method + ' tidak diekspor.' : 'Route exact tidak ditemukan di repo; dilewati untuk menghindari 404 palsu.',
            route_file: match?.route_file || null
        });
    }

    const results = [];
    for (const item of availablePages) results.push(await requestCase(parsedBase.toString(), item));
    if (availableHealth) results.push(await requestCase(parsedBase.toString(), availableHealth));
    for (const item of availablePrivate) results.push(await requestCase(parsedBase.toString(), item));
    const failures = results.filter((item) => item.status === 'FAIL');
    return {
        id: 'live-http-smoke',
        status: failures.length ? 'FAIL' : 'PASS',
        base_url: parsedBase.origin,
        timeout_ms_per_request: 10000,
        checks_executed: results.length,
        checks_skipped: skippedPages.length + skippedHealth.length + skippedPrivate.length,
        results,
        skipped: [...skippedPages, ...skippedHealth, ...skippedPrivate]
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    runLiveHttpSmoke(parseOptions(process.argv.slice(2)))
        .then((result) => {
            process.stdout.write(JSON.stringify(result, null, 2) + '\n');
            if (result.status === 'FAIL') process.exitCode = 1;
        })
        .catch((error) => {
            process.stdout.write(JSON.stringify({ id: 'live-http-smoke', status: 'FAIL', error: String(error.message) }, null, 2) + '\n');
            process.exitCode = 1;
        });
}

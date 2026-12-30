import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { ESLint } = require('eslint');
const globals = require('globals');
const ROOT = process.cwd();

function walk(directory, extensions) {
    if (!fs.existsSync(directory)) return [];
    const found = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) found.push(...walk(fullPath, extensions));
        else if (extensions.has(path.extname(entry.name).toLowerCase())) found.push(fullPath);
    }
    return found;
}

function relative(file) {
    return path.relative(ROOT, file).split(path.sep).join('/');
}

function collectNoUndefFiles() {
    return [
        ...walk(path.join(ROOT, 'app'), new Set(['.js', '.jsx'])),
        ...walk(path.join(ROOT, 'components'), new Set(['.js', '.jsx'])),
        ...walk(path.join(ROOT, 'lib'), new Set(['.js', '.mjs']))
    ].sort();
}

function collectEncodingFiles() {
    const roots = ['app', 'components', 'lib', 'scripts/qa', 'docs/operations'];
    const extensions = new Set(['.js', '.jsx', '.mjs', '.md', '.json']);
    const files = roots.flatMap((root) => walk(path.join(ROOT, root), extensions));
    const packageJson = path.join(ROOT, 'package.json');
    if (fs.existsSync(packageJson)) files.push(packageJson);
    return [...new Set(files)].sort();
}

async function checkNoUndef() {
    const files = collectNoUndefFiles();
    const eslint = new ESLint({
        overrideConfigFile: true,
        overrideConfig: [{
            files: ['**/*.{js,jsx,mjs}'],
            languageOptions: {
                ecmaVersion: 'latest',
                sourceType: 'module',
                parserOptions: { ecmaFeatures: { jsx: true } },
                globals: { ...globals.browser, ...globals.node }
            },
            rules: { 'no-undef': 'error' }
        }]
    });
    const results = await eslint.lintFiles(files);
    const diagnostics = [];
    for (const result of results) {
        for (const message of result.messages) {
            if (message.ruleId !== 'no-undef' || message.severity !== 2) continue;
            const variable = (message.message.match(/'([^']+)' is not defined/) || [])[1] || 'unknown';
            diagnostics.push({
                file: relative(result.filePath),
                line: message.line || null,
                column: message.column || null,
                variable,
                message: message.message
            });
        }
    }
    diagnostics.sort((a, b) => a.file.localeCompare(b.file) || (a.line || 0) - (b.line || 0));
    return {
        status: diagnostics.length ? 'FAIL' : 'PASS',
        files_scanned: files.length,
        error_count: diagnostics.length,
        diagnostics
    };
}

function checkEncoding() {
    const files = collectEncodingFiles();
    const totals = { files_scanned: files.length, invalid_utf8: 0, bom: 0, crlf: 0, mojibake: 0 };
    const examples = [];
    const mojibakeMarkers = [
        String.fromCodePoint(0x00c3),
        String.fromCodePoint(0x00c2),
        String.fromCodePoint(0x00e2, 0x20ac),
        String.fromCodePoint(0x00f0, 0x0178),
        String.fromCodePoint(0x00ef, 0x00bf, 0x00bd),
        String.fromCodePoint(0xfffd)
    ];
    for (const file of files) {
        const bytes = fs.readFileSync(file);
        const name = relative(file);
        if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
            totals.bom += 1;
            examples.push({ file: name, issue: 'UTF-8 BOM' });
        }
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
            totals.invalid_utf8 += 1;
            examples.push({ file: name, issue: 'Invalid UTF-8' });
            continue;
        }
        if (text.includes('\r\n')) {
            totals.crlf += 1;
            examples.push({ file: name, issue: 'CRLF line endings' });
        }
        if (mojibakeMarkers.some((marker) => text.includes(marker))) {
            totals.mojibake += 1;
            examples.push({ file: name, issue: 'Mojibake marker' });
        }
    }
    const failed = totals.invalid_utf8 + totals.bom + totals.crlf + totals.mojibake > 0;
    return { status: failed ? 'FAIL' : 'PASS', ...totals, examples: examples.slice(0, 100) };
}

function checkApiRuntimeExports() {
    const files = walk(path.join(ROOT, 'app', 'api'), new Set(['.js', '.jsx', '.mjs']));
    const findings = [];
    for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        const matcher = /\bexport\s+const\s+runtime\b/g;
        let match;
        while ((match = matcher.exec(source))) {
            const line = source.slice(0, match.index).split(/\r?\n/).length;
            findings.push({ file: relative(file), line });
        }
    }
    return { status: findings.length ? 'FAIL' : 'PASS', count: findings.length, findings };
}

function checkIjazahPolicyText() {
    const files = [
        ...walk(path.join(ROOT, 'app'), new Set(['.js', '.jsx', '.mjs'])),
        ...walk(path.join(ROOT, 'components'), new Set(['.js', '.jsx', '.mjs']))
    ];
    const findings = [];
    for (const file of files) {
        const lines = fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').split('\n');
        for (let index = 0; index < lines.length; index += 1) {
            if (/SKL\s+tidak\s+diterima/i.test(lines[index])) {
                findings.push({ file: relative(file), line: index + 1, issue: 'Legacy SKL rejection text' });
            }
            if (/alert\s*\(/i.test(lines[index])) {
                const context = lines.slice(Math.max(0, index - 2), Math.min(lines.length, index + 3)).join(' ');
                if (/ijazah|SKL/i.test(context)) {
                    findings.push({ file: relative(file), line: index + 1, issue: 'Ijazah/SKL alert() statement' });
                }
            }
        }
    }
    return { status: findings.length ? 'FAIL' : 'PASS', count: findings.length, findings };
}

function runCommand(command, logFd) {
    const result = spawnSync(command, {
        cwd: ROOT,
        shell: true,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', logFd, logFd]
    });
    return {
        command,
        status: result.status === 0 ? 'PASS' : 'FAIL',
        exit_code: result.status,
        signal: result.signal || null,
        error: result.error ? String(result.error.message) : null
    };
}

function runFullChecks() {
    const logPath = path.join(process.env.TEMP || os.tmpdir(), 'kdj_qa_static.log');
    const fd = fs.openSync(logPath, 'w');
    const commands = ['npm test', 'npm run lint', 'npm run build', 'git diff --check'];
    const results = [];
    try {
        for (const command of commands) {
            const result = runCommand(command, fd);
            results.push(result);
        }
    } finally {
        fs.closeSync(fd);
    }
    return {
        status: results.every((item) => item.status === 'PASS') ? 'PASS' : 'FAIL',
        log_path: logPath,
        commands: results
    };
}

export async function runStaticAndSafety(options = {}) {
    const noUndef = await checkNoUndef();
    const encoding = checkEncoding();
    const apiRuntime = checkApiRuntimeExports();
    const ijazahPolicy = checkIjazahPolicyText();
    const full = options.full ? runFullChecks() : { status: 'SKIPPED', reason: 'Gunakan --full untuk npm test, lint, build, dan git diff --check.' };
    const checks = [
        { id: 'no-undef', ...noUndef },
        { id: 'encoding', ...encoding },
        { id: 'app-api-runtime-export', ...apiRuntime },
        { id: 'ijazah-policy-text', ...ijazahPolicy },
        { id: 'full-local-suite', ...full }
    ];
    const required = checks.filter((item) => item.status === 'FAIL');
    return {
        id: 'static-and-safety',
        status: required.length ? 'FAIL' : 'PASS',
        generated_at: new Date().toISOString(),
        checks,
        summary: {
            js_files_checked: noUndef.files_scanned,
            no_undef_errors: noUndef.error_count,
            encoding_files_checked: encoding.files_scanned,
            encoding_issues: encoding.invalid_utf8 + encoding.bom + encoding.crlf + encoding.mojibake
        }
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    runStaticAndSafety({ full: process.argv.includes('--full') })
        .then((result) => {
            process.stdout.write(JSON.stringify(result, null, 2) + '\n');
            if (result.status === 'FAIL') process.exitCode = 1;
        })
        .catch((error) => {
            process.stdout.write(JSON.stringify({ id: 'static-and-safety', status: 'FAIL', error: String(error.message) }, null, 2) + '\n');
            process.exitCode = 1;
        });
}

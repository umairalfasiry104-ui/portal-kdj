import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { runStaticAndSafety } from './01-static-and-safety.mjs';
import { runLiveHttpSmoke } from './02-live-http-smoke.mjs';
import { runBrowserSmoke } from './03-browser-smoke.mjs';
import { runUatChecklistData } from './04-uat-checklist-data.mjs';

const DEFAULT_BASE_URL = 'https://pendaftaran.kuliahdijordan.com';

function parseArgs(argv) {
    const options = {
        mode: 'quick',
        baseUrl: DEFAULT_BASE_URL,
        snapshotPath: null,
        outDir: path.join(os.tmpdir(), 'kdj-qa-reports')
    };
    for (let i = 0; i < argv.length; i += 1) {
        const value = argv[i];
        if (value.startsWith('--mode=')) options.mode = value.slice(7);
        else if (value === '--mode' && argv[i + 1]) options.mode = argv[++i];
        else if (value.startsWith('--base-url=')) options.baseUrl = value.slice(11);
        else if (value === '--base-url' && argv[i + 1]) options.baseUrl = argv[++i];
        else if (value.startsWith('--db-snapshot=')) options.snapshotPath = value.slice(14);
        else if (value === '--db-snapshot' && argv[i + 1]) options.snapshotPath = argv[++i];
        else if (value.startsWith('--out-dir=')) options.outDir = value.slice(10);
        else if (value === '--out-dir' && argv[i + 1]) options.outDir = argv[++i];
    }
    return options;
}

function summarize(result) {
    if (result.id === 'static-and-safety') {
        const scan = result.checks.find((item) => item.id === 'no-undef');
        return String(scan?.error_count ?? 0) + ' no-undef errors; ' + String(result.summary.encoding_issues) + ' encoding issues';
    }
    if (result.id === 'live-http-smoke') {
        const failed = result.results.filter((item) => item.status === 'FAIL').length;
        return result.checks_executed + ' executed; ' + result.checks_skipped + ' skipped; ' + failed + ' failed';
    }
    if (result.id === 'browser-smoke') return result.reason || String(result.results?.length || 0) + ' page/viewport checks';
    if (result.id === 'uat-checklist-data') {
        const readiness = result.readiness || {};
        return String(readiness.blockers?.length || 0) + ' data blockers; ' + String(readiness.warnings?.length || 0) + ' warnings';
    }
    return result.status;
}

function makeMarkdown(report, reportPaths) {
    const lines = [
        '# Portal KDJ QA Report',
        '',
        '- Generated: ' + report.generated_at,
        '- Mode: ' + report.mode,
        '- Base URL: ' + report.base_url,
        '- Decision: **' + report.decision + '**',
        '- Overall status: **' + report.status + '**',
        '',
        '## Summary',
        '',
        '| Check | Status | Detail |',
        '|---|---|---|'
    ];
    for (const item of report.results) lines.push('| ' + item.id + ' | ' + item.status + ' | ' + summarize(item) + ' |');
    lines.push('', '## Data readiness', '', '| Area | Status | Observed | Expected |', '|---|---|---|---|');
    for (const row of report.data_readiness.rows || []) {
        lines.push('| ' + row.label + ' | ' + row.status + ' | ' + String(row.observed).replace(/\|/g, '/') + ' | ' + row.expected + ' |');
    }
    lines.push('', '## Blockers', '');
    const blockers = report.data_readiness.blockers || [];
    if (blockers.length) {
        for (const row of blockers) lines.push('- **' + row.label + '**: ' + row.observed + '. Expected: ' + row.expected);
    } else {
        lines.push('Tidak ada blocker dari snapshot agregat yang tersedia.');
    }
    lines.push('', '## Artefacts', '', '- JSON: ' + reportPaths.json, '- Markdown: ' + reportPaths.markdown, '- UAT: ' + reportPaths.checklist, '');
    lines.push('Runner memakai request tanpa sesi, tidak mengirim payload POST privat, tidak menjalankan mutasi Production, tidak dispatch email, dan tidak mengunggah Storage object.', '');
    return lines.join('\n') + '\n';
}

export async function runFullQa(options = {}) {
    const mode = options.mode || 'quick';
    if (!['quick', 'full'].includes(mode)) throw new Error('Mode harus quick atau full.');
    const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
    const outDir = path.resolve(options.outDir || path.join(os.tmpdir(), 'kdj-qa-reports'));
    fs.mkdirSync(outDir, { recursive: true });

    const results = [];
    results.push(await runStaticAndSafety({ full: mode === 'full' }));
    results.push(await runLiveHttpSmoke({ baseUrl }));
    results.push(await runBrowserSmoke({ baseUrl }));
    const checklistPath = path.join(outDir, 'UAT_CHECKLIST_A_TO_Z.md');
    results.push(await runUatChecklistData({
        snapshotPath: options.snapshotPath || undefined,
        outputPath: checklistPath
    }));

    const uat = results.at(-1);
    const readiness = uat.readiness || { status: 'SKIPPED', rows: [], blockers: [], warnings: [] };
    const anyFail = results.some((item) => item.status === 'FAIL');
    const anyWarn = results.some((item) => item.status === 'WARN');
    const decision = anyFail || (readiness.blockers || []).length ? 'NO-GO' : 'GO';
    const overallStatus = anyFail ? 'FAIL' : (anyWarn ? 'WARN' : 'PASS');
    const report = {
        id: 'kdj-full-qa',
        generated_at: new Date().toISOString(),
        mode,
        base_url: baseUrl,
        database_snapshot_path: options.snapshotPath || null,
        decision,
        status: overallStatus,
        results,
        data_readiness: readiness,
        safety: {
            production_database_mutations: 0,
            applicant_or_admin_writes: 0,
            email_dispatches: 0,
            storage_uploads: 0,
            credentials_loaded: false,
            pii_in_report: false
        }
    };
    const stamp = report.generated_at.replace(/[:.]/g, '-');
    const reportPaths = {
        json: path.join(outDir, 'qa-report-' + stamp + '.json'),
        markdown: path.join(outDir, 'qa-report-' + stamp + '.md'),
        checklist: checklistPath
    };
    fs.writeFileSync(reportPaths.json, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8' });
    fs.writeFileSync(reportPaths.markdown, makeMarkdown(report, reportPaths), { encoding: 'utf8' });
    return { ...report, report_files: reportPaths };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    runFullQa(parseArgs(process.argv.slice(2)))
        .then((report) => {
            process.stdout.write('CHECK                         STATUS    DETAIL\n');
            process.stdout.write('---------------------------------------------------------------\n');
            for (const item of report.results) {
                process.stdout.write(item.id.padEnd(30) + item.status.padEnd(10) + summarize(item) + '\n');
            }
            process.stdout.write('\nDECISION: ' + report.decision + '\n');
            process.stdout.write('JSON: ' + report.report_files.json + '\n');
            process.stdout.write('MARKDOWN: ' + report.report_files.markdown + '\n');
            process.stdout.write('UAT: ' + report.report_files.checklist + '\n');
            if (report.decision === 'NO-GO') process.exitCode = 1;
        })
        .catch((error) => {
            process.stdout.write('QA runner failed: ' + String(error.message) + '\n');
            process.exitCode = 1;
        });
}

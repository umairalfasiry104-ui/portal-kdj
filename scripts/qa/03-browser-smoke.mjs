import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const DEFAULT_BASE_URL = 'https://pendaftaran.kuliahdijordan.com';

function parseOptions(argv) {
    const options = { baseUrl: DEFAULT_BASE_URL };
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index].startsWith('--base-url=')) options.baseUrl = argv[index].slice('--base-url='.length);
        else if (argv[index] === '--base-url' && argv[index + 1]) options.baseUrl = argv[++index];
    }
    return options;
}

function locatePlaywright() {
    for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
        try {
            const loaded = require(name);
            if (loaded?.chromium) return { name, chromium: loaded.chromium };
        } catch {}
    }
    return null;
}

export async function runBrowserSmoke(options = {}) {
    const baseUrl = options.baseUrl || DEFAULT_BASE_URL;
    const detected = locatePlaywright();
    if (!detected) {
        return {
            id: 'browser-smoke',
            status: 'SKIPPED',
            reason: 'Playwright tidak ditemukan pada node_modules; tidak ada dependency atau browser yang dipasang.',
            instruction: 'Sediakan Playwright dan Chromium pada environment QA terpisah, lalu jalankan kembali npm run qa:browser.'
        };
    }
    const executable = detected.chromium.executablePath();
    if (!executable || !fs.existsSync(executable)) {
        return {
            id: 'browser-smoke',
            status: 'SKIPPED',
            playwright_package: detected.name,
            reason: 'Paket Playwright terdeteksi tetapi Chromium executable tidak tersedia.',
            instruction: 'Sediakan browser Chromium yang cocok secara terkelola di environment QA; runner tidak melakukan instalasi otomatis.'
        };
    }

    let browser;
    try {
        browser = await detected.chromium.launch({ headless: true });
    } catch (error) {
        return {
            id: 'browser-smoke',
            status: 'SKIPPED',
            playwright_package: detected.name,
            reason: 'Chromium tidak dapat diluncurkan pada environment ini: ' + String(error.message).slice(0, 240)
        };
    }

    const pages = ['/', '/admin', '/admin/arsip'];
    const viewports = [
        { name: 'desktop', width: 1440, height: 900 },
        { name: 'mobile', width: 390, height: 844 }
    ];
    const findings = [];
    const navigationResults = [];
    try {
        for (const viewport of viewports) {
            for (const route of pages) {
                const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
                const pageErrors = [];
                const consoleErrors = [];
                const serverErrors = [];
                page.on('pageerror', (error) => pageErrors.push(String(error.message).slice(0, 240)));
                page.on('console', (message) => {
                    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 240));
                });
                page.on('response', (response) => {
                    if (response.status() >= 500) serverErrors.push({ status: response.status(), resource_type: response.request().resourceType() });
                });
                let navigationStatus = null;
                let navigationError = null;
                try {
                    const response = await page.goto(new URL(route, baseUrl).toString(), { waitUntil: 'domcontentloaded', timeout: 20000 });
                    navigationStatus = response ? response.status() : null;
                } catch (error) {
                    navigationError = String(error.message).slice(0, 240);
                }
                const item = {
                    viewport: viewport.name,
                    route,
                    navigation_status: navigationStatus,
                    navigation_error: navigationError,
                    page_errors: pageErrors,
                    console_errors: consoleErrors,
                    server_errors: serverErrors,
                    status: pageErrors.length || serverErrors.length || (navigationStatus !== null && navigationStatus >= 500) ? 'FAIL' : (consoleErrors.length || navigationError ? 'WARN' : 'PASS')
                };
                navigationResults.push(item);
                if (item.status === 'FAIL') findings.push(item);
                await page.close();
            }
        }
    } finally {
        await browser.close();
    }
    return {
        id: 'browser-smoke',
        status: findings.length ? 'FAIL' : (navigationResults.some((item) => item.status === 'WARN') ? 'WARN' : 'PASS'),
        playwright_package: detected.name,
        pages_tested: pages.length,
        viewports,
        results: navigationResults
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    runBrowserSmoke(parseOptions(process.argv.slice(2)))
        .then((result) => {
            process.stdout.write(JSON.stringify(result, null, 2) + '\n');
            if (result.status === 'FAIL') process.exitCode = 1;
        })
        .catch((error) => {
            process.stdout.write(JSON.stringify({ id: 'browser-smoke', status: 'FAIL', error: String(error.message) }, null, 2) + '\n');
            process.exitCode = 1;
        });
}
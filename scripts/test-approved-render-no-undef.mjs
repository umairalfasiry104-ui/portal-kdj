import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ESLint } = require('eslint');
const globals = require('globals');
const ts = require('typescript');
const React = require('react');
const ReactDOMServer = require('react-dom/server');
const root = process.cwd();
const componentPath = 'app/components/DeparturePaymentSection.jsx';
const componentSource = fs.readFileSync(componentPath, 'utf8').replace(/\r\n?/g, '\n');
const adminPagePath = 'app/admin/page.js';
const adminPageSource = fs.readFileSync(adminPagePath, 'utf8').replace(/\r\n?/g, '\n');

function walk(directory) {
    if (!fs.existsSync(directory)) return [];
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...walk(fullPath));
        else if (/\.(?:js|jsx|mjs)$/.test(entry.name)) files.push(fullPath);
    }
    return files;
}

function stateHookIndex(name) {
    const match = new RegExp('const\\s*\\[\\s*' + name + '\\s*,').exec(componentSource);
    assert.ok(match, 'Missing state declaration for ' + name);
    return (componentSource.slice(0, match.index).match(/\buseState\s*\(/g) || []).length;
}

const refundsHookIndex = stateHookIndex('refunds');
const refundLoadingHookIndex = stateHookIndex('refundLoading');
const pageLoadingHookIndex = stateHookIndex('loading');
assert.match(componentSource, /const\s*\[\s*refunds\s*,\s*setRefunds\s*\]\s*=\s*useState\(\s*\[\s*\]\s*\)/);
assert.match(componentSource, /Array\.isArray\(result\.refunds\)\s*\?\s*result\.refunds\s*:\s*\[\s*\]/);
assert.match(adminPageSource, /const\s*\[\s*uploadingProgressDocument\s*,\s*setUploadingProgressDocument\s*\]\s*=\s*useState\(\s*''\s*\)/);
assert.match(adminPageSource, /const\s+handleUploadStudentProgressDocument\s*=\s*async\s*\(documentType,\s*file\)/);
assert.match(adminPageSource, /body\.append\('pendaftar_id',\s*selectedUser\.id\)/);
assert.match(adminPageSource, /body\.append\('document_type',\s*documentType\)/);
assert.match(adminPageSource, /fetch\('\/api\/student-progress',\s*\{\s*method:\s*'POST',\s*body\s*\}\)/);
assert.match(adminPageSource, /await\s+reloadStudentProgress\(selectedUser\.id\)/);
console.log('PASS Admin progress PDF upload handler contract');

const transpiled = ts.transpileModule(componentSource, {
    fileName: componentPath,
    compilerOptions: {
        allowJs: true,
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true
    }
}).outputText;

function createComponent(overrides) {
    let stateIndex = 0;
    const reactStub = {
        useState(initialValue) {
            const index = stateIndex++;
            return [overrides.has(index) ? overrides.get(index) : initialValue, () => {}];
        },
        useEffect() {},
        useCallback(callback) { return callback; }
    };
    const componentModule = { exports: {} };
    const localRequire = (specifier) => {
        if (specifier === 'react') return reactStub;
        if (specifier === './FinancialDocumentsList') return function FinancialDocumentsListStub() { return null; };
        return require(specifier);
    };
    new Function('require', 'module', 'exports', transpiled)(localRequire, componentModule, componentModule.exports);
    return componentModule.exports.default || componentModule.exports;
}

function renderRefundState(refunds, loading) {
    const overrides = new Map([
        [refundsHookIndex, refunds],
        [refundLoadingHookIndex, loading],
        [pageLoadingHookIndex, false]
    ]);
    const Component = createComponent(overrides);
    return ReactDOMServer.renderToStaticMarkup(React.createElement(Component, { onPaymentSuccess() {} }));
}

const emptyHtml = renderRefundState([], false);
assert.ok(!emptyHtml.includes('Riwayat Refund'), 'Empty refund history should render without an empty history block');
console.log('PASS render contract: refunds=[]');

const fixture = {
    id: 'refund-regression-fixture',
    status: 'REQUESTED',
    refund_type: 'FULL_PACKAGE',
    target_package_name: null,
    gross_amount_idr: 500000,
    deduction_amount_idr: 0,
    net_amount_idr: 500000,
    public_reason: 'Regression fixture'
};
const populatedHtml = renderRefundState([fixture], false);
for (const expected of ['Riwayat Refund', 'FULL PACKAGE', 'REQUESTED', 'Regression fixture']) {
    assert.ok(populatedHtml.includes(expected), 'Populated refund history did not render: ' + expected);
}
console.log('PASS render contract: refunds contains one item');

const sourceFiles = ['app', 'components', 'lib'].flatMap(walk).sort();
assert.ok(sourceFiles.length > 0, 'No application source files found for no-undef scan');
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
const lintResults = await eslint.lintFiles(sourceFiles);
const parseFailures = lintResults.flatMap((result) => result.messages.filter((message) => message.fatal).map((message) => ({
    file: path.relative(root, result.filePath).split(path.sep).join('/'),
    line: message.line,
    message: message.message
})));
assert.deepEqual(parseFailures, [], 'Isolated ESLint parse failures found');
const diagnostics = lintResults.flatMap((result) => result.messages
    .filter((message) => message.ruleId === 'no-undef' && message.severity === 2)
    .map((message) => ({
        file: path.relative(root, result.filePath).split(path.sep).join('/'),
        line: message.line,
        name: (message.message.match(/'([^']+)' is not defined/) || [])[1] || '',
        message: message.message
    })));

const cleanPathFiles = new Set([
    'app/page.js',
    'app/admin/page.js',
    'app/components/DeparturePaymentSection.jsx',
    'app/admin/components/AdminRefundManagementPanel.jsx',
    'app/admin/components/AdminDailyReportPanel.jsx'
]);
const cleanPathDiagnostics = diagnostics.filter((item) => cleanPathFiles.has(item.file));
assert.deepEqual(cleanPathDiagnostics, [], 'no-undef found in Approved / refund UI source files');
const refundDiagnostics = diagnostics.filter((item) => item.name === 'refunds');
assert.deepEqual(refundDiagnostics, [], 'Undefined refunds reference remains');

assert.deepEqual(diagnostics, [], 'Expected zero no-undef diagnostics across app/components/lib; found: ' + JSON.stringify(diagnostics));
console.log('PASS isolated no-undef scan: ' + sourceFiles.length + ' JS/JSX/MJS files; zero undefined identifiers across app, components, and lib');
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';

// Node's ESM resolver requires the explicit Next.js server entry filename.
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === 'next/server') {
            return nextResolve('next/server.js', context);
        }
        return nextResolve(specifier, context);
    }
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

process.env.SESSION_SECRET = 'email-otp-contract-test-secret-at-least-32-characters';
delete process.env.EMAIL_OTP_PEPPER;

const { normalizeEmail } = await import('../lib/email.js');
const {
    createEmailOnboardingToken,
    verifyEmailOnboardingToken
} = await import('../lib/security.js');

assert.equal(normalizeEmail('  USER.Name+Tag@Example.COM  '), 'user.name+tag@example.com');
for (const invalid of [
    null,
    undefined,
    123,
    '',
    'not-an-email',
    'user@localhost',
    'user @example.com',
    'user@example .com',
    'user@example.com\r\nBcc:attacker@example.com',
    'user@example.com\nInjected: yes',
    'a'.repeat(250) + '@example.com'
]) {
    assert.equal(normalizeEmail(invalid), null, `Expected invalid email to be rejected: ${String(invalid)}`);
}

const validToken = createEmailOnboardingToken('new.user@example.com');
const validPayload = verifyEmailOnboardingToken(validToken);
assert.equal(validPayload?.type, 'email_verified_onboarding');
assert.equal(validPayload?.email, 'new.user@example.com');
assert.ok(validPayload.exp > Date.now());
assert.ok(validPayload.exp - validPayload.iat <= 10 * 60 * 1000);

function signPayload(payload) {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = crypto.createHmac('sha256', process.env.SESSION_SECRET)
        .update(encoded, 'utf8')
        .digest('base64url');
    return encoded + '.' + signature;
}

const now = Date.now();
const expiredToken = signPayload({
    type: 'email_verified_onboarding',
    email: 'expired@example.com',
    iat: now - 20 * 60 * 1000,
    exp: now - 10 * 60 * 1000
});
assert.equal(verifyEmailOnboardingToken(expiredToken), null);

const [tamperedPayload, tamperedSignature] = validToken.split('.');
const tamperedToken = tamperedPayload + '.' +
    (tamperedSignature[0] === 'A' ? 'B' : 'A') + tamperedSignature.slice(1);
assert.equal(verifyEmailOnboardingToken(tamperedToken), null);

const base64UrlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const signatureLastIndex = base64UrlAlphabet.indexOf(tamperedSignature.charAt(tamperedSignature.length - 1));
assert.notEqual(signatureLastIndex, -1);
const nonCanonicalSignature = tamperedSignature.slice(0, -1) +
    base64UrlAlphabet[signatureLastIndex ^ 0b11];
assert.equal(Buffer.from(nonCanonicalSignature, 'base64url').length, 32);
assert.deepEqual(
    Buffer.from(nonCanonicalSignature, 'base64url'),
    Buffer.from(tamperedSignature, 'base64url')
);
assert.equal(
    verifyEmailOnboardingToken(tamperedPayload + '.' + nonCanonicalSignature),
    null
);

const wrongTypeToken = signPayload({
    type: 'user',
    email: 'wrong-type@example.com',
    iat: now,
    exp: now + 5 * 60 * 1000
});
assert.equal(verifyEmailOnboardingToken(wrongTypeToken), null);

const requestRoute = read('app/api/auth/request-email-otp/route.js');
const verifyRoute = read('app/api/auth/verify-email-otp/route.js');
const onboardingRoute = read('app/api/auth/complete-email-onboarding/route.js');
const security = read('lib/security.js');
const emailModule = read('lib/email.js');
const page = read('app/page.js');
const nextConfig = read('next.config.mjs');
const waRequest = read('app/api/auth/request-otp/route.js');
const waVerify = read('app/api/auth/verify-otp/route.js');

for (const [name, route] of [
    ['request-email-otp', requestRoute],
    ['verify-email-otp', verifyRoute],
    ['complete-email-onboarding', onboardingRoute]
]) {
    assert.doesNotMatch(
        route,
        /export\s+const\s+runtime\b|runtime\s*=\s*['"]edge['"]/i,
        `${name} must use the default Node.js runtime and remain compatible with cacheComponents.`
    );
    assert.doesNotMatch(route, /rateLimitStore|otpAttemptStore|new Map\s*\(/, `${name} must not use in-memory throttling.`);
    assert.doesNotMatch(
        route,
        /console\.(?:log|error|warn)\([\s\S]{0,180}?,\s*(?:otp|email|emailAddress|body)(?:\b|\?\.)|console\.(?:log|error|warn)\([\s\S]{0,180}?SMTP_PASS/i,
        `${name} must not pass OTP, SMTP secrets or raw email values to logs.`
    );
}
assert.match(nextConfig, /\bcacheComponents\s*:\s*true\b/, 'Next.js cacheComponents must remain enabled.');
assert.match(requestRoute, /crypto\.randomInt\(100000, 1000000\)/);
assert.match(requestRoute, /kdj_email_otp_request_atomic/);
assert.match(requestRoute, /kdj_email_otp_invalidate/);
assert.match(requestRoute, /Retry-After/);
assert.match(requestRoute, /if \(!isSmtpConfigured\(\)\)/);
assert.match(verifyRoute, /kdj_email_otp_verify_atomic/);
assert.match(verifyRoute, /needsPhone: true/);
assert.match(verifyRoute, /createEmailOnboardingToken\(email\)/);
assert.match(verifyRoute, /setUserSessionCookie\(response, user\)/);
assert.doesNotMatch(verifyRoute, /\.from\('pendaftar'\)\s*\.insert\(/);
assert.match(onboardingRoute, /verifyEmailOnboardingToken\(token\)/);
assert.match(onboardingRoute, /getPhoneCandidates\(phone\)/);
assert.match(onboardingRoute, /status: 409/);
assert.ok(
    onboardingRoute.indexOf('if (existingPhone)') < onboardingRoute.indexOf('.insert({'),
    'Existing WhatsApp ownership must be rejected before inserting a new applicant.'
);
assert.match(onboardingRoute, /insertError\.code === '23505'/);
assert.match(onboardingRoute, /setUserSessionCookie\(response, user\)/);

assert.match(emailModule, /connectionTimeout: 10000/);
assert.match(emailModule, /greetingTimeout: 10000/);
assert.match(emailModule, /socketTimeout: 15000/);
assert.match(emailModule, /transporter\.close\(\)/);
assert.match(emailModule, /finally/);
assert.match(emailModule, /SMTP_PASS/);
assert.match(security, /hashEmailOtpIdentity/);
assert.match(security, /kdj-email-otp-addr-v1:/);
assert.match(security, /kdj-email-otp-throttle-v1:/);
assert.match(security, /kdj-email-otp-code-v1:/);
assert.match(security, /createEmailOnboardingToken/);
assert.match(security, /verifyEmailOnboardingToken/);
assert.match(security, /const configuredPepper = process\.env\.EMAIL_OTP_PEPPER/);
assert.match(security, /const sessionSecret = process\.env\.SESSION_SECRET/);
assert.match(security, /EMAIL_OTP_PEPPER_UNAVAILABLE/);
assert.match(requestRoute, /Email OTP issue RPC failed/);
assert.match(requestRoute, /Email OTP hash preparation failed/);
assert.match(requestRoute, /Email OTP IP throttle failed/);
assert.match(requestRoute, /safeEmailOtpErrorCode/);
assert.match(security, /function getEmailOnboardingSecret\(\)/);
assert.match(security, /createHmac\('sha256', getEmailOnboardingSecret\(\)\)/);
assert.match(security, /crypto\.timingSafeEqual\(suppliedSignature, expectedSignature\)/);
assert.match(security, /type: 'user',[\s\S]*?sub: user\.id,[\s\S]*?no_wa:/);
assert.match(security, /export async function getUserSession\(req\)/);

// WA routes retain their pre-feature content hashes independent of platform line endings.
const sha256LfNormalized = (value) => crypto.createHash('sha256')
    .update(value.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8')
    .digest('hex');
assert.equal(sha256LfNormalized(waRequest), '805e1aaddec312275891d72364507645528d04af073886f460c8e38ba16eebde');
assert.equal(sha256LfNormalized(waVerify), 'fc4be5935b93d01f4e2450ed19a7a35b73cb93ec1c5530b48d9ad61e7aafae5a');
assert.match(waRequest, /requestOtpAtomically\(supabase, normalizedPhone, otp, expiresAt\)/);
assert.match(waVerify, /consumeOtpAtomically\(supabase, phone, otp\)/);
assert.match(waVerify, /setUserSessionCookie\(response, user\)/);

// Email/WhatsApp tabs and onboarding Step 3 coexist with the existing registration wizard.
assert.match(page, /authChannel === 'email'/);
assert.match(page, /setAuthChannel\('whatsapp'\)/);
assert.match(page, /const \[authChannel, setAuthChannel\] = useState\(\s*'email'\s*\)/);
assert.match(page, /Email OTP adalah alur masuk utama/);
assert.match(page, /<label htmlFor="login-email-address"/);
assert.match(page, /id="login-email-address"/);
assert.match(page, /<label htmlFor="login-email-otp"/);
assert.match(page, /id="login-email-otp"/);
assert.match(page, /<label htmlFor="login-whatsapp-phone"/);
assert.match(page, /id="login-whatsapp-phone"/);
assert.match(page, /<label htmlFor="login-whatsapp-otp"/);
assert.match(page, /id="login-whatsapp-otp"/);
assert.match(page, /<label htmlFor="email-onboarding-whatsapp"/);
assert.match(page, /id="email-onboarding-whatsapp"/);
assert.match(page, /Kirim Kode OTP via Email/);
assert.match(page, /Verifikasi Kode OTP/);
assert.match(page, /emailAuthStep === 3/);
assert.match(page, /needsPhone === true/);
assert.match(page, /Lanjutkan ke Formulir Pendaftaran/);
assert.match(page, /Email berasal dari verifikasi Email OTP atau penautan Super Admin/);
assert.doesNotMatch(page, /Login melalui Email OTP belum diaktifkan/);
assert.match(page, /const handleSaveStep = async \(nextStep\)/);
assert.match(page, /wizardStep === 1/);
assert.match(page, /fetch\('\/api\/pendaftar'/);

console.log('[PASS] Email normalization follows DB length/basic-address rules and rejects CRLF injection.');
console.log('[PASS] Onboarding tokens validate signature, purpose, expiry, tampering and email binding.');
console.log('[PASS] Three Email OTP routes use the default Node.js runtime with cacheComponents, durable rate limits and safe logging.');
console.log('[PASS] New-account onboarding checks WhatsApp ownership before insert and maps unique conflicts to 409.');
console.log('[PASS] Existing WA OTP routes and kdj_user_session contract remain unchanged.');
console.log('[PASS] Login UI includes Email/WhatsApp tabs, accessible label/input associations, email Steps 1-3 and preserves the registration wizard.');
console.log('\n=== EMAIL OTP CONTRACT TESTS PASSED ===');

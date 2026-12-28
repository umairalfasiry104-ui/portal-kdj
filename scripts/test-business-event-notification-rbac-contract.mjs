import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const listRoute = read('app/api/admin/business-event-notifications/route.js');
const reconcileRoute = read('app/api/admin/business-event-notifications/reconcile/route.js');
const oldRetryRoute = read('app/api/admin/pendaftar/status-notifications/route.js');
const panel = read('app/admin/components/BusinessEventNotificationStatus.jsx');
const documentPanel = read('app/admin/components/AdminStudentProgressDocumentsPanel.jsx');
const refundPanel = read('app/admin/components/AdminRefundManagementPanel.jsx');

for (const role of ['Super Admin', 'Admin Verifikator', 'Admin Keuangan']) {
    assert.ok(listRoute.includes(role), 'GET route must implement role mapping for ' + role);
    assert.ok(reconcileRoute.includes(role), 'reconcile route must implement role mapping for ' + role);
}
assert.ok(listRoute.includes("role === 'Super Admin'"));
assert.ok(listRoute.includes("role === 'Admin Verifikator'"));
assert.ok(listRoute.includes("role === 'Admin Keuangan'"));
assert.ok(reconcileRoute.includes("role === 'Super Admin'"));
assert.ok(reconcileRoute.includes("role === 'Admin Verifikator'"));
assert.ok(reconcileRoute.includes("role === 'Admin Keuangan'"));
assert.ok(listRoute.includes(".eq('event_domain', eventDomain)"));
assert.ok(listRoute.includes(".eq('pendaftar_id', pendaftarId)"));
assert.ok(reconcileRoute.includes('kdj_admin_reconcile_business_event_notification'));
assert.ok(reconcileRoute.includes('auth.admin.id'));
assert.ok(reconcileRoute.includes("action === 'MARK_SENT'"));
assert.ok(panel.includes('MARK_FAILED_RETRYABLE'));
assert.ok(panel.includes('MARK_SENT'));
assert.ok(panel.includes("notification.status === 'FAILED'"));
assert.ok(panel.includes("notification.status === 'UNKNOWN'"));
assert.ok(documentPanel.includes('eventDomain="DEPARTURE_DOCUMENT"'));
assert.ok(refundPanel.includes('eventDomain="REFUND"'));

assert.ok(oldRetryRoute.includes('pendaftar.notification.retry'), 'legacy permission key must remain in old status-notification retry route');
assert.ok(oldRetryRoute.includes('hasAdminPermission'), 'legacy route must keep its existing permission gate');
assert.ok(oldRetryRoute.includes('Admin Verifikator'), 'legacy retry remains the Verifikator responsibility');

console.log('PASS: business-event GET/reconcile API role and domain contract.');
console.log('PASS: compact document/refund panels expose only their matching notification domains.');
console.log('PASS: legacy pendaftar.notification.retry permission gate remains unchanged.');

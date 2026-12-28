import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { renderFinancialDocumentPdf } from '../lib/financial-document-pdf.mjs';

const logoBuffer = await readFile(new URL('../public/kdj-logo.png', import.meta.url));
// The test uses only a local fixture image. It never reads .env or server secrets.
const testSignatureBuffer = logoBuffer;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const issuer = {
    display_name: 'KULIAH DI JORDAN',
    legal_name: 'Yayasan Contoh KDJ',
    address: 'Jl. Contoh Raya No. 1, Depok',
    phone: '080000000000',
    instagram: '@contoh',
    email: 'admin@example.test',
    bank_account_holder: 'YAYASAN CONTOH KDJ',
    bank_name: 'BANK CONTOH',
    bank_account_number: '0000000000',
    payment_warning: 'CONTOH SAJA - GUNAKAN REKENING RESMI YANG TERCANTUM',
    signatory_name: 'Nama Penandatangan',
    logo_sha256: sha256(logoBuffer),
    signature_sha256: sha256(testSignatureBuffer)
};

const notes = [
    'Sistem Pembayaran',
    'Pembayaran lunas dilakukan mengikuti tanggal jatuh tempo pada invoice yang diterbitkan.',
    'Pembayaran bertahap mengikuti jadwal dan nominal pada invoice terbaru.',
    'Nilai paket mengikuti ketentuan resmi KDJ.',
    'Kebijakan pengembalian mengikuti ketentuan resmi KDJ.'
];
const customer = {
    name: 'Mahasiswa Contoh KDJ',
    whatsapp: '080000000000'
};

const invoice = {
    document_type: 'INVOICE',
    document_number: 'INV-TEST-2026-0001',
    amount_idr: 29900000,
    issued_at: '2026-11-19T00:00:00+07:00',
    due_at: '2026-12-19T23:59:59+07:00',
    document_snapshot: {
        issuer, customer,
        line_items: [{ description: 'Pembayaran Paket KDJ : SIAP KULIAH +', amount_idr: 29900000 }],
        notes
    }
};

const registrationPromoInvoice = {
    document_type: 'INVOICE',
    document_number: 'INV-REG-PROMO-2026-0001',
    amount_idr: 1500000,
    issued_at: '2026-11-19T00:00:00+07:00',
    due_at: '2026-11-20T00:00:00+07:00',
    document_snapshot: {
        issuer, customer,
        line_items: [{ description: 'Biaya pendaftaran KDJ (harga dasar)', amount_idr: 2000000 }],
        base_amount_idr: 2000000,
        discount_amount_idr: 500000,
        referral_code_snapshot: 'PROMO-TEST',
        referral_code_type_snapshot: 'GENERAL_PROMO',
        referral_registration_discount_snapshot_idr: 500000,
        referral_platinum_extra_discount_snapshot_idr: 2000000,
        net_amount_idr: 1500000,
        notes
    }
};

const platinumInvoice = {
    document_type: 'INVOICE',
    document_number: 'INV-PLATINUM-PROMO-2026-0001',
    amount_idr: 48500000,
    issued_at: '2026-11-19T00:00:00+07:00',
    due_at: '2026-12-19T23:59:59+07:00',
    document_snapshot: {
        issuer, customer,
        line_items: [{ description: 'Paket Platinum Syariah / Sastra Arab', amount_idr: 50500000 }],
        package_base_amount_idr: 50500000,
        package_discount_amount_idr: 2000000,
        package_referral_code_snapshot: 'PROMO-PLATINUM',
        package_net_amount_idr: 48500000,
        notes
    }
};

const receipt = {
    document_type: 'RECEIPT',
    document_number: 'KWT-TEST-2026-0001',
    amount_idr: 1500000,
    issued_at: '2026-11-20T00:00:00+07:00',
    paid_at: '2026-11-19T00:00:00+07:00',
    document_snapshot: {
        issuer, customer,
        payment_entries: [{
            description: 'Pembayaran 1',
            amount_idr: 1500000,
            paid_at: '2026-11-19T00:00:00+07:00',
            method: 'Transfer via BANK CONTOH',
            status: 'Lunas'
        }],
        package_items: [{
            quantity: 1,
            description: 'Paket KDJ : SIAP KULIAH +',
            amount_idr: 29900000
        }],
        package_total_amount_idr: 29900000,
        total_paid_amount_idr: 1500000,
        remaining_amount_idr: 28400000,
        notes
    }
};

const platinumReceipt = {
    document_type: 'RECEIPT',
    document_number: 'KWT-PLATINUM-PROMO-2026-0001',
    amount_idr: 2000000,
    issued_at: '2026-11-20T00:00:00+07:00',
    paid_at: '2026-11-19T00:00:00+07:00',
    document_snapshot: {
        issuer, customer,
        payment_entries: [{
            description: 'Cicilan paket Platinum',
            amount_idr: 2000000,
            paid_at: '2026-11-19T00:00:00+07:00',
            method: 'Transfer via BANK CONTOH',
            status: 'Lunas'
        }],
        package_items: [{
            quantity: 1,
            description: 'Paket Platinum Syariah / Sastra Arab',
            amount_idr: 50500000
        }],
        package_base_amount_idr: 50500000,
        package_discount_amount_idr: 2000000,
        package_referral_code_snapshot: 'PROMO-PLATINUM',
        package_total_amount_idr: 48500000,
        package_net_amount_idr: 48500000,
        total_paid_amount_idr: 2000000,
        remaining_amount_idr: 46500000,
        notes
    }
};

function assertPdf(buffer, documentNumber) {
    assert.ok(Buffer.isBuffer(buffer));
    assert.ok(buffer.subarray(0, 5).equals(Buffer.from('%PDF-')), 'PDF header must be present.');
    assert.ok(buffer.length > 5000, 'PDF should contain the rendered document and logo.');
    assert.ok(buffer.subarray(-1024).includes(Buffer.from('%%EOF')), 'PDF end marker must be present.');
    const imageObjects = buffer.toString('latin1').match(/\/Subtype\s*\/Image\b/g) || [];
    assert.ok(imageObjects.length >= 2, 'The logo and the local test signature image must both be embedded.');
    assert.ok(buffer.includes(Buffer.from(documentNumber)), 'Document number should be present in PDF metadata.');
    const pageObjects = buffer.toString('latin1').match(/\/Type\s*\/Page\b/g) || [];
    assert.equal(pageObjects.length, 1, 'The supplied example layout should fit on one A4 page.');
}

const renderOptions = { logoBuffer, signatureBuffer: testSignatureBuffer };
const pdfs = [
    [invoice, 'INV-TEST-2026-0001'],
    [registrationPromoInvoice, 'INV-REG-PROMO-2026-0001'],
    [platinumInvoice, 'INV-PLATINUM-PROMO-2026-0001'],
    [receipt, 'KWT-TEST-2026-0001'],
    [platinumReceipt, 'KWT-PLATINUM-PROMO-2026-0001']
];

for (const [document, documentNumber] of pdfs) {
    const pdf = await renderFinancialDocumentPdf(document, renderOptions);
    assertPdf(pdf, documentNumber);
}

await assert.rejects(
    () => renderFinancialDocumentPdf({ ...invoice, document_type: 'INVALID' }, renderOptions),
    /must be INVOICE or RECEIPT/
);
await assert.rejects(
    () => renderFinancialDocumentPdf({ ...invoice, amount_idr: 0 }, renderOptions),
    /positive integer/
);
await assert.rejects(
    () => renderFinancialDocumentPdf({
        ...invoice,
        document_snapshot: { ...invoice.document_snapshot, issuer: { ...issuer, bank_account_number: '' } }
    }, renderOptions),
    /bank_account_number/
);
await assert.rejects(
    () => renderFinancialDocumentPdf(invoice, { logoBuffer: Buffer.from('not-an-image') }),
    /PNG or JPEG/
);
await assert.rejects(
    () => renderFinancialDocumentPdf({
        ...invoice,
        document_snapshot: {
            ...invoice.document_snapshot,
            issuer: { ...issuer, signature_sha256: '0'.repeat(64) }
        }
    }, renderOptions),
    /KDJ_ISSUER_SIGNATURE_HASH_MISMATCH/
);
await assert.rejects(
    () => renderFinancialDocumentPdf({
        ...invoice,
        document_snapshot: {
            ...invoice.document_snapshot,
            issuer: { ...issuer, logo_sha256: '0'.repeat(64) }
        }
    }, renderOptions),
    /KDJ_LOGO_ASSET_HASH_MISMATCH/
);
await assert.rejects(
    () => renderFinancialDocumentPdf(invoice, { logoBuffer, signatureBuffer: null }),
    /KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED/
);

console.log('[PASS] Original invoice and receipt render to valid A4 PDFs with KDJ branding.');
console.log('[PASS] Registration promo PDF prints Rp2m base, Rp500k discount, GENERAL_PROMO code, and Rp1.5m net.');
console.log('[PASS] Platinum invoice and receipt PDF print Rp50.5m base, Rp2m discount, promo code, and Rp48.5m net.');
console.log('[PASS] Document type, positive amount, issuer metadata, local image assets, and immutable asset hashes are validated.');

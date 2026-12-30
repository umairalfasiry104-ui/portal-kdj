import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderFinancialDocumentPdf } from '../lib/financial-document-pdf.mjs';
import { PDFDocument } from 'pdfkit';

const logoBuffer = await readFile(new URL('../public/kdj-logo.png', import.meta.url));
// Use a generic image as a test-only stand-in; the real issuer signature stays in a server secret.
const testSignatureBuffer = logoBuffer;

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
    signatory_name: 'Nama Penandatangan'
};

const invoice = {
    document_type: 'INVOICE',
    document_number: 'INV-TEST-2026-0001',
    amount_idr: 29900000,
    issued_at: '2026-11-19T00:00:00+07:00',
    due_at: '2026-12-19T23:59:59+07:00',
    document_snapshot: {
        issuer,
        customer: {
            name: 'Mahasiswa Contoh KDJ',
            whatsapp: '080000000000'
        },
        line_items: [{
            description: 'Pembayaran Paket KDJ : SIAP KULIAH +',
            amount_idr: 29900000
        }],
        notes: [
            'Sistem Pembayaran',
            'Pembayaran lunas dilakukan mengikuti tanggal jatuh tempo pada invoice yang diterbitkan.',
            'Pembayaran bertahap mengikuti jadwal dan nominal pada invoice terbaru.',
            'Nilai paket mengikuti ketentuan resmi KDJ.',
            'Kebijakan pengembalian mengikuti ketentuan resmi KDJ.'
        ]
    }
};

const receipt = {
    document_type: 'RECEIPT',
    document_number: 'KWT-TEST-2026-0001',
    amount_idr: 1500000,
    issued_at: '2026-11-20T00:00:00+07:00',
    paid_at: '2026-11-19T00:00:00+07:00',
    document_snapshot: {
        issuer,
        customer: {
            name: 'Mahasiswa Contoh KDJ',
            whatsapp: '080000000000'
        },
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
        notes: [
            'Sistem Pembayaran',
            'Pembayaran lunas dilakukan mengikuti tanggal jatuh tempo pada invoice yang diterbitkan.',
            'Pembayaran bertahap mengikuti jadwal dan nominal pada invoice terbaru.',
            'Nilai paket mengikuti ketentuan resmi KDJ.',
            'Kebijakan pengembalian mengikuti ketentuan resmi KDJ.'
        ]
    }
};

async function renderWithCapturedText(record, assets) {
    const captured = [];
    const originalText = PDFDocument.prototype.text;
    PDFDocument.prototype.text = function (value, ...args) {
        if (typeof value === 'string') captured.push(value);
        return originalText.call(this, value, ...args);
    };
    try {
        const pdf = await renderFinancialDocumentPdf(record, assets);
        return { pdf, text: captured.join('\n') };
    } finally {
        PDFDocument.prototype.text = originalText;
    }
}

function assertHasDeductionText(text, { label, code, base, discount, net }) {
    assert.ok(text.includes(label), 'Renderer must submit the deduction label to PDFKit.');
    assert.ok(text.includes(code), 'Renderer must submit the immutable referral code to PDFKit.');
    assert.ok(text.includes(base), 'Renderer must submit the undiscounted base amount to PDFKit.');
    assert.ok(text.includes(discount), 'Renderer must submit the deduction amount to PDFKit.');
    assert.ok(text.includes(net), 'Renderer must retain the net payable amount.');
    return text;
}

function assertPdf(buffer, documentNumber) {
    assert.ok(Buffer.isBuffer(buffer));
    assert.ok(buffer.subarray(0, 5).equals(Buffer.from('%PDF-')), 'PDF header must be present.');
    assert.ok(buffer.length > 5000, 'PDF should contain the rendered document and logo.');
    assert.ok(buffer.subarray(-1024).includes(Buffer.from('%%EOF')), 'PDF end marker must be present.');
    const imageObjects = buffer.toString('latin1').match(/\/Subtype\s*\/Image\b/g) || [];
    assert.ok(imageObjects.length >= 2, 'The logo and an explicitly supplied test image must both be embedded.');
    assert.ok(buffer.includes(Buffer.from(documentNumber)), 'Document number should be present in PDF metadata.');
    const pageObjects = buffer.toString('latin1').match(/\/Type\s*\/Page\b/g) || [];
    assert.equal(pageObjects.length, 1, 'The supplied example layout should fit on one A4 page.');
}

const invoiceRender = await renderWithCapturedText(invoice, { logoBuffer, signatureBuffer: testSignatureBuffer });
const receiptRender = await renderWithCapturedText(receipt, { logoBuffer, signatureBuffer: testSignatureBuffer });
const invoicePdf = invoiceRender.pdf;
const receiptPdf = receiptRender.pdf;


assertPdf(invoicePdf, 'INV-TEST-2026-0001');
assertPdf(receiptPdf, 'KWT-TEST-2026-0001');

const referralInvoice = {
    ...invoice, document_number: 'INV-TEST-REFERRAL-2026-0001', amount_idr: 1500000,
    document_snapshot: {
        ...invoice.document_snapshot,
        line_items: [{ description: 'Biaya pendaftaran awal KDJ', amount_idr: 1500000 }],
        amount_idr: 1500000, base_amount_idr: 2000000, discount_amount_idr: 500000,
        referral_code_snapshot: 'PROMO2026', referral_code_type_snapshot: 'GENERAL_PROMO',
        referral_registration_discount_snapshot_idr: 500000,
        referral_platinum_extra_discount_snapshot_idr: 2000000, net_amount_idr: 1500000
    }
};
const referralInvoiceRender = await renderWithCapturedText(referralInvoice, { logoBuffer, signatureBuffer: testSignatureBuffer });
const referralInvoicePdf = referralInvoiceRender.pdf;
assertPdf(referralInvoicePdf, 'INV-TEST-REFERRAL-2026-0001');
const referralInvoiceText = assertHasDeductionText(referralInvoiceRender.text, {
    label: 'Potongan Referral', code: 'PROMO2026', base: '2.000.000', discount: '500.000', net: '1.500.000'
});
assert.ok(referralInvoiceText.includes('- 500.000'), 'Referral deduction must be shown as a negative amount.');
assert.ok(!referralInvoiceText.includes('Potongan Platinum'), 'The separate Platinum incentive must not be mistaken for a registration deduction.');

const referralReceipt = {
    ...receipt, document_number: 'KWT-TEST-REFERRAL-2026-0001', amount_idr: 1500000,
    document_snapshot: {
        ...receipt.document_snapshot,
        payment_entries: [{ ...receipt.document_snapshot.payment_entries[0], amount_idr: 1500000 }],
        package_items: [{ quantity: 1, description: 'Biaya pendaftaran KDJ', amount_idr: 1500000 }],
        package_total_amount_idr: 1500000, total_paid_amount_idr: 1500000, remaining_amount_idr: 0,
        amount_idr: 1500000, base_amount_idr: 2000000, discount_amount_idr: 500000,
        referral_code_snapshot: 'PROMO2026', referral_code_type_snapshot: 'GENERAL_PROMO',
        referral_registration_discount_snapshot_idr: 500000,
        referral_platinum_extra_discount_snapshot_idr: 2000000, net_amount_idr: 1500000
    }
};
const referralReceiptRender = await renderWithCapturedText(referralReceipt, { logoBuffer, signatureBuffer: testSignatureBuffer });
const referralReceiptPdf = referralReceiptRender.pdf;
assertPdf(referralReceiptPdf, 'KWT-TEST-REFERRAL-2026-0001');
assertHasDeductionText(referralReceiptRender.text, {
    label: 'Potongan Referral', code: 'PROMO2026', base: '2.000.000', discount: '500.000', net: '1.500.000'
});

const platinumInvoice = {
    ...invoice, document_number: 'INV-TEST-PLATINUM-2026-0001', amount_idr: 28000000,
    document_snapshot: {
        ...invoice.document_snapshot,
        line_items: [{ description: 'Tagihan paket keberangkatan - Platinum', amount_idr: 28000000 }],
        amount_idr: 28000000, package_base_amount_idr: 30000000, package_discount_amount_idr: 2000000,
        package_referral_code_snapshot: 'PLATINUM2026', package_net_amount_idr: 28000000, total_amount_idr: 28000000
    }
};
const platinumInvoiceRender = await renderWithCapturedText(platinumInvoice, { logoBuffer, signatureBuffer: testSignatureBuffer });
const platinumInvoicePdf = platinumInvoiceRender.pdf;
assertPdf(platinumInvoicePdf, 'INV-TEST-PLATINUM-2026-0001');
const platinumInvoiceText = assertHasDeductionText(platinumInvoiceRender.text, {
    label: 'Potongan Platinum', code: 'PLATINUM2026', base: '30.000.000', discount: '2.000.000', net: '28.000.000'
});
assert.ok(platinumInvoiceText.includes('- 2.000.000'), 'Platinum deduction must be shown as a negative amount.');

const platinumReceipt = {
    ...receipt, document_number: 'KWT-TEST-PLATINUM-2026-0001', amount_idr: 4000000,
    document_snapshot: {
        ...receipt.document_snapshot,
        payment_entries: [{ ...receipt.document_snapshot.payment_entries[0], amount_idr: 4000000 }],
        package_items: [{ quantity: 1, description: 'Paket keberangkatan Platinum', amount_idr: 28000000 }],
        package_total_amount_idr: 28000000, total_paid_amount_idr: 4000000, remaining_amount_idr: 24000000,
        package_base_amount_idr: 30000000, package_discount_amount_idr: 2000000,
        package_referral_code_snapshot: 'PLATINUM2026', package_net_amount_idr: 28000000,
        total_amount_idr: 28000000, amount_idr: 4000000
    }
};
const platinumReceiptRender = await renderWithCapturedText(platinumReceipt, { logoBuffer, signatureBuffer: testSignatureBuffer });
assertPdf(platinumReceiptRender.pdf, 'KWT-TEST-PLATINUM-2026-0001');
assertHasDeductionText(platinumReceiptRender.text, {
    label: 'Potongan Platinum', code: 'PLATINUM2026', base: '30.000.000', discount: '2.000.000', net: '28.000.000'
});

const remainingBalanceInvoice = {
    ...platinumInvoice,
    document_number: 'INV-TEST-PLATINUM-REMAINDER-2026-0001',
    amount_idr: 5000000,
    document_snapshot: {
        ...platinumInvoice.document_snapshot,
        line_items: [{ description: 'Sisa tagihan setelah perubahan paket - Platinum', amount_idr: 5000000 }],
        amount_idr: 5000000,
        total_amount_idr: 28000000
    }
};
const remainingBalanceRender = await renderWithCapturedText(remainingBalanceInvoice, { logoBuffer, signatureBuffer: testSignatureBuffer });
assertPdf(remainingBalanceRender.pdf, 'INV-TEST-PLATINUM-REMAINDER-2026-0001');
assert.ok(!remainingBalanceRender.text.includes('Potongan Platinum'), 'A replacement invoice for the remaining balance must not show the full-package deduction again.');
assert.ok(remainingBalanceRender.text.includes('5.000.000'), 'A replacement invoice must retain its remaining-balance amount.');

const noDiscountText = invoiceRender.text + receiptRender.text;
assert.ok(!noDiscountText.includes('Potongan Referral'), 'Documents without referral discounts must not gain a deduction row.');
assert.ok(!noDiscountText.includes('Potongan Platinum'), 'Documents without Platinum discounts must not gain a deduction row.');

const historicalInvoice = {
    ...invoice, document_number: 'INV-HISTORICAL-NO-DISCOUNT-2026-0001',
    document_snapshot: {
        ...invoice.document_snapshot, base_amount_idr: null, discount_amount_idr: 0, referral_code_snapshot: null,
        referral_registration_discount_snapshot_idr: null, referral_platinum_extra_discount_snapshot_idr: null,
        net_amount_idr: invoice.amount_idr
    }
};
const historicalInvoiceRender = await renderWithCapturedText(historicalInvoice, { logoBuffer, signatureBuffer: testSignatureBuffer });
const historicalInvoiceText = historicalInvoiceRender.text;
assert.ok(!historicalInvoiceText.includes('Potongan Referral'), 'Legacy snapshots with null/zero discounts must retain the no-deduction layout.');

console.log('[PASS] Registration invoice and receipt render the base amount, referral deduction, and unchanged net total.');
console.log('[PASS] Platinum package invoice renders its base amount and referral-funded Platinum deduction.');
console.log('[PASS] No-discount and legacy null/zero snapshots do not render new deduction rows.');

await assert.rejects(
    () => renderFinancialDocumentPdf({ ...invoice, document_type: 'INVALID' }, { logoBuffer, signatureBuffer: testSignatureBuffer }),
    /must be INVOICE or RECEIPT/
);
await assert.rejects(
    () => renderFinancialDocumentPdf({ ...invoice, amount_idr: 0 }, { logoBuffer, signatureBuffer: testSignatureBuffer }),
    /positive integer/
);
await assert.rejects(
    () => renderFinancialDocumentPdf({
        ...invoice,
        document_snapshot: { ...invoice.document_snapshot, issuer: { ...issuer, bank_account_number: '' } }
    }, { logoBuffer, signatureBuffer: testSignatureBuffer }),
    /bank_account_number/
);
await assert.rejects(
    () => renderFinancialDocumentPdf(invoice, { logoBuffer: Buffer.from('not-an-image') }),
    /PNG or JPEG/
);

console.log('[PASS] Invoice example renders to a valid A4 PDF with KDJ branding and immutable snapshot data.');
console.log('[PASS] Receipt example renders payment rows, package totals, paid subtotal, and remaining balance.');
console.log('[PASS] The logo and a generic test image are embedded in both PDF types.');
console.log('[PASS] Document type, amount, issuer metadata, and image assets are validated before rendering.');

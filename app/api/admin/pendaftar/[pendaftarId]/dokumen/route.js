import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import {
  getSupabaseAdmin,
  requireAdminSession,
  hasAdminPermission,
  STORAGE_BUCKET,
  createSignedStorageUrl
} from '@/lib/security';
import {
  validateApplicantDocumentMetadata,
  hasApplicantDocumentMagicBytes
} from '@/lib/applicant-document-validation.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_ADMIN_UPLOAD_ROLES = new Set(['Super Admin', 'Admin Verifikator']);

export async function POST(request, { params }) {
  let uploadedObjectPath = null;

  try {
    const auth = await requireAdminSession(request);
    if (!auth.authorized) return auth.response;

    if (!ALLOWED_ADMIN_UPLOAD_ROLES.has(auth.admin?.role) || !hasAdminPermission(auth.admin, 'dokumen.academic.review')) {
      return NextResponse.json(
        { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Hanya Super Admin dan Admin Verifikator yang dapat mengunggah dokumen paspor.' },
        { status: 403 }
      );
    }

    const { pendaftarId } = await params;
    if (typeof pendaftarId !== 'string' || !UUID_PATTERN.test(pendaftarId)) {
      return NextResponse.json({ success: false, message: 'ID pendaftar tidak valid.' }, { status: 400 });
    }

    const formData = await request.formData();
    const documentType = String(formData.get('jenis_dokumen') || 'paspor').trim().toLowerCase();
    const file = formData.get('file');

    if (documentType !== 'paspor' || !(file instanceof File)) {
      return NextResponse.json({ success: false, message: 'Endpoint ini hanya menerima dokumen paspor.' }, { status: 400 });
    }

    const fileValidation = validateApplicantDocumentMetadata(file);
    if (!fileValidation.ok) {
      return NextResponse.json(
        { success: false, code: fileValidation.code, message: fileValidation.message },
        { status: 400 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!hasApplicantDocumentMagicBytes(buffer, file.type)) {
      return NextResponse.json({ success: false, message: 'Isi file tidak sesuai deklarasi PDF/JPEG/PNG.' }, { status: 415 });
    }

    const supabase = getSupabaseAdmin();
    const { data: applicant, error: applicantError } = await supabase
      .from('pendaftar')
      .select('id, passport_status')
      .eq('id', pendaftarId)
      .maybeSingle();

    if (applicantError) throw applicantError;
    if (!applicant) {
      return NextResponse.json({ success: false, message: 'Data pendaftar tidak ditemukan.' }, { status: 404 });
    }

    const extension = fileValidation.extension;
    uploadedObjectPath = `admin-upload/${pendaftarId}/paspor/${randomUUID()}.${extension}`;
    const { error: storageError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(uploadedObjectPath, buffer, {
        contentType: file.type,
        cacheControl: '3600',
        upsert: false
      });

    if (storageError) throw storageError;

    const { data: document, error: insertError } = await supabase
      .from('dokumen_pendaftar')
      .insert({
        pendaftar_id: pendaftarId,
        jenis_dokumen: 'paspor',
        file_path: uploadedObjectPath,
        status_dokumen: 'pending',
        uploaded_by_admin_id: auth.admin.id,
        updated_at: new Date().toISOString()
      })
      .select('*')
      .single();

    if (insertError) throw insertError;

    const { error: passportStatusError } = await supabase
      .from('pendaftar')
      .update({
        passport_status: 'SUDAH_ADA',
        updated_at: new Date().toISOString()
      })
      .eq('id', pendaftarId);
    if (passportStatusError) {
      await supabase.from('dokumen_pendaftar').delete().eq('id', document.id);
      await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]);
      uploadedObjectPath = null;
      throw passportStatusError;
    }

    let signedUrl;
    try {
      signedUrl = await createSignedStorageUrl(supabase, uploadedObjectPath);
    } catch (signError) {
      await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]);
      await supabase.from('dokumen_pendaftar').delete().eq('id', document.id);
      await supabase.from('pendaftar')
        .update({ passport_status: applicant.passport_status || 'BELUM_ADA' })
        .eq('id', pendaftarId);
      uploadedObjectPath = null;
      throw signError;
    }

    uploadedObjectPath = null;
    return NextResponse.json({
      success: true,
      passport_status: 'SUDAH_ADA',
      document: { ...document, file_path: signedUrl },
      message: 'Dokumen paspor berhasil diunggah. Status paspor diperbarui dan berkas tersimpan sebagai versi baru untuk pemeriksaan.'
    });
  } catch (error) {
    if (uploadedObjectPath) {
      try {
        const supabase = getSupabaseAdmin();
        await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]);
      } catch (cleanupError) {
        console.error('[-] Admin passport orphan cleanup failed:', cleanupError?.message);
      }
    }
    console.error('[-] Error Admin passport upload:', error?.code, error?.message);
    return NextResponse.json({ success: false, message: 'Gagal mengunggah dokumen paspor.' }, { status: 500 });
  }
}

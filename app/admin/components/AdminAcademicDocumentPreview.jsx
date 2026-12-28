'use client';

import { useEffect, useState } from 'react';

function getDocumentLabel(document) {
  if (document?.jenis_dokumen === 'akta_kelahiran') return 'Akta Kelahiran';
  return String(document?.jenis_dokumen || 'Dokumen').replaceAll('_', ' ');
}

export default function AdminAcademicDocumentPreview({ document, onClose }) {
  const [previewSource, setPreviewSource] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!document?.preview_url) return undefined;

    const controller = new AbortController();
    let active = true;
    let objectUrl = '';

    (async () => {
      try {
        const response = await fetch(document.preview_url, {
          cache: 'no-store',
          signal: controller.signal
        });

        if (!response.ok) {
          throw new Error(
            response.status === 403
              ? 'Akses preview dokumen ditolak.'
              : response.status === 404
                ? 'File dokumen tidak ditemukan.'
                : 'Dokumen tidak dapat dimuat.'
          );
        }

        const blob = await response.blob();
        objectUrl = URL.createObjectURL(blob);
        if (active) setPreviewSource(objectUrl);
      } catch (previewError) {
        if (active && previewError?.name !== 'AbortError') {
          setError(previewError?.message || 'Preview dokumen gagal dimuat.');
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [document?.id, document?.preview_url]);

  if (!document) return null;

  const mimeType = document.mime_type;
  const isPdf = mimeType === 'application/pdf';
  const isImage = ['image/jpeg', 'image/png'].includes(mimeType);

  // Preview-only is a practical access restriction, not DRM: browsers cannot fully
  // prevent screenshots, saving through browser tools, or printing the displayed file.
  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/75 p-3 sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="academic-preview-title"
        className="flex max-h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <h2 id="academic-preview-title" className="truncate text-sm font-extrabold text-[#06315b]">
              Preview {getDocumentLabel(document)}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Status: {document.status_dokumen || 'Tidak diketahui'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup preview"
            className="shrink-0 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            Tutup
          </button>
        </header>

        <div className="relative min-h-[45dvh] flex-1 overflow-auto bg-slate-100">
          {loading && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-100 text-sm font-semibold text-slate-500">
              Memuat preview dokumen...
            </div>
          )}

          {error && (
            <div role="alert" className="flex min-h-[45dvh] items-center justify-center p-6 text-center text-sm font-semibold text-rose-700">
              {error}
            </div>
          )}

          {!loading && !error && previewSource && isPdf && (
            <iframe
              title={`Preview ${getDocumentLabel(document)}`}
              src={`${previewSource}#toolbar=0&navpanes=0`}
              className="h-[76dvh] min-h-[45dvh] w-full border-0 bg-white"
              onContextMenu={(event) => event.preventDefault()}
            />
          )}

          {!loading && !error && previewSource && isImage && (
            <div className="flex min-h-[45dvh] items-center justify-center p-4">
              {/* Protected Blob URL: Next/Image optimization is not applicable here. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewSource}
                alt={`Preview ${getDocumentLabel(document)}`}
                onContextMenu={(event) => event.preventDefault()}
                className="max-h-[76dvh] max-w-full select-none object-contain"
                draggable="false"
              />
            </div>
          )}

          {!loading && !error && previewSource && !isPdf && !isImage && (
            <div role="alert" className="flex min-h-[45dvh] items-center justify-center p-6 text-center text-sm font-semibold text-rose-700">
              MIME dokumen tidak didukung untuk preview.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

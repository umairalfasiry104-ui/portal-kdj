/** @type {import('next').NextConfig} */
const nextConfig = {
  /* config options here */
  devIndicators: false,
  experimental: {
    agentUpgrade: 'security',
  },
  cacheComponents: true,
  outputFileTracingIncludes: {
    '/api/admin/financial-documents/prerender': ['./public/kdj-logo.png'],
    '/api/internal/financial-documents/render': ['./public/kdj-logo.png'],
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-XSS-Protection', value: '1; mode=block' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }
        ]
      },
      {
        // Narrow exception: the authenticated same-origin academic preview is embedded by /admin.
        source: '/api/admin/pendaftar/:pendaftarId/dokumen/:documentId/preview',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" }
        ]
      }
    ];
  }
};

export default nextConfig;
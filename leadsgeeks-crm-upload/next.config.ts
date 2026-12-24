import type { NextConfig } from "next";

const securityHeaders = [
  // nobody may show the CRM inside a frame on another site (clickjacking)
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
];

const nextConfig: NextConfig = {
  // Internal, fully authenticated app: every page depends on the signed-in user,
  // so the classic per-request rendering model is simpler than Cache Components.
  cacheComponents: false,
  poweredByHeader: false,
  experimental: {
    // the client import spreadsheet is sent to a server action (report PDFs go straight to storage instead).
    // Vercel itself caps a request at about 4.5 MB.
    serverActions: { bodySizeLimit: "25mb" },
    // Going back to a page seen in the last 30 seconds shows it at once from the browser's memory. Every save
    // calls revalidatePath, which clears that memory for the person who saved; signing out clears it all.
    staleTimes: { dynamic: 30 },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

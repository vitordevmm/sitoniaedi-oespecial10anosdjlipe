import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  serverExternalPackages: ["firebase-admin", "@google-cloud/firestore"],
  outputFileTracingIncludes: {
    "/api/**": ["./public/assets/logos/logo-sintonia-360-escrita.png", "./public/assets/logos/logo-especial-10-anos-lipe.svg", "./public/assets/logos/logo-ghve-branca.svg", "./public/assets/logos/logo-rl-producoes.svg"],
  },
  cacheComponents: true,
  partialPrefetching: true,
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

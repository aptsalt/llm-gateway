/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  // The repo root has its own lockfile; pin the dashboard as the project root.
  turbopack: { root: __dirname },
  outputFileTracingRoot: __dirname,
};

module.exports = nextConfig;

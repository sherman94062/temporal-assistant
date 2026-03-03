/** @type {import('next').NextConfig} */
const nextConfig = {
  // mermaid is only imported client-side (inside useEffect), no server bundle needed
  experimental: {
    serverComponentsExternalPackages: ['mermaid'],
  },
};

module.exports = nextConfig;

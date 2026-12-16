import type { NextConfig } from 'next';

const config: NextConfig = {
  // The sponsorship packet (a PDF of ~6 MB) is uploaded through a server action; the default limit is 1 MB.
  experimental: { serverActions: { bodySizeLimit: '20mb' } },
};

export default config;

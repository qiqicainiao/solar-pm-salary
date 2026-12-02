import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'static',
  site: 'https://solarpmlab.com',
  build: { format: 'file' },
});

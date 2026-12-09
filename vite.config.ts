import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 5273,
    host: true,
  },
  build: {
    target: 'es2022',
  },
});

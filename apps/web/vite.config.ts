import '../../scripts/resources.ts';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(() => {
  const { PORT = '3000' } = process.env;
  const target = 'http://127.0.0.1:' + PORT;
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      strictPort: true,
      proxy: { '/healthz': target, '/readyz': target, '/api': target, '/mcp': target },
    },
  };
});

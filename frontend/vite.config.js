import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
    worker: { format: 'es' },
    plugins: [react()],
    server: {
        port: 5173,
    },
    optimizeDeps: {
        include: ['react-plotly.js/factory', 'plotly.js-cartesian-dist-min'],
    },
});

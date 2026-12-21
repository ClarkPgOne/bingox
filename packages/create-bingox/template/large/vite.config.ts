import { defineConfig } from 'vite'
import bingox from '@bingox/vite-plugin'

export default defineConfig({
  plugins: [bingox({ hot: true })],
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        admin: 'admin.html',
      },
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/bingox/') || id.includes('/node_modules/@bingox/'))
            return 'bingox-runtime'
        },
      },
    },
  },
})

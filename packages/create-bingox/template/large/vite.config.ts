import { defineConfig } from 'vite'
import bingox from '@bingox/vite-plugin'

export default defineConfig({
  plugins: [bingox({ hot: true })],
  build: {
    rollupOptions: {
      input: 'index.html',
    },
  },
})

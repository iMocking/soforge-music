import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// 端口唯一来源是 config/；读不到就报错，避免回落默认端口与各端口的规划值（9000–9004）串台。
// 与 apps/console/vite.config.ts 保持同一实现：按「文件优先、键名其次」遍历，overlay 说了算。
function readPort(keys: string[]): number {
  for (const rel of ['../../config/config.local.yaml', '../../config/config.yaml']) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const key of keys) {
      const match = text.match(new RegExp(`^\\s*${key}:\\s*(\\d+)\\s*(?:#.*)?$`, 'm'));
      if (match) return Number(match[1]);
    }
  }
  throw new Error(`config/ 中缺少有效的 app.${keys.join('/')} 端口配置`);
}

// apps/web 对应 config.yaml 的 app.webport；后端地址取 app.apiport，
// 别写死数字——apiport 能被 config.local.yaml 或 SOFORGE_API_PORT 挪走（历史上就挪到过 9002），
// 写死只会让代理静默指向别人。
const webPort = readPort(['webport']);
const apiPort = readPort(['apiport']);

export default defineConfig({
  plugins: [react()],
  server: {
    port: webPort,
    // 端口被占时宁可启动失败，也不要静默往后挪一位：config 里 apiport 就紧跟在 webport
    // 后面，挪上去等于把上面的 /api 代理指向 vite 自己——表现为所有接口 500 或空响应，
    // 比「端口冲突」这句直白报错难查得多。
    strictPort: true,
    open: true,
    proxy: {
      // 走相对路径同源，省掉前端的 CORS 与部署域名差异。
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: webPort,
    open: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
  },
});

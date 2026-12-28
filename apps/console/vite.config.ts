import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 与 apps/web 同一规矩：端口唯一来源是 config/，读不到就报错，不回落 vite 默认 5173。
// 槽位正名是 adminport（与 Go 侧 App.AdminPort 同名，config.yaml 与本机覆盖都用它）；
// consoleport 留在遍历列表里只为兼容旧的本机文件。按「文件优先、键名其次」走，保证 overlay 说了算。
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

// apps/console 对应 app.adminport（旧名 consoleport 仍被 readPort 接受）；后端地址取 app.apiport。
const consolePort = readPort(['consoleport', 'adminport']);
const apiPort = readPort(['apiport']);

export default defineConfig({
  plugins: [react()],
  server: {
    port: consolePort,
    // 同 apps/web：adminport 后面就是 desktopport，静默挪位会让 /api 代理指向自己。
    strictPort: true,
    proxy: {
      // 后台同样走相对路径同源，避免为它单独开 CORS 白名单。
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: consolePort,
  },
});

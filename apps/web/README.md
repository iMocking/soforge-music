# @soforge/web

SoForge Music 播放器与设计规范总览板的前端 workspace（React 19 + Vite 7 + TypeScript + Zustand + React Router）。

完整说明、设计迁移说明、路由组织（Vue Router 风格集中式路由表，位于 `src/router/`）、命令与范围清单见仓库根目录 [README.md](../../README.md)。

```bash
# 在仓库根目录运行
npm run dev        # 端口读自 config/ 的 app.webport（当前 http://localhost:9001）；/ 播放器，/showcase 规范板
                   # /api 由 vite 代理转发到 config 的 app.apiport（当前 9000）；接口清单见仓库根 README
npm run build
npm run preview
npm run lint
npm run typecheck
npm test
```

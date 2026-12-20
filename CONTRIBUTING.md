# 参与贡献

欢迎提 Issue 和 PR。这个项目长期由人类 + AI 协作者共同维护，下面是一些约定，照着做能省下很多来回。

## 环境

- Windows 10/11 x64（主目标平台）
- Node.js 20+（CI 用 20，本地 22/26 也可）
- Java 21（测试启动功能用；一键包自带精简 Java）
- 建议 `npm ci` 安装依赖，避免锁文件漂移

```powershell
npm ci
npm start        # 开发模式
npm run check    # 语法检查（提交前必跑）
npm run build    # 出 Windows 安装版 + 绿色版
```

## 代码结构约定

- 主进程只做「窗口 + IPC 注册」，业务逻辑放 `app/core/*.js`，每个模块一个职责（启动、下载、版本、联机、更新…）
- IPC 统一用 `ipcMain.handle` + `wrap(fn)`，返回 `{ ok, data }` / `{ ok: false, error }`；错误信息要写人话，能指导用户下一步
- 长任务通过 `sendEvent({ type, ... })` 推进度，事件名用 `模块-动作`（如 `launch-stage`、`download-progress`）
- 渲染层页面在 `app/renderer/js/pages/*.js`，导出 `mount(container, ctx)`，返回 `{ onEvent, destroy }`
- 不要在前端写死版本号，用 `settings:get` 里的 `version`
- 新增用户可见文案用中文，术语要玩家能看懂（不要「共享目录」这种）

## 提交

- 提交信息用 [Conventional Commits](https://www.conventionalcommits.org/)：`feat:` / `fix:` / `docs:` / `chore:` / `refactor:` / `perf:`
- 一个提交只做一件事，附带必要的说明（为什么改，不只是改了什么）
- 改了用户可见行为，记得更新 `CHANGELOG.md` 的 `Unreleased` 段

## PR 要求

1. `npm run check` 通过
2. 改了启动 / 下载 / 联机逻辑的，写清**怎么验证的**（最好附日志片段或截图）
3. 涉及界面的，附改动前后截图
4. 不要混入无关格式化、不要提交 `dist/`、`node_modules/`、`.minecraft/`、个人配置

## Issue 要求

- Bug 请用 Bug 模板，必须带：SSCL 版本号、Windows 版本、Java 版本与路径、**启动日志路径**（`<游戏目录>/logs/sscl-<版本>-<时间>.log`）、复现步骤
- 崩溃类问题请附 `crash-reports` 里最新报告的头部（`Description:` 那几行）
- 功能建议请说明使用场景，而不只是「加个 XX」

## 分支与发布

- `main` 始终保持可发布；功能分支 `feat/xxx`，修复分支 `fix/xxx`
- 发布流程见 [docs/发布流程.md](docs/发布流程.md)，版本号只在 `package.json` 改一处

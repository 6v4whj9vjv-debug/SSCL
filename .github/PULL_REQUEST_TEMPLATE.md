## 改动说明

<!-- 这个 PR 解决什么问题 / 加了什么，一两句说清 -->

## 影响范围

- [ ] 启动流程（`app/core/launcher.js`、`app/main.js`）
- [ ] 下载 / 版本 / 依赖补全（`download.js`、`versions.js`）
- [ ] 内容面板（`contenthub.js`、`pages/modpanel.js`）
- [ ] 联机（`relay*.js`、`linkup.js`）
- [ ] 界面 / 样式
- [ ] 打包 / CI / 文档

## 怎么验证的

<!-- 必填：命令、操作步骤、日志片段或截图 -->

```powershell
npm run check
# 例如：npm start 后启动 neoforge-21.1.268，五步走完并进入游戏
```

## 检查项

- [ ] `npm run check` 通过
- [ ] 改了用户可见行为，已更新 `CHANGELOG.md`（Unreleased 段）
- [ ] 没有提交 `dist/`、`node_modules/`、`.minecraft/`、个人配置
- [ ] 版本号没有被手改（发版时才改 `package.json` 一处）

## 截图

<!-- 界面改动请附前后对比 -->

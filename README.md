# SSCL

一个干净、无广告的 Minecraft 启动器：版本管理、整合包、模组/资源包/光影/地图下载、联机大厅、一键安装包，全部内置，不塞推广位。

- 当前版本：**0.1.6**
- 平台：Windows 10/11（x64）
- 协议：[MIT](LICENSE)

[![CI](https://github.com/6v4whj9vjv-debug/SSCL/actions/workflows/ci.yml/badge.svg)](https://github.com/6v4whj9vjv-debug/SSCL/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/6v4whj9vjv-debug/SSCL?label=release)](https://github.com/6v4whj9vjv-debug/SSCL/releases/latest)

![首页](docs/screenshots/home.png)

## 功能

**版本与启动**
- 自动认启动器旁边的 `.minecraft`，也能一键切到本机其他游戏目录
- 支持原版 / NeoForge / Forge / Fabric / Quilt，`inheritsFrom` 自动合并
- 启动过程分阶段可视化：检查文件 → Java → 读模组 → 启动进程 → 等待窗口，黑屏期间能看到「正在加载 N 个模组 / 内存 X MB」
- 进入游戏后右下角常驻运行卡片：运行时长、模组数、内存、PID，可查看日志／停止／收起
- 内存填写超过物理内存会被拦下；内置内存推荐与 JVM 预设（G1GC / 低内存 / 低延迟）
- 崩溃时给出退出码、崩溃原因、崩溃报告路径，可直接打开
- 默认一次点击直接进档（MC 1.20+ 自动进入最近存档，可关闭 / 可指定存档），启动中可取消，进程树整体管理

**整合包与内容**
- 版本隔离：每个实例可以独立 `mods`/`saves`，也可与全局共用；界面上直接显示模组归属与数量
- 一键切换隔离（切换时把根目录模组复制进实例，不删原文件）
- 资源面板双源：Modrinth + CurseForge（走 MCIM 国内镜像），类型覆盖整合包 / 模组 / 光影包 / 资源包 / 数据包 / 世界地图
- 安装目标可选任意已有实例，安装前显示落点路径与隔离方式，装完回读数量确认
- 下载器：多源择优、连续失败自动切源、大文件 16MB 分片并发、已存在文件跳过、失败项单独重试

**联机**
- 邀请链接 `sscl://join?code=XXXX`，点开直接进房间
- 房间大厅、主机房间码、模组指纹比对（缺哪个／多哪个／版本不一致）
- 自研中继：房主不需要公网 IP，走中继服务器转发（需自行部署或使用公共实例，见 FAQ）

**其它**
- 检查更新：默认读取本仓库 Releases，支持 GitHub 仓库地址或静态 JSON，失败会说明原因
- 离线账户 / 微软账户登录、皮肤与披风、皮肤预览
- 支持中文界面、自定义背景强度、启动动画开关

## 截图

| 首页 | 游戏版本 |
| --- | --- |
| ![首页](docs/screenshots/home.png) | ![版本](docs/screenshots/versions.png) |

| 资源面板 | 联机 |
| --- | --- |
| ![资源](docs/screenshots/explore.png) | ![联机](docs/screenshots/linkup.png) |

| 设置与检查更新 | 首次启动向导（一键包） |
| --- | --- |
| ![设置](docs/screenshots/settings.png) | ![向导](docs/screenshots/setup.png) |

## 安装

两种安装包都在 [Releases](https://github.com/6v4whj9vjv-debug/SSCL/releases/latest)：

| 包 | 用途 | 说明 |
| --- | --- | --- |
| `SSCL-<版本>-setup.exe` | 普通安装版 | 需要本机已有 Java 21 与游戏文件，安装后建桌面快捷方式，约 120 MB |
| `SSCL-<版本>-portable.exe` | 绿色版 | 免安装，双击即用，适合放 U 盘 |
| `SSCL-<版本>-full-setup.exe` | **一键包（离线环境包）** | 内置启动器 + jlink 精简 Java 21 + 1.21.1/NeoForge 版本文件 + `libraries` + 自研模组，约 330 MB。**对方机器不用装 Java、不用配游戏目录**，首次启动只需联网补 assets（约 790 MB，可重试）或提前放好资源文件 |

一键包流程：双击 → 选安装目录（默认 `D:\SSCL`）→ 首次启动填离线昵称（默认 Steve）→ 自动补文件（有进度、失败可重试）→ 点开始游戏。

> 未签名说明：安装包和 exe 都没有代码签名证书，Windows SmartScreen 会提示「未知发布者」，点「更多信息 → 仍要运行」即可。

## 从源码运行

```powershell
npm ci            # 或 npm install
npm start         # 开发模式启动
npm run check     # 语法检查（CI 也跑这个）
npm test          # 单元测试 + CLI 端到端启动测试（无 JDK 21 时跳过端到端）
npm run build     # 打包 Windows 安装版 + 绿色版到 dist\
npm run build:offline  # 生成一键包（需要本机已有可用的 .minecraft 与 JDK 21）
```

打包脚本会自动使用 npmmirror 镜像与本地缓存（默认 `D:\开发缓存`，可用 `SSCL_CACHE_ROOT` 覆盖），打包成功后重建桌面快捷方式并清理旧版本产物。

## 命令行（CLI）

`cli.js` 与 GUI 共用同一套配置（`<数据目录>\sscl.json`）、游戏目录解析（`app/core/gamedir.js`）和快速进档规则（`app/core/quickplay.js`），适合脚本 / 排障 / 调模组 / 不想开窗口时启动游戏。每个命令都支持 `--help`。

### 调模组三轮循环（Quickstart）

改代码 → 构建并拷 jar → 一键后台启动进指定存档与世界 → 看日志 / 截图 → 结束游戏：

```powershell
# 1) 改完 mod 后编译，把 jar 拷进该版本实际读取的 mods 目录（版本隔离实例：.minecraft\versions\<版本>\mods；共用实例：.minecraft\mods）
gradlew build; Copy-Item build\libs\*.jar "D:\我的世界\我的世界启动器\.minecraft\mods\" -Force   # 若为版本隔离实例，换成 ...\.minecraft\versions\<版本>\mods\
# 2) 后台启动并直接进入指定存档（窗口对齐 PCL2 的 1080×606；--game-dir 成功启动后会自动记住，下次可省略）
node cli.js launch neoforge-21.1.268 --game-dir "D:\我的世界\我的世界启动器\.minecraft" --quick-play "新的世界" --width 1080 --height 606
# 3) 调试：看关键日志 / 列出进程 / 改完重启 / 结束
node cli.js logs --follow          # 持续跟踪 latest.log 的 ERROR / 加载失败 / STAGE 等关键行；游戏退出后自动结束
node cli.js status                 # 正在运行的游戏 PID、窗口标题、存活时间、存档
node cli.js launch neoforge-21.1.268 --restart   # 同实例或同存档已在运行时，先结束旧进程再启动
node cli.js kill                   # 结束当前游戏目录下运行中的游戏（或 kill <版本id> / --all）
```

### 常用命令

```powershell
node cli.js config                      # 先看当前生效的数据目录 / 配置文件 / 游戏目录及其来源
node cli.js config set gameDir "D:\我的世界\我的世界启动器\.minecraft"   # 保存游戏目录，以后不用再带 --game-dir
node cli.js list                        # 列出当前游戏目录里的版本（会标明「正在列的是: <实际生效目录>」）
node cli.js list --game-dir "D:\我的世界\我的世界启动器"
node cli.js launch 1.21.1               # 后台启动并立即返回，默认与 GUI 一样直接进最近存档
node cli.js launch 1.21.1 --wait        # 前台运行、实时输出日志，直到游戏退出并返回退出码
node cli.js launch 1.21.1 --quick-play "新的世界"   # 指定存档；存档不存在会列出可选存档
node cli.js launch 1.21.1 --no-quick-play            # 这次停在主菜单
node cli.js launch 1.21.1 --restart                  # 同实例/同存档已在运行时先结束旧进程再启动
node cli.js launch 1.21.1 --width 1080 --height 606  # 直接指定游戏窗口像素尺寸（320–10000）
node cli.js launch 1.21.1 --memory 4096 --java "C:\Program Files\Java\jdk-21\bin\java.exe"
node cli.js status [--json]             # 列出 SSCL 启动的游戏：PID / 窗口标题 / 存活时间 / 存档 / 日志路径
node cli.js kill [版本id|--pid N|--all]  # 结束正在运行的游戏
node cli.js logs [版本id]                # 查看 latest.log 的关键行（--filter all 看全部，--filter 正则 自定义）
node cli.js logs --follow                # 持续跟踪追加的关键行；游戏退出后自动停止
node cli.js logs --list                  # 列出所有找到的 latest.log 及大小/修改时间
node cli.js doctor 1.21.1               # 检查依赖与 Java 版本
```

- `--game-dir` 可写在任意命令后，临时覆盖配置并自动下钻到含 `versions` 的 `.minecraft`。`launch` **成功启动后会把这次 `--game-dir` 保存到 `sscl.json`**（与 GUI 手选目录同一语义），下次 `list` / `launch` / `status` 不用再输入；只想临时看某个目录可用 `list --game-dir`，不会改写配置。
- 不带 `--wait` 时游戏进程脱离终端，关掉终端游戏也不会退出；CLI 启动记录在 `<数据目录>\logs\cli`（含完整启动命令行），本次运行账本在 `<数据目录>\cli-runs.json`。游戏自身日志在实例或游戏目录的 `logs\latest.log`。
- **互斥**：`launch` 前会检查系统里正在运行的游戏进程。同一实例（同版本同工作目录）或同一存档已在运行时拒绝启动，提示已在运行的 PID / 版本 / 存档 / 已运行时长；加 `--restart` 会先结束冲突进程再启动，或用 `kill`。
- `--width` / `--height` 直接作为像素传给游戏（不做 GUI 的 DPI 缩放），方便与 PCL2 等启动器保持截图尺寸一致；不传时读配置 `window.width/height`，默认 1280×800。
- `logs` 默认只显示关键行（ERROR / 异常堆栈 / 加载失败 / STAGE / 崩溃等）并去掉 ANSI 颜色码，默认最多 80 行；`--lines N` 调整行数，`--filter all` 看全部，`--filter "ERROR|WARN"` 自定义正则。`--follow` 在游戏退出日志静止后会自动结束，不会一直占着终端。
- 失败场景（版本不存在、缺 Java、缺依赖、存档不存在、参数非法、已被占用等）退出码为 1，原因和下一步命令输出到 stderr；成功为 0。
- 打包进安装版 / 绿色版的 `resources\app.asar\cli.js` 可通过 `$env:ELECTRON_RUN_AS_NODE=1; & "D:\SSCL\SSCL.exe" "D:\SSCL\resources\app.asar\cli.js" config` 运行（开发仓库里直接 `node cli.js`）。

## 常见问题

**必须装 Java 吗？**
普通安装版需要本机有 Java 21（启动器会自己找，优先真实 JDK 而不是 `javapath`）。一键包自带精简 Java，不需要另装。

**NeoForge 实例报 `Module neoforge not found`？**
NeoForge 的 `universal` / `client` jar 不在版本 json 里，是 FML 按版本号去 `libraries/net/neoforged/neoforge/<版本>/` 找的。启动器每次启动前会自检并补全；也可以到版本详情点「补全依赖」。

**联机需要公网 IP 吗？**
不需要。房主开房后会连到中继服务器，玩家凭房间码经中继转发。中继服务器需要你自己部署一台有公网 IP 的机器：

```powershell
node app/core/relay-server.js --signal 25580 --relay 25581
```

然后在「联机 → 中继设置」里填入地址和端口。中继只转发字节流，不解析游戏内容。

**游戏启动就崩、退出码是个大数字？**
那是被系统结束的进程（4294967295 已归一化为 -1）。启动器会去找 `crash-reports` 里最新的报告并弹窗，点「打开崩溃报告」就能看完整堆栈；也可以看 `<游戏目录>/logs/sscl-<版本>-<时间>.log` 的启动日志。

**下载速度慢 / 部分文件失败？**
设置里下载源改成「自动择优」或「国内镜像」；失败的文件在向导或版本详情里有「重试失败项」。

**为什么启动器要读我的 `.minecraft`？**
它只读版本、模组、存档这些文件来显示列表，不会上传任何东西；联机时的模组比对只计算文件名的哈希，不发文件内容。

## 目录结构

```
app/            主进程与渲染进程
  core/         业务逻辑（启动、下载、版本、联机、更新…）
  renderer/     界面（原生 ESM 页面）
scripts/        打包与发版脚本
test/           单元测试与 CLI 端到端测试（node:test，无额外依赖）
docs/           文档与截图
.github/        Issue/PR 模板与 Actions
```

详见 [docs/项目结构.md](docs/项目结构.md)、发版请看 [docs/发布流程.md](docs/发布流程.md)。

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。Bug 请用 Issue 模板提交，带上版本号、日志路径和复现步骤。

## 协议

本项目使用 **MIT**。理由：

- 启动器是玩家工具，希望它容易被整合包作者、服务器主二次分发和改造（MIT 只要求保留版权声明）；
- 依赖（Electron、Electron Builder 等）都是宽松协议，MIT 与它们一致，不会给下游增加额外义务；
- 如果后续需要「改了就必須开源」的强约束（例如防止闭源套壳分发），可以在 1.0 前改为 GPL-3.0，届时会在 CHANGELOG 里单独说明。

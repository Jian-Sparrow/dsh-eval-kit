# DSH 离线集成测试

使用 Node 24 和构建好的 DSH `0.3.0-rc.3` 源码。默认查找相邻的 `../deepseek-harness`，也可设置 `DSH_SOURCE`。目标目录需保留开发依赖、测试快照、`apps/web/dist` 和 Host 各包的 `lib` 产物。

在插件根目录分别运行以下命令。第一条只验证 Host 和 CLI。第二条加测 Web 入口。第三条切换到 Electron 输入路径，并复测 CLI。

```sh
node integration/run.mjs
node integration/run.mjs --web
EVAL_ELECTRON="/path/to/Electron.app/Contents/MacOS/Electron" node integration/run.mjs --electron
```

- Host 由 DSH 的 launchWebScaffold 启动，使用临时 profile 和本机回环端口。真实 Agent Loop 消费脚本化输出，实际注册和调用纯函数工具。Host 模式还验证一次无工具的评审请求，评审响应同样由脚本提供。
- CLI 连续跑两次同一题，验证首个版本通过，第二个版本失败，报告定位退化，退出码从 0 变为 1。
- Web 使用 Harness 的 Playwright 和本机缓存的 Chromium headless shell，检查「评测中心」与报告。可用 PLAYWRIGHT_BROWSERS_PATH 指向其他缓存目录。
- Electron 使用真实 Electron、DSH 前端、桌面协议和 DSH 的 forwardWebRequest。最小测试壳把 HTTP 和实时连接接到隔离的 DSH 回放 Host。测试从界面发起评测，操作真实输入框，核对两轮中文输入、一次工具执行、两轮界面正文以及最终报告。它不经过正式桌面应用的安装、登录和生产 Host 启动过程。
- 设 DSH_TEST_SCREENSHOT 为绝对 PNG 路径可保留页面快照。设 EVAL_BUNDLE_DIR 为解包目录的绝对路径，可直接测试打包产物。
- 子进程使用临时 HOME、DSH_HOME 和临时工作区。禁用 Vite 环境文件加载，固定 DSH_SNAPSHOT=replay。模型输出、评分和 Token 值是测试数据，不能用于判断真实模型的表现。

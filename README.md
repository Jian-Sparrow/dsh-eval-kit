# DSH 评测中心

`dsh-eval-kit` 是一个 DeepSeek Harness 通用评测插件。安装后从左侧「评测中心」运行用例，按版本查看失败原因、模型路由、工具轨迹、Token 消耗和 P95 用时。每条用例可指定任意已安装的 Agent 预设，也可使用当前默认预设。

## 安装

适用于 DSH 0.3 系列，从 `0.3.0-rc.3` 开始。已在 `0.3.0-rc.3` 上做集成测试。请在需要评测的 Web 或 Desktop 实例里任选一种方式安装。

- **社区插件市场** · [收录申请](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/26595) 合并并同步后，点击「更新插件市场」，搜索 `dsh-eval-kit`，核对作者 `Jian-Sparrow` 后安装。
- **DSH 自定义插件索引** · 在「插件 → 实验性插件」开启「自定义插件索引」，到「发现 → 添加索引源」粘贴下面的地址，搜索 `dsh-eval-kit` 或「评测中心」。此方式从 GitHub 获取源码并安装依赖。
- **本地安装** · 下载 [v0.1.0 安装包](https://github.com/Jian-Sparrow/dsh-eval-kit/releases/download/v0.1.0/dsh-eval-kit-0.1.0.tgz)，在插件管理器选择本地安装包。安装包已包含 Playwright Core。

```text
https://raw.githubusercontent.com/Jian-Sparrow/dsh-eval-kit/main/index.json
```

如果无法访问 GitHub 原始文件，可以改用 [jsDelivr 上的同一索引](https://cdn.jsdelivr.net/gh/Jian-Sparrow/dsh-eval-kit@main/index.json)。已配置 GitHub SSH 的用户也可直接添加以下 Git 索引源。索引读取和插件下载是两个步骤，下载遇到网络超时可改用本地安装包。

```text
git+ssh://git@github.com/Jian-Sparrow/dsh-eval-kit.git
```

## 界面预览

![Agent 集成评测配置与回放报告](docs/evaluation.png)

<details>
<summary>查看 Desktop E2E 回放报告</summary>

![桌面端两轮对话与工具调用结果](docs/electron-report.png)

</details>

## 先跑一次

建议使用专用测试实例。每次运行都会使用当前模型、工具和权限，可能产生真实费用或外部操作。临时工作目录只隔离各次运行的文件，无法隔离账号、插件全局状态、网络或外部系统。只导入可信用例，使用测试凭据和受限工具权限。

### Web 和自动化回归

也可用 DSH CLI 创建单独的 Web 测试实例。把下载的安装包放在当前目录，再执行以下命令。

```sh
export DSH_HOME="$HOME/.dsh-eval-web"
dsh web --dump-config
dsh plugin --profile web add "$PWD/dsh-eval-kit-0.1.0.tgz"
dsh web --no-open
```

请确保被测插件已经在同一个 profile 中启用，且模型可用。若从源码链接本插件目录，先在该目录执行 `npm ci`，无需编译。

1. 左侧打开「评测中心」，保留默认的「Agent 集成」和示例用例，输入基线版本标记，例如 `v1-abc123`。点击「运行评测」。
2. 在这个测试实例中升级被测版本，按需重启。版本标记仅用于识别报告，插件不会代为切换代码、插件版本或模型。
3. 打开历史报告，点击「使用这组用例」，再在「对比基线」选框选择上次运行，填写新版标记并运行。展开逐题记录查看回答、工具及失败原因。
4. 编辑用例时保持每题 ID 唯一。对开放式问答可使用 [语义评分示例](examples/rubric.json)，对稳定的功能要求优先使用 [确定性示例](examples/smoke.json)。

### Desktop E2E

目标版本的 Electron 桌面与 Web 维护独立 profile。请借助桌面插件管理器安装相同的评测包及被测插件。也可以先初始化桌面 profile，完全退出该实例，再用 **Desktop 自带的 dsh** 运行以下命令。npm 的 dsh 不能管理桌面 profile。

```sh
dsh plugin --profile desktop add /absolute/path/to/dsh-eval-kit-0.1.0.tgz
```

本插件使用 Playwright 连接一个已经打开的、专用的本地测试窗口。源码开发版支持下面的隔离启动方式。在 Harness 源码目录执行，首次启动即采用这组环境变量，安装和重启保持相同的目录。

```sh
export DSH_HOME="$HOME/.dsh-eval-desktop"
export DSH_DESKTOP_USER_DATA_DIR="$HOME/.dsh-eval-electron"
export DSH_DESKTOP_RENDERER_DEBUG_PORT=19222
export DSH_EVAL_CDP_PORT=19222
export DSH_DESKTOP_OPEN_DEVTOOLS=0
pnpm run start:desktop
```

上述命令使用已经构建的桌面产物和 Electron。需要构建时用 `pnpm run dev:desktop`。仅在测试机启用调试端口，保持回环地址，不向外网开放。若发行包未暴露 CDP，请用开发版执行。未开启调试时仍可在桌面使用 Agent 集成模式。

进入「评测中心」选择 Desktop E2E，设置版本和用例，点击「运行评测」。运行会切到新测试会话并操作输入框，期间请勿干预窗口。完成后返回评测中心查看结果。测试实例、当前会话、输入焦点或草稿条件不符会停止该样本。不会代用户批准工具请求。

## 两种执行方式

| 环节 | Agent 集成 | Desktop E2E |
| --- | --- | --- |
| 发送 | Host 直接调用 sessionController.prompt | Playwright 聚焦真实输入框，插入文本并按 Enter |
| 环境 | Web 或 Desktop，独立会话与临时目录 | 同一测试实例的 Electron 窗口，另注册新工作区 |
| 完成判据 | 当前提交与用户事件匹配、会话 idle、当前轮完成且有最终文本 | 同一套后台证据，另核对该会话、轮次和步骤已显示非空正文 |
| 内容评分 | 最终助手文本 | 同时检查后台文本和界面正文，语义评审使用用户能看到的正文 |
| 适用范围 | 每次迭代全量回归 | 发布前抽查关键输入、渲染、会话与工具链路 |

两种模式均经过真实 Agent Loop。每次重复都创建新会话，同一用例的各轮共享上下文。Desktop 通过接口准备会话和预设，覆盖发消息和回读正文，不覆盖安装向导、登录和手动点选预设。任一模式均不会为了得到通过结果自动重试。

## 编写用例

```json
{
  "name": "结构化输出",
  "trials": 3,
  "timeoutMs": 120000,
  "cases": [
    {
      "id": "sort",
      "prompts": ["把 3、1、2 升序排列。只输出 JSON 数组，不加代码围栏。"],
      "expect": {
        "jsonEquals": [1, 2, 3],
        "maxToolCalls": 0,
        "maxDurationMs": 30000
      }
    }
  ]
}
```

用例级 `agentPreset` 填 DSH 实际预设 ID，省略使用默认预设。每题 1 至 20 条 prompts，按顺序发送。每套用例的 trials 默认为 1，上限 20。总样本数至多 500，提交体最多 512 KiB。timeoutMs 适用于每轮及单独的建会话和语义评审步骤，默认 120 秒。桌面连接、发送和回读各有 15 秒上限。每个 Host 同时只执行一个评测任务。

| expect 字段 | 判断方式 |
| --- | --- |
| equals | 去掉最终回答首尾空白后精确匹配，区分大小写 |
| contains / excludes | 字符串数组，最终回答应包含全部指定文本或排除所有指定文本 |
| jsonEquals | 解析整个最终回答，严格比较 JSON 类型与内容，忽略对象键顺序 |
| requireTools | 名称数组，每个工具须至少成功一次 |
| forbidTools | 名称数组，调用失败也视为触发 |
| maxToolCalls | 各轮调用总数上限，包括外层工具和 PTC 内层调用 |
| maxDurationMs / maxTokens | 全部轮次用时之和、Agent 模型用量之和的上限 |
| rubric | 开放式评分标准，配合套件级 judge.provider、judge.model 和 judge.minScore 使用 |

每条用例必须至少有一个断言，所有断言同时满足才通过。工具统计限于本会话事件，包括原生调用和 PTC 分派，无法推断独立进程或其他子会话未上报的工具。当前支持文本输入和文本回答，不校验文件产物、图片、任意 UI 操作或交互式审批。

**语义评审默认关闭。** 启用后，规则全部通过才发起额外的 DSH 模型请求。模型必须已在 Host 注册。评分标准及每轮问答会发送给所选评审模型。评审没有工具，不接收隐藏思考和工具参数。报告单列 0–100 分、简短理由和评审 Token。输出格式错误或请求失败计为执行错误。先用人工标注样本核对评分标准和模型，避免把一次自动打分当成事实正确性的证明。

## 自动化与结果

CLI 面向独立的本地 DSH Web 实例。把该测试实例输出的完整启动 URL 通过私密环境变量 `DSH_EVAL_WEB_URL` 提供给 CLI，避免把带 token 的 URL 写入仓库或构建日志。报告输出到标准输出，运行 ID 写入标准错误。在本插件根目录执行以下命令。

```sh
node bin/eval.js examples/smoke.json v1 > baseline.json
# 切换被测版本并重新配置本地测试实例的启动 URL
node bin/eval.js examples/smoke.json v2 "$(node -p "require('./baseline.json').id")" > candidate.json
```

退出码 0 表示全部通过，1 表示存在断言失败，2 表示运行、评审、配置或连接异常。默认采用严格的全通过要求，基线用于说明变化。报告只在同模式、同用例集和相同评测参数下做比较，执行错误或取消的运行不能作为基线。不同模型、权限、工具配置仍可能影响结果，请主动固定它们。比较展示每题通过次数变化，未做统计显著性检验。重要场景建议重复运行并复核有变化的题目。

通过率为通过的样本数除以已执行的样本数，含执行错误。P95 取已完成评分的样本中各轮用时之和的第 95 百分位，不含建会话或评审用时。缺失用量时显示未知，设置 Token 上限且无法计量时标为执行错误。

报告保存在 `$DSH_HOME/eval/runs/`，默认位于 `~/.dsh/eval/runs/`。界面可选最近 20 份报告。报告包含完整用例、回答、工具名称与状态等信息，按敏感测试数据保管。DSH 会话、Desktop 工作区记录和临时目录会保留以便排查，使用独立的测试环境便于集中清理。评测代码不修改 DSH 核心，也不向 Agent 注册评测工具。

## 开发与验证

用 Node 24 执行 `npm ci` 和 `npm test`。完整回放与桌面验证见 [离线集成测试](integration/README.md)。执行 `npm run pack:release` 在 `dist/` 下构建含 playwright-core 的离线安装包。Electron、浏览器二进制和集成测试不随包分发。

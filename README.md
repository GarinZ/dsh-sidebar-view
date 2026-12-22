<p align="center">
  <img src="https://raw.githubusercontent.com/GarinZ/dsh-sidebar-view/main/icon.svg" width="64" height="64" alt="Sidebar View 图标">
</p>

# dsh-sidebar-view

简体中文 | [English](README.en.md)

[![npm](https://img.shields.io/npm/v/dsh-sidebar-view)](https://www.npmjs.com/package/dsh-sidebar-view)
[![license](https://img.shields.io/npm/l/dsh-sidebar-view)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.4-4f46e5)](https://github.com/deepseek-ai)

**给 DeepSeek Harness 的会话列表加上原生没有的按仓库、按时间、按标签分组，以及按状态筛选。**

同时开五六个会话、隔天再回来的时候，原生侧栏只按工作区堆着，你得自己一行行找回「昨天那个改 CI 的」。
这个插件会把同一仓库的主 checkout 与 git worktree 收成两层，也会按时间、按标签重排，
再加一排带计数的状态 Tab——一眼看到哪个在跑、哪个跑完了还没看。

它主要改动侧栏的呈现层——一种界面增强（UI add-on），不碰会话数据、不接管搜索。侧栏本身不写工作区存储；工作区写入只来自默认开启的 `workspace_manage` Agent 工具（仅在 Agent 明确调用时经宿主官方注册表增改删移登记，不创建或导入会话、不删目录）和下面那个默认关闭的对账开关（只删除目录已经不存在的注册记录，不删目录、不删会话）。界面哪一步出错都退回原生界面。

![三个视图：视图选项菜单、按时间分组、单列表](https://raw.githubusercontent.com/GarinZ/dsh-sidebar-view/main/docs/screenshots/overview.png)

*① 视图选项里多出的「按时间」　② 置顶 → 今天 → 昨天 → 本周，桶头带行数与折叠　③ 单列表跨项目平铺，可选在行尾标出工作区*

## 功能

- **按仓库分组（默认）**：视图选项里多出「按仓库」，用来收拢 git worktree。插件读取每个工作区的 `.git`：主 checkout 作父行，同一仓库的 worktree 作子行缩进一级挂在下面；子行显示目录名，hover 时能看到 `worktree · <分支>`。只有当主 checkout 也已注册进 DSH、且同一仓库至少有两个工作区时才聚合；单个工作区、非 git 目录或读不到 `.git` 时保持平铺。切到别的分组后会记住你的选择，不再自动切回。
- **按时间分组**：视图选项里多出一种分组「按时间」。范围是 `置顶 → 今天 → 昨天 → 本周（周一起算）→ 更早`，空桶自动隐藏；桶头带行数与折叠三角，可以整段收起。
- **跨项目平铺**：时间视图不看工作区边界，所有项目的会话混在一条时间轴上，行尾可以标出所属工作区（`atlas-web`、`infra`……），不用点开就知道来自哪个项目。
- **按标签分组**：视图选项里多出一种分组「按标签」，把打了同一个标签的会话收拢在一起，标签头带颜色点与行数，未打标签的会话收在最后的「无标签」组里，空组自动隐藏。
- **状态 Tab**：标题下面一排 `全部 / 运行中 / 待确认 / 待查看`，带实时计数。六种分组方式（按工作区 / 按工作区树 / 按仓库 / 单列表 / 按时间 / 按标签）都生效，过滤后为空的组和桶自动消失。
- **隐藏空工作区**：视图选项里新增「隐藏空工作区」开关，隐藏没有任何可见会话的工作区表头。按工作区树和按仓库分组时，如果某个空工作区只是有会话的子工作区的结构父级，它会保留下来，避免子工作区被提升成根行；当前正在编辑的空白会话所在工作区也不会被隐藏。需要恢复时回到「视图选项」关闭这个开关。开关只影响侧栏视图，工作区仍留在宿主注册表和工作区选择器里，不会被删除；判断「空」时遵循当前的归档筛选。
- **字号与工作区名**：视图选项里能切三档字号 `小 12px / 标准 14px / 大 16px`（标准一档与 DSH 原生标题一致）。字号是一套密度，不只是一层字形：行高跟着走 `24 / 28 / 32px`、行间距 `1 / 2 / 3px`，工作区行、会话行、桶头、计数与时间戳同步缩放，小档一屏比标准多出三行左右。还有「显示工作区名称」开关，打开后单列表与按时间的行尾会标出归属，按工作区视图不加（表头本来就是工作区名）。两种树视图（按工作区树、按仓库）里会话行会比工作区表头多缩进一级，能直接看出会话属于哪个工作区。
- **工作区前缀图标**：右键工作区选「工作区图标」，166 个 Emoji 按工作 / 技术 / 自然 / 生活分组平铺，也可以切到「图标」用 207 个线性图标并支持搜索（`rock`、`folder`、`code`……）。不设置就用原来的文件夹图标，对话框里随时「恢复默认」。
- **标签**：右键会话选「标签」，在行旁的小面板里挑九色之一（红 / 橙 / 琥珀 / 绿 / 青绿 / 蓝 / 紫 / 粉 / 灰）并给它起个名字，行首留白处出现一条同色短色签（3×14 px，hover card 里还能看到标签名）；面板里已有标签可以点一下直接复用。每个标签行右侧有铅笔和 ×：铅笔把该标签载入编辑器（改名、换色后保存，所有复用它的会话一起变），× 先数一遍引用数再弹确认（「使用「X」的会话：N 个。删除后，这些会话会变成无标签。」；没人使用时写「没有会话在使用「X」。」），确认后标签实体消失、绑定会话变无标签。底部「无标签」只清除当前会话的绑定，与删除标签分开。色签画在行首留白里，不占前面那 16px 状态位——完成未读的绿点、待确认、错误、运行中的转圈都还是原生那一个，两者不重叠。
- **桶内拖拽**：时间视图里可以拖动排序，但只在同一个桶内生效——跨桶松手不会改序，因为桶本身由最后更新时间决定。落点写回全局手动顺序，单列表视图的顺序同步变化。
- **Agent 工作区管理（默认开启）**：Host 半注册 `workspace_manage` 工具，Agent 可在运行中 `list / create / rename / remove / move` 工作区登记。所有改动经官方 `ctx.workspaceRegistry` 落盘并沿官方数据流广播，已打开的侧栏无需刷新、无需重启即可看到新增、改名、移除与排序。`create` 只登记已存在的绝对目录（已登记路径原样返回、`created: false`、不改标题），`rename` 要求非空且不重名，`remove` 只移除登记、保留目录与 Session，`move` 可插到 `beforeWorkspaceId` 之前或省略后置末尾。工具只管理工作区登记，不创建或导入 Session；设 `workspaceTool: false` 可关闭。
- **原生行为一个不少**：搜索（本地 + 宿主）、右键菜单、重命名、分叉、置顶、归档、手动排序、展开其余 N 个、添加工作区、工作区菜单、快捷键、收起 56px rail，全部沿用原生实现，插件只加不减。

## 它解决什么

原生的「视图选项」已经有三件事：按工作区、按工作区树、单列表（平铺），以及隐藏已归档。
缺的是时间维度和状态维度：

| 想要 | 原生 0.2.2-rc.3 | 本插件 |
| --- | --- | --- |
| 跨项目平铺 | 单列表 | 保留，且可选在行尾显示工作区名 |
| 今天 / 昨天 / 本周分组 | 无 | 按时间分组 |
| 全部 / 运行中 / 待确认 / 待查看 | 无（只有归档筛选） | 状态 Tab，带计数 |
| 按工作区分组 | 有 | 保留 |
| git worktree 聚合 | 无，worktree 与主 checkout 是同级工作区 | 按仓库，主 checkout 与 worktree 收成两层 |
| 置顶置前 | 有 | 保留，并在时间视图里单独成桶 |

## 安装

```bash
# 从 npm 安装
dsh plugin --profile web add dsh-sidebar-view

# 从 GitHub 安装（仓库里带了构建好的 client.js，无需本地构建）
dsh plugin --profile web add git+https://github.com/GarinZ/dsh-sidebar-view.git

# 本地开发
dsh plugin --profile web add link:/path/to/dsh-sidebar-view
```

装完重启应用生效。卸载：

```bash
dsh plugin --profile web remove dsh-sidebar-view
```

插件不改任何原生文件。侧栏本身不写用户数据；工作区登记只会在 Agent 调用默认开启的 `workspace_manage` 工具时经官方注册表修改，另有默认关闭的「清理已经不存在的目录」对账开关，见下文。卸载后侧栏立刻回到原生样子，已登记的工作区仍留在宿主里。

> 真实桌面应用用的是 `desktop` profile（由 Electron 管理，不能 `--dump-config`）。
> 装进桌面版就把上面的 `web` 换成 `desktop`，装完退出应用再打开。

## 兼容性

| 环境 | 状态 |
| --- | --- |
| DeepSeek Harness `0.3.0-rc.1` · macOS · 隔离 `web` profile | 已验证（2026-12-12）：冷启动干净，0.3.0 上下文菜单接入正常 |
| DeepSeek Harness `0.3.0-rc.4` · macOS · 隔离 `web` profile | 已验证（2026-12-22）：`workspace_manage` 默认经真实 Agent 调用；侧栏无刷新更新、重启持久化与 `workspaceTool: false` 均通过 |

`package.json` 声明 `engines.dsh: >=0.3.0-0 <0.4.0`，宿主在安装、更新和启动时都会据此检查；需要提前试用更新的版本时用 `dsh plugin --profile <p> allow-version` 显式豁免。

## 使用

打开侧栏右上角的**视图选项**（滑杆图标）：

- 「分组方式」里选 **按仓库**（默认已选）；主 checkout 行折叠会收起整棵 worktree 子树，worktree 子行 hover 可看分支；
- 想看某一个状态，点标题下方的 **全部 / 运行中 / 待确认 / 待查看**；
- 想按时间看就选 **按时间**：桶头点一下可以收起整段，拖动行只在同一桶内换序；
- 外观：右键工作区设图标，右键会话设标签（颜色 + 名称），设置立刻生效并本地保存；想按标签看就在「分组方式 → 按标签」。

状态含义：

- **运行中**：会话正在跑（含正在跑子智能体）；
- **待确认**：有工具调用在等你的确认；
- **待查看**：这一轮在后台跑完、你还没打开过（沿用原生 `completionUnread`，刷新页面会清空）。

增量状态存在 `localStorage["dsh.workspace.view.sidebar-view.v1"]`，原生 key
`dsh.workspace.view.v5` 由原生 store 独占。想彻底重置，把这两个 key 一起删掉即可。

## Agent 工作区管理（默认开启）

Host 半会向 Agent 注册 `workspace_manage` 工具（`host: independent`），让它在不重启 DSH、不重开 GUI 的情况下维护侧栏里的工作区。它只操作宿主的官方工作区注册表（`ctx.workspaceRegistry`），不直接改写存储文件、不监听文件、不创建或导入 Session。

| action | 行为 |
| --- | --- |
| `list` | 按显示顺序返回所有工作区（`workspaceId / path / title / sessionIds / createdAt / updatedAt`） |
| `create` | 登记一个**已存在**的绝对目录，可选 `title`；路径已登记时原样返回（`created: false`）且不改标题；显式标题不得与其它工作区重名 |
| `rename` | 用 `workspaceId` + 非空（trim 后）`title` 改名，重名会被拒绝；标题未变时不写 |
| `remove` | 用 `workspaceId` 仅移除登记，**保留目录与 Session 文件**；不存在的 id 报错 |
| `move` | 用 `workspaceId` 调整顺序；给了 `beforeWorkspaceId` 就插到它前面，省略则移到末尾 |

每次成功调用都返回 `action` 与最新的 `workspaces` 列表。所有写入经官方注册表落盘（`<DSH_HOME>/storages/workspace.json`），并沿官方 domain 事件推送到客户端，已打开的侧栏会实时出现/改名/移除/重排，无需刷新或重启；DSH 重启后顺序与标题保留。

工具默认开启；在 profile 的 `cordis.patch.yml` 里把它关掉：

```yaml
- id: dsh-sidebar-view
  config:
    workspaceTool: false
```

隔离 DSH_HOME（DSH `0.3.0-rc.4` · macOS · `web` profile，2026-12-22）实测：真实 Agent 连续调用 `list → create ×3 → rename → move → list`，已打开的侧栏在没有页面刷新（页面标记仍在）的情况下实时显示 `Beta Renamed / Gamma / Alpha / 默认工作区`，磁盘注册表顺序与之一致；随后 `remove` 让 `Beta Renamed` 行即时消失而三个目录仍在，对已存在路径带新标题调用 `create` 返回原工作区且不改标题，空白 `rename` 报错被拒；重启 Host 后标题与顺序保持不变；`workspaceTool: false` 下 Agent 无法再调用该工具。

## 可选：清理已经不存在的目录

DSH 只在启动时读一次工作区注册表，之后不监听目录。git worktree 被删掉、临时 clone 被回收之后，
侧栏里那一行会一直留到下次重启。本插件带一个**默认关闭**的对账开关：打开后宿主每 5 秒扫一次
已注册目录，连续两次都确认「目录不存在、但父目录还在」才删除这条注册。

它只删除**注册记录**，不删目录、不删会话、不删任何文件；外接盘没挂载时父目录通常也随之消失，
这种情况不会被视为删除。删除走的是宿主自己的工作区注册表，运行中的客户端会收到 remove 帧，
侧栏实时更新，不需要刷新或重启。

在隔离 DSH_HOME（DSH `0.2.3-alpha.2` · macOS · `web` profile）实测：删掉两个已注册目录后约 3 秒，
两行从已打开的侧栏里消失，页面没有刷新、Host 没有重启，注册表里只剩 1 个工作区（2026-12-08）。

```yaml
# 在 profile 的 cordis.patch.yml 里追加
- id: dsh-sidebar-view
  config:
    pruneMissingWorkspaces: true
    # 可选：pruneIntervalMs（默认 5000）、pruneMinMisses（默认 2）
    # 可选：pruneStatusFile: /tmp/sidebar-prune.json —— 每轮把扫描结果覆盖写入该文件，排障用
```

## 实现方式：坐在原生组件上，而不是接管它

侧栏「会话 / 工作区」整块是同一个组件，注册在 `sidebar.workspaces` 这个 single 槽位上。
本插件**不禁用** `@deepseek-ai/dsh-client-ui-workspace`，也不注册任何服务：

1. 等它注册完，把该条目的 `component` 包进自己的错误边界；
2. 外壳读原生 store 快照，叠加增量字段（状态筛选、折叠状态、时间 / 按仓库模式、图标与标签），
   再把原生 props（含 `renderSlot`）传给移植过的浏览器组件；
3. 组件抛错时，错误边界直接渲染原生组件；bundle 没加载时，原生组件根本没被动过。

所以第三方往行首/行尾注入的装饰、行操作按钮、目录选择器都照常工作，
最坏情况是「没有新功能」，而不是「客户端起不来」。

## 已知限制

- 依赖 `0.2.2-rc.3` 的未文档化内部契约（`StoredEntry.component` 可替换）。上游一旦改动，插件会「不生效」而不是崩溃。
- 时间视图的拖拽只作用于同一桶内：桶由更新时间决定，跨桶没有可写的目标位置。
- 按仓库分组要读工作区的 `.git`：主 checkout 没注册进 DSH 的 worktree 不会被聚合，保持平铺；没有任何会话的工作区拿不到文件读取所需的会话身份，也会平铺。
- worktree 行只显示目录名，分支放在 hover card 里，不占行内宽度。
- 行尾工作区 chip 占约 72px，长标题会比原生更早截断。
- 纯 `web` profile 下「添加工作区」的浮层需要 `dsh-client-ui-directory-picker-browse`，桌面应用里正常。

## 开发

```bash
npm install
node build.mjs     # 产出 client.js（约 370 KB，内含 CSS）
```

构建先在内存里拼产物，用 `node:vm` 跑一遍冒烟测试（断言 `__ModuleLoader__.load` 注册了本包），
再写临时文件并 `rename` 原子替换——避免宿主 watcher 读到写了一半的文件。

移植层在 `src/browser/`（fork 自 `dsh-client-ui-workspace` 的 client 源码），
增量改动的坐标写在 `src/browser/tree.ts`、`stores.ts`、`locales.ts`、`rows/Rows.tsx`、
`rows/WorkspaceBrowser.tsx` 的注释里。DSH 升级后按新版源码重新覆盖 `src/browser/` 再贴回增量。

MIT License
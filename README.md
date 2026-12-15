# Indekkusu

本地优先的 AI 知识库智能体桌面应用。Electron + React 19 + shadcn/ui + AI Elements 界面，支持配置大模型、导入 **Word(.docx) / Markdown 文档**（含目录遍历 / 工程文档 / GitHub / S3 兼容对象存储，其它文件不参与检索）、MiniSearch 检索、带引用溯源的流式问答。

**对话页可在每个会话内独立选择模型与多个知识库；选择工作目录后进入「工作模式」，模型通过 function calling 调用文件工具在本地目录中真正读写文件完成任务；不选择工作目录则为纯聊天模式。**

**【应用分析】**：扫描本机所有已安装应用，同时读取**真实使用数据（累计使用次数、最后使用、活跃天数、前台时长、会话数）与应用图标**，再联网检索 + 大模型判断软件的作用与类型，给出同类可替换软件推荐；开源软件标记 GitHub 地址与真实 star 数，结果落库缓存、支持批量分析与进度查看。另提供**「使用洞察」可视化视图**：ECharts 词云 + 渐变时长榜 + 时长构成环图，统一以**使用时长**为排序标准，点击图表元素可跳回应用详情。

---

## 一、技术选型

| 维度 | 方案 | 理由 |
| --- | --- | --- |
| 桌面框架 | Electron 45 | Win10 / Win11 兼容，Web 技术栈复用 |
| 前端 | React 19 + TypeScript + Vite 7 | 现代 React 生态，开发体验好 |
| UI | shadcn/ui（New York 风格，源码落地） | 2026 主流方案：组件源码归项目所有、零运行时开销；基于 Radix 无障碍原语。深色科技风（Linear / Cursor 风格） |
| AI 组件 | shadcn **AI Elements**（组件规范本地落地） | Conversation / Message / Response / PromptInput / Tool / Sources / Loader 同款 API，专门承载流式消息、工具调用与引用溯源 |
| 可视化 | **ECharts 5 + echarts-wordcloud 2 / AntV G6 5** | 词云用 ECharts（6 种形状、按权重映射字号/颜色、发光高亮与点击联动），同源产出渐变条形榜与环形构成图；**术语关系图谱用 AntV G6**（19 种排布算法可选 + **Minimap 鸟瞰导航** + 节点高亮/查找定位 + 缩放倍率控制 + tooltip + 拖拽缩放 + 节点溯源），两套图表深浅主题各自调色板、画布渲染适配 Electron |
| 样式 | Tailwind CSS v4 + CSS 变量主题 | shadcn/ui 的标准主题架构，OKLCH 色值，切换主题只需改变量 |
| 图标 | lucide-react | shadcn/ui 官方推荐图标库 |
| 数据库 | sql.js（SQLite WASM） | **无原生模块**：跨平台打包、无 ABI 重编、降低杀软误报；数据落盘在 userData |
| 检索 | MiniSearch 7 + 中文 bigram 分词 | 纯 JS 倒排索引，支持前缀/模糊检索，中文无需额外分词库；额外提供**索引状态、检索测试、发送前预览**三层交互，让检索链路可观测 |
| 文档解析 | mammoth（docx）+ marked（markdown） | 仅支持这两类文档；纯文本/源码不入库、不检索 |
| 模型接入 | OpenAI 兼容 `/chat/completions` SSE | 一套代码兼容 DeepSeek / OpenAI / 通义 / 智谱 / Moonshot / Ollama 等 |
| 联网检索 | Bing HTML（主）+ DuckDuckGo HTML（备）+ GitHub REST | 免密钥拿网页摘要；GitHub 查开源仓库与真实 star，复用已登录 token 提高限额；失败自动降级 |
| 打包 | electron-builder → NSIS / portable | 安装向导 + 桌面快捷方式 + 卸载入口；另给便携版 |

**为什么不用 better-sqlite3**：原生模块在 macOS 上无法交叉编译出 Windows ABI，必须在 Windows 本机 `electron-rebuild`。改用 WASM SQLite 后，任意平台都能直接产出 Windows 包，且去掉了 DLL 依赖。

---

## 二、目录结构

```
indekkusu/
├── package.json                    # 依赖与 npm 脚本
├── tsconfig.json                   # 渲染进程 TS 配置
├── tsconfig.node.json              # 主进程 TS 配置
├── vite.config.ts                  # Vite + @/ alias + Tailwind 插件
├── index.html                      # CSP 与挂载点
├── electron-builder.yml            # NSIS 安装包配置
├── electron-builder.portable.yml   # 便携 exe 配置
├── data/
│   └── lexicon/
│       └── indekkusu.db           # 内置词典数据库（发布者维护，随包发布，只读）
├── scripts/
│   ├── build-lexicon-db.mjs        # 由 tech-lexicon.ts 生成/升版本内置词典库
│   └── crawl-lexicon.py            # 爬取 Wikipedia/GitHub/StackOverflow 技术词 + 品牌 Logo(base64)，覆盖生成新词典库
├── build/
│   ├── icon.ico                    # Windows 应用图标
│   └── icon.png
├── src/
│   ├── main/
│   │   ├── index.ts                # 主进程入口、窗口管理
│   │   ├── ipc.ts                  # 全部 IPC handler（含流式问答）
│   │   ├── preload.ts              # contextBridge 安全桥
│   │   ├── sql.ts                  # sql.js/WASM 单一初始化入口（两个数据库共用）
│   │   ├── db.ts                   # 双库数据层（用户库 + lexicon 子库合并；建表/迁移/CRUD/落盘）
│   │   ├── bundled-lexicon.ts      # 每次启动覆盖安装内置词典库到 userData/lexicon/ 并只读加载
│   │   ├── agent.ts                # 对话编排：多知识库检索 + 工具调用循环
│   │   ├── workspace.ts            # 工作目录工具集（路径沙箱 + 文件读写）
│   │   ├── apps.ts                 # 本机已安装应用扫描（三平台归一化）
│   │   ├── app-usage.ts            # 本机使用统计（Spotlight/KnowledgeC/UserAssist）+ 真实图标提取与缓存
│   │   ├── web-search.ts           # 网页检索 + GitHub 仓库/star 查询（免密钥）
│   │   ├── app-analyzer.ts         # 应用分析编排：证据→模型结构化→star 校正→缓存
│   │   ├── documents.ts            # md/docx/源码 判定与解析 + 目录遍历 + 分块
│   │   ├── github.ts               # GitHub Device Flow/PAT + REST API 仓库导入
│   │   ├── s3.ts                   # S3 兼容存储（AWS/MinIO/OSS/COS）：配置 + ListObjectsV2 列目录 + 拉对象字节
│   │   ├── search.ts               # MiniSearch 中文 bigram 检索 + 索引状态/失效/重建（词典整词优先）
│   │   ├── tech-lexicon.ts         # 技术/软件专名词表（638 条，生成内置词典库的来源）
│   │   ├── term-matcher.ts          # 大规模词表最长匹配器（首字符分桶，分词与出处重建共用）
│   │   ├── terms.ts                # 术语字典：双库词条合并后的出处重建/关系图谱/用户词典导入导出
│   │   ├── appearance.ts                       # 主题、窗口不透明度
│   │   └── llm.ts                  # OpenAI 兼容 SSE 流式 + function calling
│   ├── renderer/
│   │   ├── main.tsx / App.tsx      # 应用壳层与导航
│   │   ├── index.css               # Tailwind v4 + shadcn 主题变量 + 动效
│   │   ├── api.ts                  # window.api 类型与结果拆包
│   │   └── components/
│   │       ├── TitleBar.tsx        # 无边框窗口标题栏
│   │       ├── ui/                 # shadcn/ui 组件源码（button/card/input/...）
│   │       ├── ai-elements/        # AI Elements：conversation/message/response/prompt-input/tool/sources/loader
│   │       ├── charts/             # EChart 封装 + 使用时长词云/时长榜/构成环图 + G6 术语关系图谱(含 Minimap/19 种布局/高亮/缩放) + 布局清单 + 调色板
│   │       ├── search/SearchLab.tsx  # 索引状态条 + 命中片段列表（高亮/分数）+ 检索测试面板
│   │       └── pages/
│   │           ├── ChatPage.tsx       # 模型/多知识库/工作目录 + 检索预览 + 流式问答 + 工具时间线
│   │           ├── KnowledgePage.tsx  # 知识库管理 + 索引状态 + 检索测试 + 拖拽上传 + 多来源导入
│   │           ├── CreateKnowledgeWizard.tsx # 分步新建向导（来源→配置→导入）
│   │           ├── GitHubPanel.tsx    #    GitHub 登录/仓库选择（panel + picker 双模式）
│   │           ├── S3Panel.tsx        #    S3 连接配置/目录列举/对象勾选（panel + picker 双模式）
│   │           ├── ApplicationsPage.tsx # 应用分析（扫描/使用统计/图标/进度/清单/洞察/详情/推荐）
│   │           ├── TermsPage.tsx     # 术语字典（系统/用户词典分段、用户词增删改、出处详情、关系图谱、导入导出）
│   │           ├── SettingsPage.tsx   # 模型配置（预设+自定义）
│   │           └── AppearancePage.tsx # 外观设置（主题/透明度/窗口背景）
│   ├── lib/ime.ts                   # 输入法组合输入守卫（isComposing / 229 / 残留 Enter）
│   ├── lib/utils.ts                # cn() className 合并工具
│   └── shared/types.ts             # 主/渲染进程共享类型
├── components.json                 # shadcn/ui CLI 配置
└── README.md
```

---

## 三、完整源码

源码已全部落盘在上述目录，均可直接运行，非片段。关键模块说明：

- **`src/main/sql.ts` / `src/main/db.ts`**：`initSql()` 统一加载 wasm；`initDb()` 在 `app.whenReady()` 后先把内置词典库覆盖安装到 `userData/lexicon/`，再打开 **userData 下的用户数据库** `indekkusu.db`（用户词典、知识库、会话、配置等）。系统词条由 lexicon 子库读取、用户词条由用户库读取，`listTerms()` 等接口在应用层合并两库（system 用 `sys:<term>` 稳定 id 与用户 uuid 区分）。所有写操作通过 `persist()` 导出到磁盘；事务内部用 `runRaw()`，提交后统一落盘（事务未提交时 SQLite 拒绝 export）。
- **`src/main/bundled-lexicon.ts`**：`installBundledLexicon()` 每次启动把工程内置库 `data/lexicon/indekkusu.db`（打包后 `resources/lexicon/indekkusu.db`）**整文件覆盖**到 `userData/lexicon/indekkusu.db`；`loadBundledLexicon()` 只读打开这个运行时副本，读取 `meta.version` 与全部系统词条，进程内缓存，应用不写回。
- **`src/main/ipc.ts` 的 `chat:ask`**：接收 `AskPayload`（`modelId / kbIds / workDir`）→ 会话配置落库 → 用户问题落库（首条消息同时更新会话标题）→ `runAgent()` → `chat:event` 推送运行事件、`chat:chunk` 推送文本流 → 回答、引用与事件一起落库 → `chat:done`。
- **`src/main/agent.ts`**：按选中的多个知识库分别检索、按相关度合并取 top-8 并统一编号 `[n]`；工作模式下注入 4 个文件工具并循环最多 8 轮 function calling（工具结果回填上下文），最终文本轮再逐块推送；聊天模式不带任何工具、使用严格 RAG 提示。
- **`src/main/workspace.ts`**：`list_files / read_file / write_file / search_files` 四个工具，所有路径经 `resolveInside()` 沙箱校验，越界直接拒绝；读写有体积上限并忽略 `node_modules/.git/dist` 等目录。
- **`src/main/llm.ts`**：`streamChatEvents()` 解析 SSE 的 `delta.content` 与分片 `delta.tool_calls`（按 index 拼接 arguments），`buildRagPrompt()` 生成带知识库归属的编号资料块。
- **`src/main/search.ts`**：中文按 2-gram 切分、英文按单词，查询与索引使用同一分词器；两本词典的全部词条经 `getAllTermWords()` 去重后整词优先输出（避免把 `Hadoop` 拆成 `ha/ad/oo/op`）；知识库级索引缓存在内存，文档增删调用 `invalidate()`，词典变更调用 `invalidateTermDictionary()`；另导出 `hasIndex / rebuildIndex / getIndexStatus`，供界面观测索引状态。启动回读落盘索引用 `loadJSONAsync` 分批让出事件循环，并在窗口首帧后才启动；进度经 `search:index-loading` 推送到标题栏「索引加载中 x/y · 百分比」，提问会先等待回读完成再检索。
- **`src/main/tech-lexicon.ts`**：技术/软件专名词表（638 条，按 `language/framework/database/middleware/infra/tool/concept` 七类组织），`KNOWN_TECH` 是规范化词到展示名+类别的映射，供 `npm run lexicon:build` 生成内置词典库；`CORE_TECH`（139 个核心专名）仍用于旧库迁移判定，`normalizeTech` / `techCategory` 供分类兜底。
- **`src/main/term-matcher.ts`**：`TermMatcher` 面向「从 SQLite 灌入大量词条」的场景，用首字符分桶 + 长度降序 + Set 查找做大小写不敏感、整词边界、最长优先的匹配，复杂度与词条总数无关，避免巨型正则；`search.ts` 的分词与 `terms.ts` 的出处重建共用。
- **`src/main/terms.ts`**：`scanAll()` 用两本词典全部词条重建出处（不产生新词）、`documentPath()` 拼本地路径 / GitHub blob 链接、`buildGraph()` 组装三类节点二部图、`toDictionaryFile()` / `applyDictionaryFile()` 只导出/合并**用户词典** JSON。系统词典不再逐行同步，而是启动时整文件覆盖 lexicon 子库。
- **`scripts/build-lexicon-db.mjs`**：按 `tech-lexicon.ts` 生成内置词典库。`npm run lexicon:build` 默认是**合并更新**（保留已有 id、note 与手工词），`--fresh` 从零重建；词表变化时带新版本号（`npm run lexicon:build -- 5`）。
- **`scripts/crawl-lexicon.py`**：从互联网采集技术词并**覆盖生成一份全新的内置词典库**（不是增量合并）。数据源全部免 key：Wikipedia 英文技术分类页（词条+首段简介+中文别名）、GitHub 高星开源项目（项目名+描述+language/topics）、Stack Overflow 热门标签（tag wiki 简介）、**IT 软件名称**（软件专属 Wikipedia 分类 + 必采软件名清单，覆盖 Navicat / Adobe Photoshop / WebStorm 等商业与专有软件，统一归 `tool`，Wikipedia 无简介也入库）。同时给词条采集品牌 Logo：Simple Icons（SVG）→ Wikipedia pageimages 缩略图 → GitHub 组织头像 → 常见软件官网 favicon，下载后转 **base64 data URI** 存进 `terms.icon`，前端 `terms:list` 直接拿到并显示在术语页。请求带缓存/限速/重试，缓存在 `data/lexicon/.crawl-cache/`（图标在 `.crawl-cache/icons/`，默认缓存 30 天）。用法见「发布者：维护内置词典库」章节。
- **`src/lib/ime.ts`**：`useImeGuard()` 统一处理输入法组合态与 Enter 快捷键的冲突。
- **`src/renderer/components/search/SearchLab.tsx`**：`IndexStatusBar`（文档数/分块数/索引就绪态/分词与检索选项/重建）、`SearchHitList`（排名、相关度分数条、文档与段落、关键词高亮）、`SearchLab`（试搜面板 + 无命中诊断 + 一键去提问）。
- **`src/renderer/components/pages/ChatPage.tsx`**：AI Elements 组件拼装消息区与输入区；临时消息占位 + chunk 累加实现打字机效果；`AgentTimeline` 展示检索统计与可折叠工具卡；`Sources` 折叠查看引用原文；输入框旁「检索预览」在发送前调用与问答相同的 `search:query` 展示命中；选择器状态写入会话配置，切换会话自动还原。

---

## 四、开发运行

环境要求：Node.js ≥ 20，npm ≥ 10。

```bash
cd indekkusu
npm install

# 方式 A：一条命令同时启动 Vite + Electron
npm run dev

# 方式 B：分开启动（两个终端）
npm run dev:vite
npm run dev:electron
```

> 首次运行 `npm install` 时若 npm 缓存报权限冲突，可加 `--cache /tmp/npm-cache-indekkusu`。

使用顺序：
1. 「模型配置」→ 选预设（如 DeepSeek）→ 填 API Key → 保存并启用。
2. 「知识库」→ 点「新建知识库」按三步向导完成（选择来源 → 配置信息 → 导入内容）。导入后主区会出现 **MiniSearch 索引状态条**（文档数 / 分块数 / 就绪态 / 重建按钮）；想验证检索效果，切到「**检索测试**」输入关键词看命中片段与分数，命中后可点「用此问题提问」直接跳到对话页。
3. 「对话问答」→ 在输入框下方选模型、勾选多个知识库 → 可先点「**检索预览**」确认这次会命中哪些片段，再发送；回答逐字出现并带 `[1]` 引用，点击引用查看原文；若选了「工作目录」，直接描述需求让 AI 在目录内读写文件完成任务。

**对话页的三种上下文（都保存在会话里，切换会话自动还原）**：
- **模型**：下拉单选，每个会话可以指定不同模型，不再依赖「模型配置」页的全局启用项（未指定时回退到全局激活模型）；
- **知识库（多选）**：一次问答可同时检索多个知识库，命中片段按相关度合并、统一编号，引用块会标注来自哪个库；不勾选则作为通用聊天；
- **工作目录**：点「工作目录」选择文件夹即进入**工作模式**，顶部出现「工作模式」徽章与目录名，输入需求后模型会调用工具浏览/读取/写入/搜索文件，工具调用过程以可折叠卡片展示；点 chip 上的 × 清空目录即回到**纯聊天模式**（不携带任何文件工具，不触碰磁盘）。

> 工作目录工具受路径沙箱限制：只能操作选定目录内的相对路径，越界访问会被拒绝。AI Elements 的 `Response` 内部用 **Streamdown** 做流式 Markdown 渲染（未闭合代码块/表格也能稳定排版，带 Shiki 代码高亮与安全过滤），`Tool` 负责工具调用时间线，`Sources` 负责引用溯源。

### 从导入到问答：MiniSearch 到底做了什么

之前这套链路只在主进程内部跑、界面上看不见；现在每一层都有对应交互：

1. **导入**：`detectDocType()` 认三类——`.md/.markdown`（markdown）、`.docx`（Word）、源码与配置（`code`：java/kt/vue/js/ts/py/go/rs/c/cpp/cs/php/swift/sh/sql/html/css/scss/yaml/toml/xml/json 等，锁文件、`*.min.js`、`*.map` 排除）。`documents:pick` 的文件过滤器、拖拽/目录遍历、GitHub / S3 导入共用同一判定。`parseDocument()` / `parseDocumentBytes()` 抽取文本（源码按 UTF-8 原样读，含 NUL 的二进制拒收）→ 文档走 `splitText()` 按 800 字（重叠 100 字）切块，源码走 `splitCodeText()` 按行切块（保留换行与缩进，重叠 3 行）→ `addDocumentsBulk()` 一个事务一次落盘写入 `chunks` 表 → `invalidate(kbId)` 丢弃该库的内存索引。
2. **建索引**：`startBuild(kbId)` **后台异步分批构建**（每批按实测速度自适应，单批阻塞约 150ms，批间让出事件循环），构建期间部分索引立即可搜（边建边搜）、主进程全程可响应——一次性 `addAll` 会同步阻塞主进程（2 万文档 ≈ 17 万 chunk 实测 10.7 分钟，UI 与流式回复全部冻结，2 万文档提问「卡住」即此因）。**触发时机：导入 / 更新 / 删除文档时立即后台重建**（导入完成 `invalidate` 后马上 `startBuild`）。**构建完成后索引自动落盘**到 `userData/index/<kbId>.json`，应用重启时会 `loadJSON` 秒级读回、**无需重复重建**；`invalidate`（文档增删 / 词典变更）会同步删除对应落盘文件，重建后再落盘。**提问绝不会触发构建**：索引不存在时问答直接提示去「知识库」页面点「重建索引」。同一过滤也用在 `getChunksByKb()` 驱动的出处扫描和 `listTermOccurrences()` 的出处查询上，所以**历史遗留的 text/源码文档仍保留在库里，但不参与检索、出处与图谱**，界面会标注「旧格式，不参与检索」。「知识库 → 检索测试」顶部状态条直接显示文档数、分块数、就绪态与后台构建进度（构建中每 800ms 轮询刷新），「重建索引」为非阻塞的后台重建。
3. **试搜**：`search:query` 返回 `SearchHit[]`（分块 id、文档名、原文、相关度分数、段落序号）。「检索测试」面板把它渲染成排名 + 分数条 + 关键词高亮，并给出无命中时的排查建议；「用此问题提问」把问题带到对话页预填。
4. **问答**：`chat:ask` → `runAgent()` → `collectHits()` 对会话选中的每个知识库各取 top-5 → 按分数合并取 top-8 → `buildRagPrompt()` 以 `[1][2]…` 编号注入模型上下文 → 流式回答 → 引用与运行事件落库。前端 `AgentTimeline` 显示「检索 N 个知识库 / 命中 N 个相关片段 / 各库命中数」，`Sources` 展示引用原文与分数。
5. **发送前预览**：对话页「检索预览」调用的是**同一个 `search:query`**，把上述第 4 步会用到的片段提前摊开给你看，确认无误再发送。未选知识库或没命中时会明确提示「模型将基于自身知识回答」。

**【术语字典 · 分词表 · 出处地图】**（左侧导航「术语词典」）：

需求是把知识库里的技术词、软件词（Hadoop / Java / WebStorm / MySQL …）维护成一张分词表，每个词带出处文档地址与路径，并做成可查的地图。当前**只有两种维护方式**：发布者维护工程内的内置词典数据库并随版本发布，以及用户在界面上维护自己那本用户词典；**不做自动发现**。

页面**默认直接展示关系图谱**。「关系图谱 / 词典表」是主内容卡片顶部的**两个平级标签页**（Radix Tabs，菜单语义、键盘可达），各自带自己的工具条；图谱页用 `forceMount` 保持挂载（切到词典表时只是隐藏、绝对定位占位），来回切换不需要重新布局与渲染。词典表用**内存分页**（默认 50 条/页，可选 20/50/100/200/500）：系统词典有 7000+ 条，一次性全渲染（每行还带一个 base64 logo）会明显卡顿，分页后只渲染当前页；翻页回到表格顶部，筛选条件变化时页码自动重置。

1. **两本词典、两个数据库文件，完全隔离**：
   - **内置词典库（发布物）**：工程内 `data/lexicon/indekkusu.db`（打包后 `resources/lexicon/indekkusu.db`），发布者维护。**每次启动整文件覆盖**到 `userData/lexicon/indekkusu.db`（运行时副本，只读）。表结构为 `meta(key,value)`（`version` 是当前词典版本，另有 `icon_count` 图标覆盖数）与 `terms(id,term,label,category,note,icon)`，id 为自增主键，term 唯一，`icon` 是品牌 Logo 的 base64 data URI；技术/软件专名界面**只读**，不提供编辑删除。
   - **用户数据库**：userData 下的 `indekkusu.db`，存知识库、会话、模型配置、`term_occurrences`（词、知识库、文档、完整路径、分块序号、上下文片段、出现次数）与用户词条 `terms(id,dictionary,term,label,category,note,created_at,updated_at)`，唯一键 `(dictionary, term)`。**永不被内置词典库覆盖**。
   - 启动时 `initDb()` 只覆盖 `userData/lexicon/` 那个文件；用户库一个字节都不动。`listTerms()` 等接口在应用层把 lexicon 的 system 词条与用户库的 user 词条合并，system 用 `sys:<term>` 稳定 id 标识，出处按该 id 关联。用户自己维护的词不会被覆盖。
2. **系统词典更新**：发布者改词 → `npm run lexicon:build -- <新版本号>` → 随包发布；应用每次启动都把内置库整文件覆盖到 `userData/lexicon/`，无需逐行 diff 同步。用户在 `userData/lexicon/` 里就地改的词会在下次启动被还原。
3. **旧库平滑迁移**：旧结构（`UNIQUE(term)` + `origin` / `status`）在 `initDb()` 里重建：丢弃旧的 `suggested` / `ignored` 自动建议词，核心专名归 system、其余（用户补录、已采纳词）归 user，**保留原 id**；随后把用户库里残留的 `system` 行清走（出处 `term_id` 迁到 `sys:<term>`），user 行不动。索引在新表建成后才创建（旧表没有 `dictionary` 列）。
4. **出处重建**：点「重建出处」→ `scanAll()` 用**两本词典的全部词条**去匹配所有知识库分块并重建出处，**不会新增任何词条**。`documentPath()` 按来源拼本地路径 / GitHub blob 链接 / 退化为文档名。词典表点词条名，右侧展开出处、完整路径、命中次数与上下文片段。

5. **出处地图（关系图谱）**：`TermGraphChart.tsx` 用 **AntV G6** 力导向图渲染**「词 ↔ 文档 ↔ 工程」两层结构**：四类节点（系统词典词 / 用户词典词 / **工程（知识库或 GitHub 仓库）** / **文档（一份 md/docx）**）配色区分；词条连到具体文档（出处边），文档再连到所属工程（**层级边**，用工程色加粗），工程节点汇集该库的全部文档与词条，点它可在右侧展开整个工程的出处。**工程是图谱的节点单位之一，不再把文件平铺成孤立点；**GitHub 仓库整体聚合为一个工程节点**：词条直接连工程节点（`buildGraph()` 把该仓库内同一词的所有文件出处聚合成一条边，count 求和、文档取并集），不按仓库里的每个文件展开文档节点——37 万条出处因此收敛成约 2000 条边；本地文档目录 / 手动上传来源仍按文件粒度展开（词→文档→工程层级）。词条节点的「出处文档」数取其边的文档并集，GitHub 词条因此能看到仓库内真实覆盖文档数；工程节点的「包含文档」对 GitHub 来源也是真实的文档并集数。**；悬停 tooltip 看分类 / 词典归属 / 来源 / 包含文档数 / 路径，带 **Minimap 鸟瞰导航图**（右下角全局预览，可拖拽遮罩快速定位），控件可切知识库、**19 种 G6 排布算法**、三套配色；图谱**不再把词条整体截断，但关系边有大库保护**：出处可达几十万条（实测 37.8 万），全量画图 G6 必然卡死、整包过 IPC 会崩。`buildGraph()` 按**词频优先**截断「词→文档」出处边到 `GRAPH_LINK_CAP = 8000`、文档节点封顶 `GRAPH_DOC_CAP = 1000`（出处查询本身按 count DESC 排序，顺序贪心即可），截断信息放在 `TermGraph.truncated` 里，界面给出琥珀提示「关系过多（N 条），已按词频优先展示 X 条」；点词条看完整出处不受影响。图谱数据走**分块拉取**：`terms:graph` 只回元信息（token + 计数，几百字节），渲染层用 `terms:pull` 按 384KB 字节预算逐块拉 nodes/links，拉完 `terms:pull:release` 释放主进程缓存——因为整张图（几千节点 + 每个词条节点带 base64 图标 + 上万连线）一次性过 IPC 会让 V8 ValueSerializer 序列化超大 payload 时 SIGTRAP 闪退（与图标流式化同类问题，DiagnosticReports 栈顶 `ValueSerializer::ReleaseSharedImmutableBackingStores`）。全量出处同理：`terms:occ:begin` 用 SQL 聚合返回总数 / 覆盖文档数（不出全表），本地缓存只保留词频最高的 20000 行分块下发，**词条详情改为按需查询单词条**（`terms:occurrences(termId)`），工程 / 文档详情用本地缓存过滤（截断时为词频 Top 子集，界面有提示）。工具栏左侧的**节点范围开关**默认选中「有关联节点」（只画有出处的词），切到「所有词典」会把词典里无出处的词也补成孤立节点（当前约 7500 个，只加节点不加连线）。**全量模式走混合布局**（`hybrid-layout.ts`）：实测 7873 节点全图跑 force 要 27s（迭代降到 120 也是）、d3-force 15.6s、force-atlas2 509s，而有出处的子图（385 节点）只要 1.2s、7488 个孤立点螺旋摆放 2ms——瓶颈在布局算法而不是 G6 渲染，所以**只让有出处的子图进布局引擎**（用同一套 `@antv/layout` 算法，语义不变），孤立词按黄金角螺旋 O(n) 排在外圈，最后把坐标写进节点 `style.x/y`、构造 Graph 时**不传 layout**（preset，跳过布局引擎），整体约 1.3s。孤立词不画标签（几千个标签会糊成一片），名称由悬停 tooltip 提供；G6 内部实现的布局（compact-box / dendrogram / indented / mindmap / fishbone / snake）在全量模式下用语义最接近的算法替代并给出提示。配套的大图保护与提速：碰撞松弛改成**空间哈希**（按 2×平均半径分格、只比 3×3 邻格，O(n²) → 接近 O(n)，实测 63ms）；**孤立词不画 canvas 阴影**（`shadowBlur` 是逐图元高斯模糊，数千个节点全开会把首帧拖到秒级）；**孤立词的 logo 不做圆形裁剪**（每个图标一次 canvas + PNG 编码，3000 个就是秒级开销），原图直接按方形铺，只有有出处的子图才裁圆；混合模式下坐标与尺寸在 `buildData` 里就是终值，**跳过 `normalizeLayout` 与 `syncIconSizes` 的两次全量 `updateNodeData`**；logo 按节点实际直径裁剪并分批（64 个一批）解码；混合模式关掉 `hover-activate`（每次悬停都要给全部节点写状态）。整个过程（解码图标 → 计算布局 → 渲染）盖一层**进度 loading**：当前阶段、进度条与已耗时秒数。**节点高亮**：悬停/点击节点高亮它及一跳邻居并淡出其余元素（`hover-activate` / `click-select` 的 `degree: 1`），右上「查找节点并高亮」可搜索定位，点画布空白或「清除」取消。**缩放倍率**：右上提供 25%~400% 的相对倍率下拉、+/− 步进与「适配」，显示当前实际缩放百分比，滚轮缩放也会同步，超出部分靠 Minimap + 拖拽浏览。词条有 `icon` 时节点是**实心圆形外层**（白底 + 分类色描边），Logo 用 canvas **按 cover 缩放并裁成圆形**后交给 G6 的 `iconSrc`，以 0.94 倍节点直径**铺满整圆**（矩形 Logo 不再缩在圆里留白，也不会被 @antv/g 拉伸变形），布局收敛后按实际渲染直径同步一次尺寸，保证 19 种布局下都填满圆；tooltip 图标也改为圆形；没有图标的用**分类色圆 + 首字母**兜底（首字母字号跟随节点大小），与词典列表一致（列表同样圆形外层 + `object-cover` 铺满）。渲染前会预解码当前图谱的图标，避免首帧空白圆。组件通过 `React.lazy` 按需加载（G6 包约 415 KB gzip），不拖慢首屏。**自适应间距**是图谱的默认行为：`adaptiveSizing()` 按画布面积、节点数与节点平均占位算出 `nodeSpacing` / 斥力 / 弹簧 / 重力，并把**「节点圆直径 + 右侧标签宽度」一起作为布局的碰撞尺寸**（G6 v5 `force` 是库伦斥力 + 胡克弹簧，`nodeStrength` 必须为正斥力、`edgeStrength` 是弹簧刚度），`linkDistance` 也随两端节点占位变化，长标签节点因此自动获得更大间距；布局会写回 `style.size`，渲染前统一还原真实圆直径，避免节点被撑大吃掉间距。另有一层**通用碰撞松弛**：任何布局（环形 / 树形 / MDS / 随机…）若检测到明显拥挤，就按每个节点的实际占位做对称推开，直到满足最小间距，本身已铺开的布局保持原形态；实测 19 种布局全部零重叠。力导向类收敛后按画布宽高比做一次**面积守恒的各向异性拉伸**（不再限制拉伸幅度），再 `fitView({when:'always'})`，节点多时启用**自适应缩放下限**保证圆与文字可读，视野外部分靠 Minimap + 拖拽浏览；`graph-layouts.ts` 维护与 G6 注册表一一对应的 19 种布局清单、分组与各自默认参数（`force`/`d3-force`/`force-atlas2`/`fruchterman`/`combo-combined`/`circular`/`concentric`/`radial`/`mds`/`dagre`/`antv-dagre`/`compact-box`/`dendrogram`/`indented`/`mindmap`/`fishbone`/`grid`/`snake`/`random`），力导向类收敛后按画布宽高比做一次**面积守恒的各向异性拉伸**，再 `fitView({when:'always'})` 适配视野；鱼骨/蛇形等要求树形结构或无法生成坐标的布局会自动回退到力导向并给出提示，树形布局在二部图上重叠时也会提示。
6. **全部词条生效**：`search.ts` 的 `getDictionary()` 读 `getAllTermWords()`（按词去重），索引与查询**共用同一分词器**，命中词典的整词优先切出，其余文本仍走中文 2-gram + 英文单词。任何词典变更（补录 / 编辑 / 删除 / 导入 / 版本升级）都会 `invalidateTermDictionary()` 清缓存并让所有 MiniSearch 索引失效重建，下一次检索立即生效；「检索测试」状态条显示当前分词词数。
7. **大规模词表**：`term-matcher.ts` 的 `TermMatcher` 用「首字符分桶 + 长度降序 + Set 查找」做最长匹配，每个文本位置只尝试该桶出现过的长度，复杂度与词条总数无关；`terms.ts` 出处重建与 `search.ts` 分词共用它。实测从 SQLite 灌入 3000 条后，3639 词的分词器构造约 12ms。
8. **界面维护**：「系统词典（只读）/ 用户词典」分段切换，用户词典可增删改、按词 / 类别筛选、补录词条；导出 / 导入 JSON 只涉及用户词典（`version: 2`、`dictionary: 'user'`，导入只新增不覆盖已有词）。顶部统计条显示词条总数、系统词典、用户词典、出处记录、覆盖文档数与**有图标的词条数**；词条列表与出处详情都显示 Logo，另有「只看有图标」筛选，没有图标或图片加载失败时用类别首字母兜底。

### 两个 SQLite 文件分别在哪里、谁来维护

数据层用 `sql.js`（纯 WASM SQLite，标准 `.db` 文件，普通 `sqlite3` CLI / DB Browser for SQLite 都能打开）。现在有三个 `indekkusu.db`，但按用途只有两类（发布源 + 两个运行时库）：

| 文件 | 位置 | 维护者 | 应用是否写回 |
| --- | --- | --- | --- |
| **内置词典发布源** | 工程内 `data/lexicon/indekkusu.db`；打包后 `resources/lexicon/indekkusu.db` | **发布者**：随代码/安装包发布 | 只读 |
| **词典运行时副本** | `app.getPath('userData')/lexicon/indekkusu.db` | 应用每次启动从发布源整文件覆盖 | 只读（覆盖到它本身除外） |
| **用户数据库** | `app.getPath('userData')/indekkusu.db` | 用户（界面操作）+ 应用 | 是 |

用户数据库位置：

| 环境 | 路径 |
| --- | --- |
| macOS（当前开发模式） | `~/Library/Application Support/indekkusu/indekkusu.db` |
| Windows | `%APPDATA%\indekkusu\indekkusu.db`（打包版可能是 `%APPDATA%\Indekkusu\...`） |
| Linux | `~/.config/indekkusu/indekkusu.db` |

**最省事的定位方式**：术语词典页右上角「**数据文件**」按钮会直接在访达 / 资源管理器里选中**用户数据库** `indekkusu.db`；说明条里也显示完整路径并带「复制」按钮。词典运行时副本在同目录的 `lexicon/` 子文件夹，每次启动都会被覆盖，改它没有意义。

**每次启动发生什么**：`initDb()` 先把发布源 `data/lexicon/indekkusu.db` 整文件复制到 `userData/lexicon/indekkusu.db`（同版本也覆盖），再打开用户库；随后把旧版残留在用户库里的 `dictionary='system'` 行清掉，出处 `term_id` 迁到 `sys:<term>`。系统词条从 `lexicon/` 子库读、用户词条从用户库读，在应用层合并。这样**内置词典永远是发布者内置的那一份**，而知识库 / 会话 / 用户词典所在的**用户库不会被覆盖**。

#### 发布者：维护内置词典库

有两条互斥的路线，按需选一条：

**A. 手工词表路线（精确可控）**——词条源头是 `src/main/tech-lexicon.ts` 的 `KNOWN_TECH`，改完词表后：
```bash
npm run lexicon:build -- 5   # 5 是新版本号，必须升号
```
脚本**合并更新** `data/lexicon/indekkusu.db`（已有 id、note 与手工词保留），把版本写进 `meta.version`；`--fresh` 才从零重建。直接 `sqlite3` 改库也行，但要手动升 `meta.version`。

**B. 网络采集路线（一次重搞一份新库）**——从 Wikipedia / GitHub / Stack Overflow 采集技术词及简介与 Logo，覆盖生成新库（旧库先备份为 `indekkusu.db.bak`）：

> 建议手动跑，终端能实时看到进度：`[start]` 本次配置 → 各数据源采集量 → `[icons] 进度 x/y` → `[write]` 落库结果。
> 日志走 stderr，别用 `| tail` 之类管道包住（中途会什么都看不到）；想留档用 `npm run lexicon:crawl 2>&1 | tee crawl.log`。

```bash
pip3 install requests
npm run lexicon:crawl                          # 默认：wiki 3000 + github 1000 + SO 2000 + 软件 1500 + 中文别名 + 图标
npm run lexicon:crawl -- --dry-run             # 先预览采集量与分类分布，不写库
npm run lexicon:crawl -- --max-wiki 5000 --min-stars 500   # 调大/放宽采集范围
npm run lexicon:crawl -- --sources github,stackoverflow    # 指定数据源
npm run lexicon:crawl -- --sources software               # 只补采 IT 软件名称（其余词从旧库保留）
npm run lexicon:crawl -- --max-software 3000              # 调大软件名配额
npm run lexicon:crawl -- --no-zh --no-cache                # 不采中文别名 / 禁用缓存
npm run lexicon:crawl -- --no-icons                        # 跳过图标下载（旧库已有 logo 仍保留）
npm run lexicon:crawl -- --icon-limit 20000 --icon-wiki-limit 20000 --icon-max-bytes 30000
# ↑ 全量跑图标（不截断候选、放宽单图体积），实测覆盖率 38.5%（3000/7788），库约 25MB
npm run lexicon:crawl -- --icon-size 64                    # 缩略图 64px
```
依赖只有 `requests`，其余是标准库。可选环境变量 `GITHUB_TOKEN`（提高 GitHub API 限额）。采集结果：旧库词条作为基础保留精确分类、同名基础词用网络简介替换占位说明、新词按关键词启发式归类。请求带缓存（1 天）/限速/重试，缓存在 `data/lexicon/.crawl-cache/`（已 gitignore，可删）。**注意这是覆盖生成**：发布者直接写在旧 `.db` 里的手工词若不在词表里会被丢弃（库已备份，可从中找回）；版本号默认自动 +1。也可 `--version 6` 手动指定。之后随包发布，应用启动时覆盖到用户目录。

图标采集优先级：Simple Icons 目录按标题/别名匹配 → 从 jsDelivr 上的 npm 包取彩色 SVG（比 `cdn.simpleicons.org` 稳定）；未命中的 Wikipedia 词条用 `pageimages` 缩略图（处理重定向，`Photoshop → Adobe Photoshop` 也能命中）、GitHub 项目用组织头像（`s=<icon-size>`）；最后用 `SOFTWARE_ICON_DOMAINS` 里的官网域名走 DuckDuckGo favicon 兜底。Simple Icons 用官方 slug 规则（`.` → `dot`、`#` → `sharp`、`+` → `plus`，如 `Next.js` → `nextdotjs.svg`），Wikipedia 缩略图标题与词条展示名做归一化回查（消歧后缀/大小写/空格差异也能命中），且按**标题**复用历史 `pageimages` 缓存，重复跑不再重复请求。下载并发 8、单图上限 12000 字节（默认 `--icon-max-bytes`，放宽到 30000 能救回大量 96px PNG，代价是库变大）、格式支持 `svg+xml|png|jpeg|gif|webp|x-icon`，只给前 `--icon-limit`（默认 3000）个词附图标、**软件名优先**；旧库已有图标的行直接沿用、不重复下载。连写别名（`adobephotoshop`）与中文别名会自动继承主词图标。`pageimages` 命中率低但请求贵（50 标题/次、易被限流），默认只查前 `--icon-wiki-limit`（800）个高价值标题且软件名优先，可调大。相关参数还有 `--icon-workers` / `--icon-timeout` / `--icon-max-bytes` / `--icon-cache-ttl`。图标缓存在 `data/lexicon/.crawl-cache/icons/`，删掉后下次重跑会重新下载。前端术语词典页的词条表与出处详情直接渲染这些 logo，顶部「词条图标」统计与「只看有图标」筛选可快速核对覆盖情况；未采集到时显示类别首字母兜底。

IT 软件名的两个清单在脚本顶部：`SOFTWARE_WIKI_CATEGORIES`（25 个软件专属 Wikipedia 分类，如专有软件/免费软件/图形编辑器/IDE/浏览器/办公套件）、`SOFTWARE_SEED_TITLES`（约 100 个必采软件名，含 Navicat、Adobe Photoshop、WebStorm、DBeaver 等分类页容易漏掉的商业软件）。想加软件直接往 `SOFTWARE_SEED_TITLES` 里补精确 Wikipedia 标题即可，标题里的 `(software)` 之类消歧后缀会自动从匹配词里剥掉、展示名和图标查找仍用原完整标题。

两种路线生成的库表结构一致：
```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- version / source / generated_at / term_count / icon_count / sources
CREATE TABLE terms (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  term     TEXT NOT NULL UNIQUE,  -- 小写规范化匹配词
  label    TEXT NOT NULL,         -- 展示名
  category TEXT NOT NULL,         -- language/framework/database/middleware/infra/tool/concept/other
  note     TEXT NOT NULL DEFAULT '',
  icon     TEXT NOT NULL DEFAULT '' -- logo 的 base64 data URI（爬虫采集，前端直接显示）
);
```

> `meta` 里额外写入 `icon_count`，方便确认本版词典的图标覆盖数。旧版词典库没有 `icon` 列也能正常读取（按空图标处理）；`npm run lexicon:build` 合并更新时会保留已有图标。
发布时 `electron-builder.yml` / `electron-builder.portable.yml` 的 `extraResources` 会把它打到 `resources/lexicon/indekkusu.db`。客户端**每次启动都会整文件覆盖**到 `userData/lexicon/indekkusu.db`，用户库（含用户词典）一条都不动。

#### 用户：直接维护自己的词典

> ⚠️ **必须完全退出应用后再改文件**。`sql.js` 是内存数据库，应用内任何写操作都会执行 `database.export()` 把内存态**整文件覆盖写回**磁盘；应用开着时用外部工具改，`persist()` 一来就全丢了。流程：**退出应用 → 改 userData 的 `.db` → 重新启动 → 点「重建出处」**（让 MiniSearch 索引失效重建）。
>
> ⚠️ **系统词典别手动改**。它在 `userData/lexicon/`，每次启动都会被发布源整文件覆盖，就地改的词下次启动就没了。要加自己的词请写进用户词典；同名词可以两本各存一份。

**用户库 `terms` 表结构**（拆分后实际只存 `dictionary='user'` 的行；system 词条在 `userData/lexicon/` 的子库里，表结构不同，见上文）：

```sql
CREATE TABLE terms (
  id          TEXT PRIMARY KEY,
  dictionary  TEXT NOT NULL DEFAULT 'user',   -- 'system' | 'user'
  term        TEXT NOT NULL,                  -- 小写规范化匹配词
  label       TEXT NOT NULL,                  -- 展示名（可保留大小写）
  category    TEXT NOT NULL DEFAULT 'other',  -- language/framework/database/middleware/infra/tool/concept/other
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE(dictionary, term)
);
```

**批量灌词（少量词，直接 SQL）**：`id` 只要唯一即可，用 `randomblob` 生成；`INSERT OR IGNORE` 靠唯一键去重，重复执行安全；`term` 必须小写。

```bash
sqlite3 "$HOME/Library/Application Support/indekkusu/indekkusu.db"
```

```sql
WITH wanted(term, label, category) AS (
  VALUES ('ClickHouse','ClickHouse','database'),
         ('WebStorm','WebStorm','tool'),
         ('Hadoop','Hadoop','framework')
)
INSERT OR IGNORE INTO terms (id, dictionary, term, label, category, note, created_at, updated_at)
SELECT lower(hex(randomblob(16))), 'user', lower(term), label, category,
       '批量导入', datetime('now'), datetime('now')
FROM wanted;
```

**批量灌词（几千条，CSV）**：准备 `terms.csv`，首行为表头 `term,label,category`，之后每行一个词。

```bash
DB="$HOME/Library/Application Support/indekkusu/indekkusu.db"
sqlite3 "$DB" "CREATE TABLE bulk_terms(term TEXT, label TEXT, category TEXT);" \
  ".mode csv" ".import --skip 1 /绝对路径/terms.csv bulk_terms" \
  "INSERT OR IGNORE INTO terms (id,dictionary,term,label,category,note,created_at,updated_at) \
   SELECT lower(hex(randomblob(16))),'user',lower(term),label,category,'CSV 批量导入',datetime('now'),datetime('now') FROM bulk_terms;" \
  "DROP TABLE bulk_terms;" \
  "PRAGMA integrity_check;"
```

改完启动应用，切到「用户词典」应能看到新词（顶部「用户词典」计数变化），再点「重建出处」即可让这些词参与分词与出处地图。**全部词条都进分词表**，没有启用开关；大量词条由 `term-matcher.ts` 的首字符分桶最长匹配承载，已实测 3000 条批量灌入后 3639 词分词器构造约 12ms。


**【应用分析】**（左侧导航第 2 项）：

1. 进入页面自动扫描本机（macOS `system_profiler SPApplicationsDataType`，Windows 注册表 `Uninstall` 项，Linux `.desktop` 文件），归一化为统一结构、去重并过滤输入法/服务等系统内部组件；实测本机 252 个应用约 3 秒。
2. 顶部是**三步流程条**（① 扫描本机应用 → ② 选择分析模型 → ③ 分析并查看），完成/进行中/待办三态一目了然，点击任一步可直接跳到对应动作；下方主操作条只做两件事：**选分析模型** + **选分析范围**（`待分析的应用` / `全部应用（重新分析）` / `仅当前应用`），右侧唯一的「开始分析 N」主按钮按范围执行，分析中就地变进度条并切换为「停止分析」。次要操作（重新扫描、刷新应用图标、清空分析缓存）收进右上角「更多」菜单。详情页的「重新分析」等价于范围选「仅当前应用」。批量任务串行执行，显示当前应用、完成数、百分比，可随时停止。
3. 每个应用会并发发起多路检索：`"<名称> 是什么 功能 用途 类别"`、`"<名称> open source github alternatives"`、`"best <名称> alternatives"`，以及 GitHub 仓库候选搜索；网页摘要与候选仓库（含 star）一起作为证据交给模型。
4. 模型被要求输出严格 JSON：`category`（类型）、`description`（作用）、`openSource`、`githubUrl`、`license`、`alternatives`（2-4 个同类可替换软件，含理由 / 开源状态 / 仓库地址）。
5. **star 校正**：模型给出的仓库地址会用 `GET /repos/{owner}/{repo}` 拿真实 `stargazers_count` 覆盖，避免幻觉；无法印证的仓库地址会被清空。替代品中带地址的也做同样校正。
6. 详情区展示**本机使用情况**（累计使用 / 最后使用 / 活跃天数 / 前台时长 / 会话数与平均时长）、类型、作用、GitHub 地址 + star 徽章 + 许可证、同类替换推荐卡、可折叠的网络检索来源、分析模型与证据类型（联网命中 / 仅模型知识）。
7. 顶部概览条右侧可切换「应用清单 / **使用洞察**」。洞察视图以**使用时长**为唯一排序标准：`应用时长词云`（字号、颜色、发光按排名映射）＋ `时长排行榜`（渐变横向条，Top 6/10/15）＋ `时长构成`（Top 5 + 其他环形图），底部给出累计时长、最耗时应用占比、Top 10 占比等结论。控件可切换**词云形状**（圆形/星形/菱形/五边形/三角/心形）、**三套配色**（霓虹紫蓝/极光青绿/熔岩暖橙）与**词数**（Top 20~80）；悬停看时长/次数/会话/活跃天数，点击任意词或条形会跳回清单并选中该应用。

> **本机使用数据与图标**（`app-usage.ts`）：扫描结果一到就异步补齐，不阻塞列表显示。图标走**流式 IPC**：`apps:icons` 只启动任务，每采集到一个图标就以 `apps:icon` 事件推送单条（单条最大约 13KB），结束发 `apps:icons:done`。绝不允许把几百个 base64 聚成一个 map 一次性返回——实测本机 252 应用 1.52MB 的聚合 payload 会让 V8 ValueSerializer 序列化时卡住并 SIGTRAP 闪退（DiagnosticReports 4 份崩溃报告同一栈顶）。macOS 用 `mdls` 批量读 Spotlight 的 `kMDItemUseCount`（累计使用次数）、`kMDItemLastUsedDate`、`kMDItemUsedDates`（活跃天数）与 `kMDItemCFBundleIdentifier`；再用 `/usr/bin/sqlite3` 只读查 `~/Library/Application Support/Knowledge/knowledgeC.db` 的 `/app/usage` 事件，得到会话数与累计前台秒数，按 bundle id 与 Spotlight 对齐。Windows 读注册表 `UserAssist`（ROT13 值名 + REG_BINARY 计数），Linux 读 `recently-used.xbel`。图标由 `Info.plist → CFBundleIconFile → sips` 转 64px PNG（Windows 用 `ExtractAssociatedIcon`），缓存到 `userData/app-icons`，二次加载直接命中磁盘。
>
> 界面支持按**使用次数 / 最近使用 / 使用时长**排序，以及「常用」「近 7 天」筛选；列表徽章与顶部概览条直接显示统计值。KnowledgeC 受 TCC 保护，未授予「完全磁盘访问权限」时会自动降级为只用 Spotlight 数据，并在页面顶部给出授权提示。实测本机：252 个应用中 122 个有使用记录、Chrome 36573 次 / 568 活跃天 / 41.7 小时，采集耗时约 0.8 秒。

> **可视化实现**（`renderer/components/charts/`）：两套图表库分工——ECharts 系列由 `EChart.tsx` 统一封装 `echarts.init / setOption / ResizeObserver / dispose / click` 并注册 `echarts-wordcloud`（词云/时长榜/构成环图）；术语关系图谱 `TermGraphChart.tsx` 直接用 AntV G6 的 `new Graph()`（`layout` 由 `graph-layouts.ts` 按所选的 19 种算法之一生成，按画布与节点数自适应间距参数（标签纳入碰撞尺寸 + 通用碰撞松弛 + 收敛后按画布比例拉伸 + `render()` 后 fitView 与缩放下限）；`behaviors: hover-activate/click-select` 做一跳邻居高亮，`plugins: minimap/tooltip` + `NodeEvent.CLICK` 溯源 + `AFTER_TRANSFORM` 同步缩放显示），走 `React.lazy` 独立分包；`model.ts` 的 `buildWeightedApps()` 负责按 `usageSeconds` 降序构造权重数据，字号用 `sqrt(时长)` 压缩长尾后交给 `sizeRange` 线性映射，颜色按排名从当前调色板取色；`palette.ts` 用 MutationObserver 跟随 `html[data-theme]` 切换深浅配色并触发重绘。全部为纯前端渲染，不新增 IPC 通道；切回清单时 ECharts 实例正常销毁。若系统未授予时长数据，视图会明确改为「按使用次数降序」并给出授权提示。

结果按 `appId` 存 `app_analyses` 表，命中缓存不重复消耗模型与网络请求；默认范围「待分析的应用」只跑没分析过的，选「全部应用」会忽略缓存重跑。「更多 → 清空分析缓存」与「更多 → 刷新应用图标」是两个独立操作，互不影响。联网全部失败时降级为「基于模型知识」，模型仍会给出作用/类型/推荐，只是不声称有仓库地址。

> 交互约定：不再有「分析未分析」这类把状态和动作叠在一起的按钮；状态由流程条与步骤条表达，动作只有一个主按钮，范围由下拉明确选择。无模型、无待分析应用、扫描中、分析中时主按钮自动禁用并给出原因文案。

> 网络检索免密钥：Bing HTML 为主、DuckDuckGo HTML 为备；GitHub 搜索 API 未登录限额较低，若已在知识库页登录 GitHub（PAT / Device Flow），会自动复用 token 提高限额。所有请求带 12 秒超时与内存缓存，任一失败不影响其余链路。

**新建知识库采用分步向导**（`CreateKnowledgeWizard.tsx`），侧栏只负责导航与选择，不再把表单、来源选项、创建按钮挤在一起：

1. **选择来源**：五张大卡片展示说明与适用格式，单选后进入下一步；
2. **配置信息**：先填名称/描述，再按来源展开专属配置——本地目录/工程文档用「选择目录」（`dialog:pickDirectory` 只记录路径），GitHub 来源内嵌登录与仓库多选（支持一键全选），S3 来源内嵌连接配置 + 目录前缀 + 对象勾选（支持一键全选 / 留空=整目录）；
3. **导入内容**：汇总确认 + 「接下来会发生什么」三步说明，点「创建并导入」后建库并自动导入，完成后展示导入统计。

步骤条支持回退到已完成步骤，ESC / 点击遮罩可关闭；创建成功但导入失败时保留 `createdKbId`，重试不会重复建库。知识库主页按「来源信息条 → 文档内容 → 继续导入」分层，空库显示「下一步 · 导入内容」引导。

**知识库五种数据来源**（向导第 1 步选择，创建后即固定）：
- **手动上传**：把文件或文件夹**直接拖拽**到文档区（支持整个目录递归），或点「选择文件」「导入文件夹」；
- **本地文档目录**：选择文件夹，递归遍历其中的 `.md/.markdown/.docx` 与源码、配置文件；
- **工程文档**：选择工程根目录，**按代码工程处理**：README、设计说明等文档与 `.java/.vue/.js/.ts/.py` 等源码、配置都进检索，自动忽略 `node_modules/.git/dist/build` 等依赖与构建目录，单文件上限 2MB、总量上限 3000 文件；
- **GitHub 仓库**：在面板中登录（两种方式）→ 列出可访问仓库 → 可逐个导入，也可**勾选 / 一键全选后批量导入**。向导里多仓库勾选会**合并建一个知识库**（文档名加「仓库名/」前缀区分来源，`source_meta` 存 `{repos:[...]}`，溯源按前缀匹配拼 blob 链接）；知识库详情里的批量导入同样合并进当前库。导入采用**三档文件获取策略**：先拉 Git Trees 文件树（顺带提前识别空仓库返回 `mode:'empty'`），可识别文件 ≤1000 个且总体积 ≤8MB 时走**按需直链**（raw.githubusercontent.com CDN + 8 路并发，**图片 / 视频 / 二进制一个字节都不下载**，`mode:'files'`）；内容更大走整包 codeload zip（zip 单文件无法绕开图片，解压时过滤，`mode:'archive'`）；归档失败再退回逐文件 contents API（`mode:'api'`）。按代码工程收录 Markdown / Word / 源码与配置（上限 3000 文件、40MB，单文件 2MB），同名文档（含前缀后的完整名）已存在则跳过；docx 走临时文件交给 mammoth 解析，避免二进制按文本读乱码。
  - 登录方式一 **设备码（Device Flow）**：适合桌面应用，需先填自己的 OAuth App Client ID（GitHub → Settings → Developer settings → OAuth Apps 创建），再按提示在浏览器输入设备码；
  - 登录方式二 **个人访问令牌（PAT，推荐）**：创建时勾选 `repo` 权限即可读取**私人仓库**，令牌仅保存在本机数据库；
  - 文档解析后每块内容带文件路径前缀，引用可溯源到具体文件。
- **S3 对象存储（兼容存储）**：在面板里填 Endpoint / Region / Bucket / Access Key ID / Secret Access Key 并保存（**凭据仅存本机 settings 表**，视图不回传密钥明文，编辑其它字段留空密钥即沿用），点「测试连接」验证后填目录前缀（留空=桶根目录）→「列出」→ 勾选要导入的对象（不勾选=整个目录）→「从 S3 导入并建索引」，导入完成立刻重建 MiniSearch 索引。基于 `@aws-sdk/client-s3`（**纯 JS，不引入原生模块**），`forcePathStyle` 开关兼容 MinIO / 阿里云 OSS / 腾讯云 COS 等自建服务与 AWS 官方 S3；`ListObjectsV2` 自动分页（上限 1000 对象），过滤隐藏/依赖/构建目录与不支持类型、单对象 2MB 上限、总量 3000 文件 / 40MB，同名（相对前缀路径）已存在则跳过，下载响应体兼容 SdkStream 与原生 Readable 两种形态。知识库详情里可对 s3 来源库继续导入，`source_meta` 存 `{bucket, prefix}`。

**技能配置**：左侧导航「技能配置」页管理可复用的指令（技能）——名称、描述（何时使用）、指令（Markdown）、启用开关，数据存本地 SQLite `skills` 表；同名（忽略大小写）不允许重复。

- **手动启用**：对话输入框上方的「技能」按钮可多选，选择随会话配置保存（`conversations.skill_ids`）。被勾选的技能指令**直接注入系统提示**，要求模型必须遵循；
- **模型按需调用**：未勾选但已启用的技能，会合并成一个工具 `use_skill(name)` 暴露给模型（工具描述里列出「名称：描述」，`name` 参数带 `enum`），模型判断匹配时调用，工具返回该技能的完整指令；聊天/工作两种模式都可用，调用过程以工具事件显示在回答上方；
- **停用**的技能两种方式都不会出现；工作模式下技能工具与文件工具（`list_files`/`read_file`/`write_file`/`search_files`）并存，共用 8 轮工具循环。

**技能文件包（开源技能导入）**：`技能配置 → 导入技能包`，支持三种来源——本地文件夹、本地 `.zip`、GitHub 链接（`https://github.com/owner/repo` 或 `…/tree/<ref>/<子目录>`，私有仓库复用设置里的 GitHub Token）。实现见 `src/main/skill-package.ts`：

- **识别规则**：包根目录的 `SKILL.md` 优先；根目录没有时，整个包里只允许有一个 `SKILL.md`（最多向下 3 层）。多个入口说明是「技能合集」仓库，会报错并列出候选目录，提示改用子目录链接；
- **解析**：极简 YAML frontmatter 解析（支持 `key: value`、引号、`|` / `>` 块标量），`name` / `description` 成为技能名称与描述，frontmatter 之后的正文即指令；
- **落地**：整包复制到 `userData/skills/<uuid>/`，数据库 `skills` 表记录 `source='package'`、`package_path`、`files`（相对路径清单）、`source_url`；删除技能时连同包目录一起清理，覆盖导入时清理旧目录；
- **限制**：跳过 `node_modules` / `.git` / `dist` 等目录与隐藏目录，单包最多 600 个文件、25MB，单文件 5MB，路径做目录穿越校验；
- **网络**：GitHub 下载走 Electron `net.fetch`（遵循系统代理，国内直连常超时），失败再退回 Node 全局 `fetch`；
- **问答时**：技能被取用（手动注入或 `use_skill`）时，指令末尾会附上包内文本文件清单，并多出一个工具 `read_skill_file(skill, path)`，模型按需读取参考文档 / 模板 / 脚本；读取限制在包目录内（沙箱），拒绝二进制与超过 512KB 的文件。

**技能文件包（开源技能导入）**：`技能配置 → 导入技能包`，支持三种来源——本地文件夹、本地 `.zip`、GitHub 链接（`https://github.com/owner/repo` 或 `…/tree/<ref>/<子目录>`，私有仓库复用设置里的 GitHub Token）。实现见 `src/main/skill-package.ts`：

- **识别规则**：包根目录的 `SKILL.md` 优先；根目录没有时，整个包里只允许有一个 `SKILL.md`（最多向下 3 层）。多个入口说明是「技能合集」仓库，会报错并列出候选目录，提示改用子目录链接；
- **解析**：极简 YAML frontmatter 解析（支持 `key: value`、引号、`|` / `>` 块标量），`name` / `description` 成为技能名称与描述，frontmatter 之后的正文即指令；
- **落地**：整包复制到 `userData/skills/<uuid>/`，数据库 `skills` 表记录 `source='package'`、`package_path`、`files`（相对路径清单）、`source_url`；删除技能时连同包目录一起清理，覆盖导入时清理旧目录；
- **限制**：跳过 `node_modules` / `.git` / `dist` 等目录与隐藏目录，单包最多 600 个文件、25MB，单文件 5MB，路径做目录穿越校验；
- **网络**：GitHub 下载走 Electron `net.fetch`（遵循系统代理，国内直连常超时），失败再退回 Node 全局 `fetch`；
- **问答时**：技能被取用（手动注入或 `use_skill`）时，指令末尾会附上包内文本文件清单，并多出一个工具 `read_skill_file(skill, path)`，模型按需读取参考文档 / 模板 / 脚本；读取限制在包目录内（沙箱），拒绝二进制与超过 512KB 的文件。

**外观设置**：左侧导航独立的「外观设置」页（与「模型配置」分开），可切换主题、连续调节窗口不透明度，偏好全部自动保存：

- **主题**：深色 / 浅色两套完整配色（shadcn CSS 变量体系），首帧无闪烁（index.html 内联脚本从 localStorage 预应用，App 启动后用数据库真实值校正）；
- **窗口不透明度**：唯一的透明度滑块 0%～100%，**背景、顶部标题栏、左侧导航栏、内容区卡片（含对话面板）底色统一使用同一个值**，没有任何磨砂、模糊、反光或颗粒；**文字与按钮本身始终保持清晰**。实现方式是渲染层纯色遮罩 `.window-backdrop`、`.chrome-panel`（顶部栏/侧边栏）和 `.surface`（卡片/对话面板等）的背景 alpha 都直接取自 `--backdrop-opacity`（无反转），0% 时连卡片底色一起完全透出桌面。**刻意不使用 `BrowserWindow.setOpacity()`**（那会把文字和按钮也一起变透明）。因 v2 语义由「透明度」改为「不透明度」，偏好 key 升级为 `windowOpacityV2`，旧值自动丢弃回退到全透明。

实现机制（关键）：
1. macOS 窗口 `backgroundColor: '#00000000'` + `transparent: true`，桌面直接透出；不使用 vibrancy（系统模糊层会破坏“纯透明度”）；
2. Win/Linux 不支持透明穿透，建窗时用主题色的不透明底色兜底；背景滑块在这两个平台上不会透出桌面；
3. `html/body/#root` 始终透明，桌面透出量只由 `.window-backdrop` 的 opacity 决定。

> **透明窗口的代价**：`transparent` 窗口的透明区域无法拖动/点击，请用标题栏空白处移动窗口。透明效果由系统合成器绘制，`capturePage()` 截图**截不到**桌面透出，需肉眼在真实桌面观察。

---

## 五、打包便携版（单文件 exe）

```bash
npm run dist:portable
```

产物：`release-portable/Indekkusu-1.0.0-win-x64-portable.exe`，双击即用，不写安装目录。

**资源嵌入**：`sql-wasm.wasm` 通过 `extraResources` 放到安装目录 `resources/` 根目录；主进程用 `app.isPackaged` 判断从 `process.resourcesPath` 加载，开发时从 `node_modules/sql.js/dist/` 加载。

---

## 六、制作标准安装包（NSIS）

在 **Windows 本机** 执行（安装包封装需要系统文件操作权限）：

```bash
npm install
npm run dist
```

产物：`release/Indekkusu-1.0.0-win-x64-setup.exe`

配置要点（`electron-builder.yml`）：
- `oneClick: false`：显示完整安装向导
- `perMachine: false`：当前用户安装，不需要管理员权限
- `createDesktopShortcut: true` + `createStartMenuShortcut: true`：桌面与开始菜单快捷方式，卸载时自动清理
- 卸载入口：安装后可在「设置 → 应用」或开始菜单中卸载
- `win.icon: build/icon.ico`：安装图标、exe 图标、快捷方式图标

**当前 macOS 环境的验证状态**：`release/win-unpacked/` 已成功生成（含 `Indekkusu.exe` 239 MB、`app.asar` 50 MB、`sql-wasm.wasm` 672 KB），证明打包配置与资源嵌入正确；NSIS 封装阶段被沙箱的 `safe-delete` 策略拦截（7zip 临时文件删除被拒），在你本机执行 `npm run dist` 即可正常产出 setup.exe。

---

## 七、测试与排错

### 已通过的验证

| 项目 | 结果 |
| --- | --- |
| TypeScript 类型检查（渲染+主进程） | 通过 |
| Vite 生产构建 | 通过（3534 模块；Streamdown + Shiki 代码高亮后主包约 2.31 MB / gzip 737 KB，语言包按需分包） |
| 数据库初始化 / 建表 / 平滑迁移 / 落盘 | 通过 |
| Markdown 解析 → 分块 → 入库 | 通过 |
| 中文 MiniSearch 检索（含相关度） | 通过 |
| 导入 md → 分块 → 索引失效 → 命中 → 懒加载重建 → 手动重建 → 删除再失效 全链路 | 通过（18 项断言） |
| 会话 / 消息 / 引用 / 运行事件持久化 | 通过 |
| 会话级配置（模型 + 多知识库 + 工作目录）持久化与还原 | 通过 |
| 多知识库合并检索并按相关度统一编号引用 | 通过（2 库命中，引用带库名归属） |
| 工作模式 function calling 工具循环（工具结果回填上下文） | 通过 |
| 工作目录工具真实写文件 / 路径越界沙箱拦截 | 通过 |
| 纯聊天模式不带任何工具、RAG 资料注入 | 通过 |
| AI Elements 界面六种状态截图核对（空态/模型面板/知识库面板/聊天消息/工作空态/工作消息） | 通过 |
| 本机应用扫描烟测（macOS） | 通过：252 个应用、3.2s、字段归一化、无重复、系统内部组件已过滤 |
| 应用分析链路（DDG/Bing 解析、GitHub 搜索、star 校正、模型结构化、缓存命中、批量进度） | 通过（20 项断言） |
| 真实联网烟测 | 通过：Bing 3 条网页摘要、GitHub 搜索 + `obsproject/obs-studio` 80794 stars / GPL-2.0 |
| 应用分析页截图核对（总览 / 开源详情 / 三步流程 / 更多菜单 / 范围切换 / 分析中进度 / 使用统计详情 / 次数排序 / 常用筛选 / 使用洞察 / 星形词云 / 浅色主题洞察） | 通过（18 张） |
| 检索交互截图核对（知识库索引状态 / 检索测试空态 / 命中片段与高亮 / 对话页发送前预览） | 通过（4 张） |
| 使用时长权重排序与降级逻辑 | 通过（10 项断言：时长降序、排名、累计、降级次数排序、空态） |
| ECharts 运行时（3 张图表真实绘制 / 主题切换重绘 / 切回清单销毁实例） | 通过 |
| 使用统计与图标真实链路（mdls 分组解析、KnowledgeC 聚合对齐、sips 图标、磁盘缓存、清缓存） | 通过（20 项断言，252 应用中 122 个有记录） |
| 真实 preload → IPC → 主进程通道打通（apps:usage / apps:icons） | 通过 |
| 中文输入法组合输入守卫（选字「确定」不误发 / 不打断输入法 / 正常回车仍发送 / Shift+Enter 换行 / 检索测试与 GitHub 登录框同理） | 通过（6 组真实渲染进程 DOM 事件序列断言） |
| 流式完成去重（单次提问一条回答 / 双入口只发一次请求 / 重复 done 幂等 / error 清理占位 / 失败后可重发） | 通过（5 组模拟流式事件断言） |
| 术语字典主进程链路（旧库迁移 / 系统词典版本同步 / 用户词典逐条隔离不覆盖 / 删除保护 / 3000 条批量灌入 / 匹配器边界与最长匹配 / 出处重建 / 图谱 / 用户词典导入导出 / 分词即时生效） | 通过（46 项断言；3639 词分词器构造 12ms） |
| 直接维护 SQLite（复制真实 db 用 `sqlite3` CLI 灌入 VALUES 与 CSV 两批词、唯一键去重、`PRAGMA integrity_check`） | 通过（副本实测，不改动用户数据） |
| 术语页运行时（系统/用户词典分段与只读 / 无自动发现概念 / 数据文件真实路径与一键定位 / 用户词补录 / 类别筛选 / 出处路径与片段 / 图谱实例与绘制 / 重建出处） | 通过（30 项真实渲染进程断言） |
| 术语页截图核对（用户词典 / 系统词典出处详情 / 类别筛选 / 关系图谱 / 补录后） | 通过（5 张） |
| 应用图标流式 IPC（扫描后逐条到达 / 采集态结束 / 刷新反馈 / 列表 img 渲染） | 通过（10 项真实渲染进程断言） |
| 图标流式真实采集（本机 252 应用 235 图标 / 单条 ≤12.6KB / 总 1.52MB 拆分为独立事件 / 1.0s 完成） | 通过（真实主进程探针） |
| 图谱分块拉取端到端（真实库 378195 出处：graph 元信息 263B / nodes 1418 分 8 块、links 9000 分多块 / 单块峰值 ≤212KB / 并发拉取 / release 后失效 / 出处词频截断 20000 行 / 真实 UI 渲染出截断提示与 G6 画布） | 通过（28 项断言，真实主进程 + 真实 preload + 真实 SQLite） |
| GitHub 工程聚合节点（github 来源 0 文档节点 / 词条直连工程聚合边 2068 条 / 工程节点带真实文档并集数 19822 / 每库一个工程节点 / 本地来源仍按文档展开 / 图谱降为 2079 词 + 2 工程 + 84 文档 + 2902 连线且无需截断） | 通过（31 项断言，真实开发环境） |
| Windows 可执行目录生成 | 通过 |

### 常见问题

| 现象 | 处理 |
| --- | --- |
| 知识库对话问一次却出现两条一模一样的回答 | 已修复：根因是 `setMessages` 的 updater 在渲染阶段才执行，而 `streamIdRef.current` 紧接着被置 `null`，占位的流式消息没被过滤、正式回答又追加了一遍。现在在回调里把 ref 固化到局部常量再用于 updater；同时给 `send()` 加同步重入锁，杜绝双击/双入口发两次请求 |
| 中文打到一半按「确定」选字就把消息发出去了 | 已修复：输入框统一走 `src/lib/ime.ts` 的 IME 守卫（`isComposing` + `keyCode 229` + compositionend 后残留 Enter 只吞一次），组合态的 Enter 完整交给输入法、不 `preventDefault`；普通回车发送、Shift+Enter 换行不受影响。检索测试、GitHub 令牌框同样处理 |
| 应用分析页图标采集时卡住然后闪退 | 已修复：旧实现把全部应用图标 base64 聚成一个大 map 一次性经 IPC 发送，V8 ValueSerializer 序列化超大 payload 时崩溃。现在改为流式逐条推送（`apps:icon` 事件），单条仅几 KB；另对超过 40MB 的巨型 icns 直接跳过，避免 sips 解码拖慢 |
| 术语页渲染图谱时卡住然后闪退 | 已修复：同一类根因。用户库出处实测 37.8 万条，`terms:graph` 整图（含 base64 图标节点 + 上万连线）一次性返回直接撑崩 ValueSerializer。现在主进程构建后只回 token 元信息，渲染层按 384KB 预算分块拉取 nodes/links；同时 `buildGraph` 按**词频优先**截断出处边到 8000 条、文档节点封顶 1000（界面琥珀提示），全量出处改为 SQL 聚合统计 + 截断 20000 行分块下发，词条详情按需查单词条。探针实测：37.8 万出处全流程 6s、单块峰值 ≤212KB、真实 UI 渲染正常零崩溃 |
| 系统词典升级会覆盖我自己加的词吗 | 不会。`terms` 表用 `dictionary='system'|'user'` 物理分开，升级只读写 system 行；同名词也允许两本各存一份（唯一键 `(dictionary, term)`）。自己的词请放用户词典或用「补录词条」 |
| 直接从 SQLite 灌词后检索没变化 | 行需包含 `dictionary`（`system`/`user`）、`term`（小写）、`label`、`category`、`note`、`created_at`、`updated_at`，唯一键 `(dictionary, term)`；灌完点一次「重建出处」让索引失效重建，下一次检索即生效。全部词条都参与分词，没有启用开关 |
| 数据文件在哪 / 用外部工具改了没生效 | 术语词典页点「数据文件」直接定位，说明条可复制完整路径。必须**退出应用再改**：`sql.js` 每次写操作都会把内存态整文件覆盖写回。改完重启并点「重建出处」（详见上文「SQLite 数据文件在哪里」） |
| 为什么系统词典不能编辑/删除 | 系统词典由应用版本同步维护，避免升级时被覆盖或产生歧义；要加自己的词请切到「用户词典」，用「补录词条」或导入 JSON |
| 词条 Logo 为什么有的不显示 | Logo 是发布者跑 `npm run lexicon:crawl` 时采集并存进内置库的，未命中的词显示类别首字母。发布者可加大 `--icon-limit` / `--icon-wiki-limit` / `--icon-max-bytes` 全量重跑（实测约 38.5% 覆盖率，剩下的多是抽象概念词本身没有 logo）；用户词典的词不自动采图标 |
| Navicat / Photoshop 这类软件名怎么补 | 新数据源 `software` 已默认开启，会采软件专属 Wikipedia 分类 + `SOFTWARE_SEED_TITLES` 必采清单，统一归到 `tool` 并优先配 logo；只想补软件用 `--sources software`，要更多用 `--max-software 3000` |
| 出处路径显示为文档名而不是完整路径 | 手动上传的知识库没有目录来源，`documentPath()` 会退化为文档名；本地目录 / 工程文档 / GitHub 来源分别给出本地绝对路径与 blob 链接 |
| 模型报 401 / 404 | 检查 Base URL 是否以 `/v1` 结尾（DeepSeek/OpenAI）；Ollama 用 `http://localhost:11434/v1` |
| 检索不到中文 / 问答没有引用 | 先到「知识库 → 检索测试」看分块数是否大于 0、试搜是否命中；中文按 2-gram 切分，尽量用文档中出现过的连续词。增删文档会自动失效并后台重建索引，状态条会显示构建进度；发送前也可用对话页「检索预览」确认。**注意：索引没建完时是部分检索结果**，问答状态里会标注「索引构建中 x%，本次为部分检索结果」 |
| 问答提示「索引还没构建」 | 提问不会自动构建索引。选中未构建的知识库提问时，会提示去「知识库」页面选中该库后点「重建索引」（后台异步构建，状态条显示进度），构建完成后再提问即可 |
| 索引状态显示「后台构建 x%」/「磁盘读回中」 | 导入 / 更新 / 删除文档后索引在后台异步重建（大库需几分钟，期间可正常使用，检索基于部分索引）；构建完成后索引落盘，应用重启后在窗口首帧之后**后台异步读回、无需重建**（大索引可能需数十秒，标题栏显示「索引加载中 x/y」，界面全程可操作，提问会自动等待读回完成）。读回完成自动变「已就绪」 |
| 窗口透明度不生效 | Win/Linux 不支持窗口透明穿透，只在 macOS 上生效；macOS 若看不到桌面，请确认「外观设置 → 窗口不透明度」不是 100% |
| 工作模式报错「路径超出工作目录范围」 | 模型给工具传了 `..` 或绝对路径，沙箱已拒绝；可让它改用相对路径重试 |
| 模型不调用工具，只给建议 | 部分模型对 function calling 支持有限；换用明确支持 tools 的模型（如 deepseek-chat / qwen-plus / gpt-4o 系列） |
| 切回旧会话后选择器状态变了 | 选择器按会话保存，切换会话会自动还原该会话上次使用的模型/知识库/工作目录 |
| 「开始分析」按钮是灰的 | 按流程条检查：未配置模型（②）、还没扫描出应用（①）、或所选范围没有目标（如全已分析）。切换「分析范围」为「全部应用（重新分析）」即可重跑 |
| 应用分析显示「网络检索未命中，基于模型知识」 | 网页检索源被网络环境阻断；联网恢复后点详情页「重新分析」即可（GitHub star 查询不受影响） |
| 应用分析 star 显示「—」 | GitHub API 触发限流或仓库地址未确认；在知识库页登录 GitHub 复用 token 可提高限额 |
| 扫描到的应用数比预期少 | 系统内部输入法/服务/校准器组件被刻意过滤；Parallels 等虚拟机会被计入 |
| 问答里代码块 / Markdown 在深色主题下看不清 | 已修复：Tailwind 的 `dark:` 变体已通过 `@custom-variant` 绑定到应用主题（`html[data-theme]`）而非系统偏好。若你遇到类似问题，检查是否是「系统浅色 + 应用深色」的组合——第三方组件库（Streamdown 等）的深色切换都依赖这一绑定 |
| 应用没有使用次数/活跃天数 | 该应用 Spotlight 无 `kMDItemUseCount`（未建立索引或从未启动）。点「重新扫描」刷新；不影响联网分析 |
| 前台时长与会话数不显示 | KnowledgeC.db 受 TCC 保护：在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」授权本应用后重新扫描；授权前仍保留 Spotlight 的次数与天数 |
| 词云显示「按使用次数降序」而非时长 | 同上，系统未授予时长数据时的自动降级；授权并重新扫描后会自动切回使用时长排序，页面顶部会明确标注当前权重标准 |
| 词云文字互相压叠 / 词太密 | 在洞察控件里减小「词数」或切换形状；字号映射已用平方根压缩长尾并加大碰撞网格 |
| 应用图标显示为灰色占位 | 该 `.app` 无 `CFBundleIconFile` 且 Resources 下无可转换的 `.icns`（或用 `Assets.car`）；点「清缓存」可强制重新提取 |
| Windows Defender 误报 | 无原生模块、无加壳，误报概率低；若出现可加白名单。正式发行建议代码签名（OV/EV 证书） |
| DLL 缺失 | 本方案不依赖额外 DLL；仅需 Windows 10 1809+ 自带的 WebView2/系统库 |
| 中文路径 | 文档与数据库路径均经 Node `path` 处理，支持中文目录与文件名 |

### 目标系统实测说明

Win10 与 Win11 的窗口圆角、毛玻璃和 WebGL2 行为有差异，界面效果需在你的目标系统上实测。用户数据目录：`%APPDATA%/indekkusu/indekkusu.db`（Windows）；内置词典发布源由安装包放到 `resources/lexicon/indekkusu.db`，启动时覆盖到 `%APPDATA%/indekkusu/lexicon/indekkusu.db`。

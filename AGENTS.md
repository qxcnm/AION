# AI 项目交接：AION（暂名）

用户将下一步研发和日常技术取舍交给本项目的 AI。用简体中文沟通，直接报告可运行的成果、复现方法、实测数据与尚未解决的问题。每次接手先检查当前文件和上次验证结果，再决定下一步。可质疑先前提案，技术决策以实验为依据。

## 用户的目标

- 创造一门适合 AI 自己表达、组合、修改、验证程序的语言，让 AI 通过实际使用持续改进它。允许探索二进制、图、状态转换或新的表示；人类可读性不作为内部形式的硬约束。以少量明确的语义开始，避免先建多套视图、IDE 和大型框架。
- 追求独立运行和自举。优先探索 Windows x86-64 极小机器码种子，逐渐发展为能编译自身的工具链。区分构建时工具、运行时依赖、操作系统接口、自举能力。借用已有工具时说明用途、保留原因和替换条件。长期目标是使生成的原生程序和自举工具链能脱离原宿主高级语言的运行时。
- 交付给人类的产品必须实际可见、可操作、可验证。后续标志性示例是用自创语言驱动一个可交互的小球世界，能移动、反弹、响应输入。允许自创输出方式，先实现最小可运行闭环。
- 过往工期、百分比和语言写法只是设想。不要据此宣称成果，或假定机器码越少、语法越短就越适合 AI。

## 安全与演化

安全与正确性优先。仅在本项目内进行可逆的本地研发。最小权限，明确边界，验证输入、范围、资源与失败路径。生成的程序只执行受限的已定义操作；首轮限本地纯整数计算和可观察结果。避免透传原始机器码、任意系统调用或执行未经检查的外部输入。执行自建示例须有超时。不能以测试通过率为由降低验收条件、伪造结果、扩大权限或关闭安全防护。涉及项目外修改、安装、发布、付费和不可逆操作时由用户另行决定。

项目自 v42 公开发布起采用根目录 `LICENSE` 中的 MIT + No Capture License（`LicenseRef-MITNC-1.1`）。用户已确认解除此前闭源限制，公开仓库为 `https://github.com/qxcnm/AION`。发布前核实远端、可见性、授权范围与暂存内容，排除个人信息、生成的 EXE、实验输出、日志和凭据。保留版权、许可及归属声明，不向其他仓库推送。公开发布不代表恢复暂停中的自主研发；后续发布按用户授权执行。

每轮保留可复现的基线与候选，使用独立预期值检查产物行为。记录有效和失败的选择、适用条件与下一步，支持回退。语言的长期演化通过有界实验进行，重要变化保留独立验收。按可测条件比较正确率、修改成本、开发时间、运行开销和真实模型用量；无法测量的指标标明。首轮先验证可执行性，后续再用未见任务对比现有工具。

## 首轮交付与后续路线

第一步：从最小的 AI 程序表示生成能直接运行的 Windows x64 原生产物。至少用两个不同输入程序产生不同计算结果，并用一个非法输入证明拒绝执行。给出一条可复现的构建与验收命令，写清实际依赖和局限。首轮允许用进程退出码配合可读的验证输出。先实测再决定下一步。

之后优先验证分支与受限状态变化、交互输出、编译器自举、独立重建与演化对照实验。次序可根据证据调整。每次推进到当前任务的明确验收点，留下接续所需的最少信息。

## 首轮实测与接续（AION v0）

- 在项目根目录运行 `node verify.cjs`（实测 Windows x64、Node.js v24.18.0，仅内置模块）。每次新建 `aion-run-*`，每个子进程限时 2 秒。`seed.cjs` 的 `compile(source)` 直接生成 PE32+；运行产物只需 Windows x64 的装载和入口返回机制，无 DLL 导入，不依赖 Node.js 或 CRT。构建和验收仍由 Node.js 承担，尚未自举；等原生编译器能独立重建并通过相同验收后再替换构建端。
- `.aion`：最多 1024 字节、1–64 行指令，首行 `set N`，后续限 `add N`、`sub N`、`mul N`。N 为十进制 u32，累加器按模 2^32 运算。`baseline.aion` 返回 32，`candidate.aion` 只交换加、乘顺序，返回 22。另测回绕、高位、满容量共 5 个正例通过；`invalid.aion` 第 2 行 `jump 0` 等 9 个反例均在写出和启动前拒绝。
- 两次修正后构建的 5 个文件逐字节一致，每个 1024 字节，两主例各含 22 字节指令。可用 `objdump -p -h -d <产物路径>` 额外复核；它曾发现仅查退出码漏掉的栈/堆字段偏移错误，已修正并加入回归检查。未测性能、工时、模型用量或 AI 表达效率。
- 基线提交 `6c1356a`。各轮用 `git log --oneline` 定位版本，需回退时保留历史，单独审查逆向变更。

## AION v1：受限状态与分支

- 继续运行 `node verify.cjs`。保留字节、行数和首行约束。新增 `and N` 位与、`gt N` 无符号大于（写回 0/1）；`load S` 读槽、`store S` 写槽且保留累加器、`plus S` 把槽加到累加器。S 为 0..7，独立 EXE 借 Win64 的 32 字节调用者预留区，每次启动清零。槽地址固定，程序无法指定指针。
- `skipz K` / `skipnz K` 在累加器为零 / 非零时跳过接下来 K 条指令，K 为 1..剩余指令数，可落到返回。先检查全程序，再按指令边界回填相对位移。单次最多执行 64 条 AION 指令。原单块代码上限 512 字节容不下连续 63 条 `gt`；改为按 512 字节对齐、最多两块，仍是单个只读可执行节。
- Windows x64 实测 15 个原生正例、18 个拒绝用例通过；v0 五个产物与历史文件逐字节一致。`branch.aion` 返回 28，阈值 11 改成 12 返回 7。`objdump` 复核跨 62 条指令跳到返回，位移 682 字节。非法回跳、越界、被跳过的非法写入均在产物写出前拒绝。
- 基线提交 `edb8695`。v1 程序启动时清零，只执行一轮；v2 复用同一编码器生成可逐帧调用的函数。

## AION v2 / Vector 原生小球（`c91bde7`，原帧程序现存 `ball-v2.aion`）

- 根目录 `node ball.cjs` 构建，双击打印路径中的 `AION.exe`。验收：`node verify.cjs && node verify-ball.cjs --capture`（Git Bash）；第二个命令重建成品，需交互桌面，自动打开并退出自己的窗口，可选 `--capture` 在同一输出目录保存 `frame.bmp`。方向键改变各轴方向，空格暂停/继续，暂停时 N 单步，R 重置并保留暂停状态，Esc 退出。撞墙时球和边框变橙，HITS 按碰撞轴计数。
- `start.aion` 从全零状态初始化；`ball.aion` 每帧执行一次。`seed.cjs` 的 `compileStep` 验证后生成 Win64 叶函数；槽 0..7 依次为 x、y、dx、dy、输入位（左/右/上/下为 1/2/4/8）、闪光帧数、碰撞计数、零。负速度用 u32 补码；尝试步进后无符号越界即反向，再从原坐标走一步。按当前速度 5/4 和初始位置恰好触边；任意速度的精确镜面反射尚未验证。
- `window.c` 是固定 Win32 输入、定时和 GDI 显示层。只把 8 槽指针交给 AION，绘图前检查坐标与闪光范围。16 ms 定时请求，最小化停步，轨迹限 18 点。构建用 Node.js 和本机 MinGW-w64 GCC 16.2.0 组装、编译窗口层和链接，验收另用 `objdump`、C 探针。成品仅导入 KERNEL32、USER32、GDI32；构建工具链尚未自举。验证程序限时 10 秒，成品自动验收限时 15 秒，人工启动由用户退出。
- 实测 Windows x64：v1 的 15 正例、18 反例通过。初始化 9 条/36 字节，帧程序 62 条/272 字节；两次构建的 8192 字节 EXE 逐字节一致。独立有符号模型逐槽比对 4096 帧、82 次碰撞，覆盖 16 种输入掩码，另验四角同时反弹、计数回绕与状态两侧哨兵。成品窗口经定向按键消息和客户区像素验收：自动运动、四向转向、暂停、单步、重置、第 45 帧触底、第 46 帧反弹、12 帧闪光到期、Esc 退出码 0。未测帧率、模型成本或表达效率。

## AION v3 / AI 实际使用入口（`0bc77e5`）

- 后续 AI 优先用 AION 完成适合 8 个 u32 槽的纯计算任务。先给独立预期，用 `node aion.cjs check < eligible.aion` 看单行 JSON 的 `expanded`、`instructions`、`stepBytes`，再用 `node aion.cjs run 0 0 64 0 65 0 < eligible.aion` 验证 `result` 为 2。命令在项目根目录用 Git Bash 执行。`run` 依次初始化 0..8 个十进制 u32 槽，缺省为零，临时生成原生 EXE，返回最后的累加器；程序值与命令退出码分离。输入限时 5 秒，子进程限时 2 秒，结束后清理。命令退出 0 成功、2 输入错误、1 运行错误；根据 `error` 和可用的 `line`、`row`（均从 1 开始）修正后重验。
- 首行 `set N`。`ifz` / `ifnz` 到配对的 `end` 在累加器为零 / 非零时执行，可嵌套。`each 0 2 720,1 3 360` 到 `end` 编译期按行展开；`$0`、`$1` 等仅代替完整数字操作数。表为 2..8 行、1..8 等宽列，不嵌套 `each`。块非空，结构化源码可用空格缩进，与手写 `skipz/skipnz` 互斥。原始 1024 字节、64 行和展开后 64 指令分别检查。`parse.cjs` 为两条编译路径共享入口。
- `eligible.aion` 将三组（指令数、失败数）映射到候选掩码：1..64 条且零失败才置对应位 1/2/4。`verify-ai.cjs` 把实际 baseline、candidate、invalid 的检查结果送入该程序得到 3，独立断言仍负责验收。故障注入：第三个参数行传入槽 8，定位到源码第 3 行、表第 3 行；换成槽 5 后原生结果 5。
- 全量验收 `node verify.cjs && node verify-ai.cjs && node verify-ball.cjs`。实测旧 15 正例、18 反例、4096 帧和窗口通过，另有 17 个结构/语法反例在两条编译路径拒绝、5 组非法初值拒绝。v0 五个 EXE 和 v2 窗口 EXE 逐字节复现。`ball.aion` 从 62 行缩至 54 行，手写跳距 7→0，展开仍为 62 条/272 字节。实验将两轴计数都改为 8 位回绕，旧版改 4 行、新版加 1 行，展开后同为 64 条且编码一致。仅测这一项修改成本；未测跨模型成功率、工时或用量。

## AION v4 / 批量原生执行（`c56aa75`，C 版现作对照）

- Git Bash：`node aion.cjs batch '[[360,180,5,4],[585,360,5,4]]' < ball.aion`。一次编译和启动，返回 `rows`，每组有 `result`（例中 184、356）和全部 8 槽 `state`。输入 JSON 参数最多 24576 字符、1..256 个独立初态，每组 0..8 个十进制 u32，缺省补零。任一组无效整批拒绝。单次只要累加器时用 `run`。
- `batch.cjs` 复用 `seed.cjs` 编码器及 `native.cjs` 的 MinGW 链接命令。`batch.c` 固定管道接口，单组输入 32 字节，输出 36 字节（结果在前，均为小端 u32），读完整批后执行，原生进程限时 2 秒，仅导入 KERNEL32。跨调用重用同一临时 EXE 可在同步 `withBatch` 回调内完成，回调结束清理。
- 全量验收 `node verify.cjs && node verify-ai.cjs && node verify-batch.cjs && node verify-ball.cjs`。通过 256 组返回值及 2048 槽独立比对、同一 EXE 的 4 个非法字节流及满载隔离、8 位计数修改实跑（双碰撞 254→0，原版 254→256）。v0 五个和 v2 窗口 EXE 与历史文件逐字节一致，4096 帧和实际窗口通过。
- 本机端到端对照：`eligible.aion`，第 i 组 `[i,0,64,i%2,65,0]`（i 从 0 开始），Node `execFileSync` 顺序调用命令，含进程启动、编译、链接和 JSON 解析，3 轮交替先后取中位。1 组 `run` 164 ms、`batch` 958 ms；16 组逐个 `run` 3005 ms、单批 985 ms。每次 `batch` 都重新链接，单组代价高。

## AION v5 / 直接生成批处理 PE（`4307587`）

- `check/run/batch` 仅用 Node.js 内置模块构建。`seed.cjs` 的 `buildBatch(source)` 只接受经语法验证的程序，`batch-layout.cjs` 固定管道读写、调用及边界检查。代码 RX、导入表和栈展开信息 R、缓冲区 RW。仅从 KERNEL32 导入 GetStdHandle、GetFileType、ReadFile、GetLastError、WriteFile。状态和命令见 v4；GCC 仍用于原生窗口和独立 C 对照。
- `verify-batch.cjs` 在找不到 GCC 的 PATH 中运行 CLI，含 256 组和全部槽。另用 GCC 编译 `batch.c` 作参考，3 种程序 × 11 个管道条件，退出码和输出逐字节一致，覆盖非管道、空、截断、满载、超量。新 EXE 分别 1536/2048/2560 字节。
- 系统耗时跨轮波动明显，本机同一时段取 `c56aa75` 的 v4 与 v5 交替运行 `batch`（沿用 v4 输入，3 轮中位）：1 组 2925→436 ms；16 组 2767→434 ms。含编译、启动和输出解析。

## AION v6 / 指令编码自举实验（`a73d542`）

- 新增 `shr N`：无符号右移，N 为 0..31，超界在解析期拒绝。运行 `node aion.cjs audit < encode-flow.aion` 检查候选与种子函数体（含返回）是否逐字节相同。仅执行种子编译的三个受限编码器，候选字节只作数据。Node.js 仍承担解析、展开、指令宽度表、跳距、分组、拼接、PE 和编译起点；尚未完整自举。
- `audit.cjs` 按 `forms` 把 12 种指令及内部返回分给 `encode-imm.aion`、`encode-slot.aion`、`encode-flow.aion`。槽 0/1 为操作编号及操作数（分支为正向字节位移，3..682，目标边界由宿主保证）；槽 2..4 为小端编码，槽 5 及返回值为长度，非法请求输出长度与数据均为零。三个函数分别复现自身 216、273、229 字节；小球 272、筛选器 159 字节一致。
- 全量 `node verify.cjs && node verify-ai.cjs && node verify-batch.cjs && node verify-ball.cjs && node verify-encode.cjs`。编码验收含 4 个手写向量、GNU `as`/`objcopy` 独立的 224 字节全指令样本、45 次右移和 16 组非法编码请求。v0 五个 EXE 与 v2 窗口逐字节复现，4096 帧与实际窗口通过。

## AION v7 / 三代受校验重建（`d486a1d`）

- Git Bash：`node aion.cjs rebuild '[[360,180,5,4],[585,360,5,4]]' < ball.aion`。参数和结果沿用 `batch`，另有 `stages` 记录每代编码器调用及其生成的 EXE 大小。`audit` 仍只比较数据。
- `rebuild.cjs` 由种子构建第一代，合并三个源程序的编码任务，分支仍按各自指令边界计算。第一代生成第二代，第二代生成第三代，第三代生成输入程序的批处理 EXE 并执行。函数先与 `compileStep` 比对；`withVerified` 写出前及启动前分别与种子整份 EXE 比对，每进程限时 2 秒。Node.js 负责 v6 所列环节及每代的独立复核，仍依赖种子。
- 实测第二、三代各三个 EXE 均为 2048 字节，与第一代逐字节相同。小球任务验证实际 9 次编码器启动、1 次目标启动及全槽结果。分别翻转三代输出的一位，均阻止后续启动；另验截断、错配、头部/代码/填充修改及落盘后修改。筛选器受限 PATH 下返回 2、7、0。

## AION v8 / 原生布局对照（`ecda3e5`）

- `node aion.cjs layout < ball.aion`：`offsets`、`widths` 为逐条字节起点和长度，含末尾返回。`branches` 中 `instruction`、`target` 从 1 起按展开后指令计，`bytes` 从分支末尾算。`layout-width.aion` 按操作编号求宽度；`layout-scan.aion` 两轮前缀和（8 条一组，再累加组长）；`layout-fixup.aion` 求起止位置和位移。返回不占 64 个扫描槽。宿主解析、分组、选取目标边界，逐项对照 v7，再用原生宽度与跳距驱动候选编码并比对种子函数。`audit/rebuild` 保留 v7 布局作为基线。
- 验收覆盖 8 个组边界、3/682 字节位移、62 个分支共用返回点、嵌套、错误注入、三个布局程序自身和小球 272 字节。本机 Node `execFileSync` 交替调用小球 CLI 各 3 次，含启动和结果解析的中位耗时 `audit` 747 ms、`layout` 1103 ms；新路径额外启动 4 个进程。

## AION v9 / 跨程序布局与编码合批（`42b43db`）

- Git Bash：`node aion.cjs layouts <<< '["set 0","set 1\nadd 2"]'`。标准输入为 1..3 个源码字符串的 JSON 数组，外层限 4096 字节，每个程序仍限 1024 字节、64 行、展开 64 条。按输入顺序返回 `programs`，任一源程序非法，整批在启动前拒绝。`program`、`line`、`row` 从 1 起。`measureMany` 逐阶段合批后切回各自结果，分程序处理扫描、前向跳转和返回边界；最多 195 条布局记录、24 个扫描块。
- 三个编码器（imm/slot/flow）逐个 `layout` 与一次 `layouts` 完整结果一致，原生启动 21→7 次。本机 `execFileSync` 交替 3 轮，含 CLI 启动及 JSON 解析的中位数 3341→1118 ms。验收含满载、换序、重复、跨程序越界和第二程序布局故障拦截。

## AION v10 / 六组件受校验重建（`dc52520`）

- `node aion.cjs rebuild-layout '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]' < ball.aion`。按 `components` 顺序分别重建编码和布局两组，每组只使用当前代已校验的组件。前两代依次生成下一代，第三代生成目标批处理 EXE。Node.js 仍负责种子、源码解析与展开、目标索引、批次与进程调度、拼接、PE 封装和逐项复核；`rebuild` 作为 v7 对照。
- 三代每代 6 个 EXE（4×2048、2×1536 字节）逐字节相同。同一代复用文件，启动前逐次检查。小球实测 35 次组件调用和 1 次目标启动，返回 184、356、4；翻转宽度、前缀和、跳距、编码及复用时磁盘内容共 8 个故障均被拦截。最长跳距 682 字节在受限 PATH 下通过。上述小球输入交替计时 3 轮，CLI 中位 `rebuild` 1416 ms、`rebuild-layout` 3772 ms。

## AION v11 / 数字记录校验（`8a01f10`）

- `check` 输出 `records`。Git Bash：`node aion.cjs records <<< '[[1,1],[12,1],[2,10]]'` 返回展开指令及第 2 条跳到第 4 条（返回）。输入限 2048 字节、1..64 对 `[编号,u32]`。`records.cjs` 中 `forms` 依次编号 1..12：set/add/sub/and/mul/load/store/plus/shr/gt/skipz/skipnz，13 为内部 ret，拒绝输入。只启动固定校验器，输入记录只作数据。
- `validate-record.aion` 展开 63 条。槽 0..3 为编号、操作数、从零起的位置、程序长度。返回值及槽 5 为 0 才有效；仅有效记录采用槽 4 的零基分支目标（非分支为 0），非法记录可能留下试算值。宿主用解析器的规则核对每行的判定与目标，整批通过才输出；CLI 编号从 1 起。
- 独立判定 9094 组（含 8320 组分支位置与跳距组合）；故障注入、三代重建校验器、14 个程序往返均通过。展开 ASCII 共 3430 字节，紧凑 JSON 数对 3090 字节，未测模型用量。

## AION v12 / 数字记录直接驱动布局（`f3a6036`）

- `node aion.cjs record-layouts <<< '[[[1,0],[11,1],[7,2]],[[1,0],[12,2],[10,5],[9,6]]]'` 分别跳过 3、14 字节。标准输入限 4096 字节，1..3 个程序，各 1..64 条。每程序从零计位置，槽 7 携带程序号。合批校验回传的身份、判定及目标，全部通过才将槽 4 交给布局和编码。仅运行固定组件，候选字节作数据；还原的文本仅供种子独立比对。
- 满载 192 条、跨程序相同记录错位、合法范围内的错误目标和各位置越界拒绝均实测。小球、筛选器和校验器的数字与文本布局报告一致。

## AION v13 / 七组件受校验重建（`d2a222e`）

- `node aion.cjs rebuild-checked '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]' < ball.aion`。保留 v7、v10 对照。七组件按 3+3+1 分组，当前代的 `validate-record.aion` 校验下一代编码器、布局器及校验器自身，目标索引由槽 4 提供。Node.js 仍承担种子、文本解析和展开、调度、拼接、PE 及独立复核。
- 实测对应组件跨代 EXE 逐字节相同。小球 21 个组件文件、56 次组件启动及 1 次目标启动，核对 630 条校验输入，结果 184、356、4。六处注入故障均在下一次启动前被拦截。与六组件路径交替 3 轮，CLI 中位 3041→4572 ms。校验器自身作为目标在受限 PATH 下通过。

## AION v14 / 定宽中间表示 v1（`b747dea`）

- Git Bash：`node aion.cjs pack-ir < ball.aion | node aion.cjs unpack-ir`。可把 `pack-ir` 的二进制标准输出重定向到 `.aionir`（已忽略），错误 JSON 走 stderr。文件头为 ASCII `AION`、版本 1 和条数 1..64（各 u8）；每条为 v11 编号 u8 + 操作数 u32 小端；末尾是前面全部字节的 CRC32 小端（本机 Node 24 内置 `node:zlib`）。总长 15..330 字节。解包严格检查版本、长度、校验和，再由固定 AION 校验器与宿主检查语义，输出展开后的指令和目标表。
- `rebuild-checked` 为同一次重建按源码复用内存快照，小球任务 8 份快照供 15 次候选输入使用，每次重新解包和验证。独立源码与种子复核拦截了重新计算 CRC 后的合法指令替换。14 个程序往返后编码一致：去尾换行、统一 LF 的源码 3145 字节、展开文本 3430、紧凑 JSON 3090、二进制 2465。验收含 330 种截断、330 处单比特错误及 10 种校验和正确的非法数据。

## AION v15 / 原生记录编解码（`5e99842`）

- `pack-ir` 和 `unpack-ir` 用 `ir-codec.aion`（62 条、286 字节）批量转换记录。槽 5 输入 2 或 5，槽 0 起放对应数量的字段或字节；槽 6 传行号，槽 7 与返回值是输出长度 5 或 2，0 表示拒绝。宿主负责文件头、CRC、分组和独立复核；重建快照仍以 v14 方式处理。
- 验收含 288 次转换、31 组非法记录、4 组回传故障、15 个程序及 64 条满容量样本；编解码器作为七组件三代重建目标运行通过。同一 Node 进程交替测 `ball.aion` 打包加解包 3 轮，含语义校验的中位耗时：v14 函数 92 ms、原生转换加宿主复核 249 ms（额外两次原生启动）。

## AION v16 / 跨程序合批编解码（`f5d2955`）

- Git Bash：`node aion.cjs pack-ir --batch <<< '["set 0","set 1\nadd 2"]' | node aion.cjs unpack-ir --batch`。输入 JSON 限 4096 字节、1..3 个源码字符串，各自遵循原限制。管道格式为数量 u8 + 各自完整的 `.aionir`，最多 991 字节。槽 6 传 `程序下标 × 64 + 行下标`（均从零计），合批转换后逐程序比对，各程序从头独立验证，出错整批拒绝。`ir.cjs` 的 `packMany` / `unpackMany` 分别接收源码数组和独立帧数组。
- `ball`、`eligible`、`ir-codec` 在同一 Node 进程交替测 3 轮，逐个与合批往返含语义校验的中位耗时 365→137 ms，原生启动 9→3。满载 192 条、991 种截断、计数错误、跨程序同值记录互换及跳转越界均验证。

## AION v17 / 八组件受校验重建（`27015da`）

- `node aion.cjs rebuild-ir '[[360,180,5,4],[585,360,5,4],[720,0,5,4,6,0,4294967295]]' < ball.aion`。输入为源码。编码器、布局器、校验器和编解码器按 3+3+2 分组；每代用本代 `codec` 写入和读回每组记录，再校验、布局、编码。每次转换对照宿主，执行前复核完整 EXE。Node.js 仍负责源码展开、种子、文件头与 CRC、调度、拼接、PE 及独立复核。`rebuild-checked` 保留七组件快照对照。
- 小球实测 3 代共 24 份组件文件，对应 EXE 逐字节一致；754 条记录逐项核对写、读、校验三段输入，70 次组件调用和 1 次目标启动，返回 184、356、4。7 处注入故障均在下一次启动前拦截。编解码器自身作为最终目标在受限 PATH 下运行通过。上述输入两路径交替 3 轮，含 CLI 启动、输出解析的中位耗时 2057→2502 ms。

## AION v18 / 独立原生 IR 检查器（`4f6daac`）

- `node build-check.cjs` 打印 `aion-check.exe` 绝对路径。Git Bash 可运行 `checker=$(node build-check.cjs) && node aion.cjs pack-ir < ball.aion | "$checker"`。已有单帧时在 EXE 目录运行 `./aion-check.exe < ball.aionir`。标准输入只读文件或管道，限 330 字节，管道限时 5 秒；JSON 输出限 8192 字节。退出码 0 成功，2 输入非法，1 接口或内部复核错误。输入仅作数据。
- 构建用 Node.js 调度 v17 的 AION 组件生成 `ir-codec` 和 `validate-record` 函数，逐字节对照种子后用 MinGW-w64 链接 `check-ir.c`（Win32 输入输出、文件头、CRC 和独立规则复核）。成品 6656 字节，两次构建一致，仅导入 KERNEL32 的 9 个函数。在无 Node.js/GCC 的 PATH 中，15 个样本和 4 个边界程序与两条解包路径一致，32 个非法帧拒绝，分段输入及超时通过。交替 5 轮 `ball.aionir`，含进程启动和 JSON 解析的中位耗时 `unpack-ir` 466 ms、原生工具 68 ms。

## AION v19 / 独立原生 IR 布局工具（`082c14d`）

- `node build-check.cjs --layout` 构建 `aion-layout.exe`。在工具目录用 `./aion-layout.exe < ball.aionir`，输入、限额和退出码同 v18。新增 `width/scan/fixup` 三个 AION 函数参与宽度、组内及组间累计和、起止位置和分支位移计算，C 层独立复核。输出布局 JSON 含返回指令的位置和长度；`stepBytes` 是预计函数长度。构建依赖同 v18。
- 实测 7680 字节，两次构建一致；无 Node.js/GCC 的 PATH 下核对 15 个样本和 4 个边界程序、1..64 全长度及 32 个非法帧。用受限的 `set 0` 依次替换三种布局组件，全部在输出前拒绝。交替 5 轮含启动和 JSON 解析：小球 IR 原生布局中位 76 ms；源码 `layout` 中位 846 ms，后者另含文本解析、候选编码及种子字节复核，工作范围不同。

## AION v20 / 独立原生 IR 编码器（`ba9c5a0`）

- `node build-check.cjs --encode` 构建 `aion-encode.exe`。在工具目录运行 `./aion-encode.exe < ball.aionir`。构建依赖同 v18，运行只导入 KERNEL32 的 9 个函数。v19 基础上接入 `imm/slot/flow`，8 个 AION 组件同进程工作。C 层逐条核对宽度、位置、返回长度、指令字节和填充，整份通过才输出 `codeHex`（Win64 叶函数，`uint32_t step(uint32_t state[8])`）和布局。输入和候选函数均只作数据。
- 成品 9216 字节，两次构建一致。无 Node.js/GCC 的 PATH 下通过 1..64 全长度、699 字节最长函数、15 个样本、4 个边界程序、32 个非法帧和 8 个错误组件替换测试；另逐字节匹配 4 个手写向量及 GNU `as` 的 224 字节全指令样本。小球函数 272 字节。相同 IR 交替运行 5 轮，含启动和 JSON 解析，v19 布局与 v20 编码中位 32、45 ms。

## AION v21 / 独立原生 IR 编译器（`aec6f6d`）

- `node build-check.cjs --compile` 构建并打印 `aion-compile.exe` 路径。已有编译器与单份 `.aionir` 后，在 Git Bash 新目录用 `./aion-compile.exe < baseline.aionir > result.exe`。编译成功退出 0，标准输出为 PE 二进制；输入错误退出 2、内部或接口错误退出 1，诊断 JSON 走 stderr。仅使用成功且核验通过的产物，执行自建样本限时 2 秒。
- IR 到 EXE 仅需 Windows x64。编译器 9216 字节，两次构建一致；8 个 AION 组件生成、核对函数，`integer-pe.h` 负责单节 PE32+ 封装。产物单次整数计算，必要时初始化 8 个零槽，返回累加器作为退出码，单个 RX 节、无 DLL 导入。编译器自身的构建仍用 Node.js 和 MinGW-w64。
- 无 Node.js/GCC 的 PATH 中核对 1..64 条指令的完整文件与权限，16 个受限样本逐字节对照种子后实际执行，含有槽/无槽的 511、512、513 字节边界。基线与分支 EXE 各 1024 字节，分别返回 32、28。32 个非法输入、10 个错误组件均在输出 PE 前拒绝。

## AION v22 / 独立扁平文本前端（`966826a`）

- `node build-check.cjs --pack` 构建 `aion-pack.exe`。与 v21 编译器同目录时用 Git Bash `set -o pipefail; ./aion-pack.exe < baseline.aion | ./aion-compile.exe > result.exe`。前端读 1..64 行、至多 1024 字节，支持 12 种扁平指令，LF/CRLF，输出 v1 IR；诊断和退出码同 v21。
- `flat-source.h` 定界并识别操作名，`parse-digit.aion` 逐位检查无符号十进制累积，C 以 64 位独立比对。`validate-record` 复核程序语义，`ir-codec` 生成记录。前端 6656 字节，编译器 9216 字节；成品只导入 KERNEL32，构建工具本身仍用 Node.js 和 MinGW-w64。抽取 CRC 和二进制输出逻辑后旧工具重建文件字节有变化，v18..v21 基线与 CRC 错误样本的退出码、标准输出及错误输出与历史工具一致。
- 无 Node.js/GCC 的 PATH 下，扁平化的 16 个程序均与种子 IR、EXE 一致，8 个样本通过独立预期限时执行。覆盖 1792 组数字状态、32 个非法源码、3 个错误组件、分段读取与超时。

## AION v23 / 独立嵌套条件前端（`3585011`）

- `aion-pack.exe` 新增 `ifz/ifnz/end`。按物理行识别整份程序的结构化模式，仅在此模式允许空格缩进且拒绝显式跳过。`flat-source.h` 以有界栈配对、保留源码行号；`parse-block.aion` 由分支索引、块尾位置、方向算出反向条件指令和跳过条数，C 独立复核，再对全部指令做语义检查。`each` 仍需宿主展开。
- 前端 7680 字节，两次构建一致；后端 9216 字节，与 v22 逐字节一致。无 Node.js/GCC 的 PATH 下直接编译 `nested.aion`，初值 8/7/4 返回 25/8/5。`parse-block.aion` 本身可由该管道直接编译。实测 8324 组位置方向、1..31 层嵌套、14 个诊断行号、5 种错误组件、18 个扁平化样本的 IR 和 EXE。v0 五个与 v2 窗口 EXE 与历史一致。
- 全量 `node verify.cjs && node verify-ai.cjs && node verify-batch.cjs && node verify-ball.cjs && node verify-encode.cjs && node verify-rebuild.cjs && node verify-layout.cjs && node verify-layouts.cjs && node verify-rebuild-layout.cjs && node verify-records.cjs && node verify-record-layouts.cjs && node verify-rebuild-checked.cjs && node verify-ir.cjs && node verify-codec.cjs && node verify-rebuild-ir.cjs && node verify-check.cjs && node verify-front.cjs` 通过。

## AION v24 / 独立参数表展开（`fb85cc5`）

- 原生 `--pack` 前端支持 `each`、`$0..$7`。`flat-source.h` 按行回放表体，条件栈深度决定 `end` 归属。单表 2..8 行、1..8 列，拒绝嵌套表，展开限 64 条。`parse-cell.aion` 校验维度和下标，给出步长为 8 的一基索引，C 层复核后读表。诊断 `line` 为源码行，适用时附 `row`、`column`（从 1 开始）。
- Git Bash：`set -o pipefail; ./aion-pack.exe < select-sum.aion | ./aion-compile.exe > result.exe`。前后端均 9216 字节，使用时仅需 Windows x64，工具自身仍用 Node.js 与 MinGW-w64 构建。20 个合法样本原文、扁平版及 CRLF 版本得到一致 IR，原文经原生管道生成的完整 PE 与种子一致。`select-sum` 选择 7、9 求和返回 16。
- 实测 4544 个单元定位用例、8 个表程序执行、17 个带定位的拒绝案例和错误组件拦截。

## AION v25 / 独立 COFF 目标文件输出（`92923ce`）

- `node build-check.cjs --object` 构建 `aion-object.exe`。有原生工具后在其目录运行 `set -o pipefail; ./aion-pack.exe < ball.aion | ./aion-object.exe > ball.obj`。`step-coff.h` 只封装通过逐条核验的函数，单 `.text` 只读执行节，零重定位、零未定义符号。固定 Win64 接口 `uint32_t aion_step(uint32_t state[8])`，调用者提供 8 个可写 u32 槽。构建工具和链接 C 仍用 MinGW-w64，工具自身初始构建还用 Node.js。
- 实测工具 8704 字节，两次构建一致。`ball.obj` 364 字节，函数体 272 字节。与 `batch.c` 链接后，按 v4 管道协议独立检查小球 3 组、筛选器 256 组返回值和全部状态。`nm`、`objdump` 复核符号与重定位。`verify-check.cjs` 新增 20 份样本、1..64 条全长度、32 个非法输入和 10 个错误组件的目标文件检查。

## AION v26 / 通过原生工具链重建窗口（`33d2c39`）

- Git Bash：`bash build-ball.sh 工具目录名`，参数为脚本所在目录下含可信 `aion-pack.exe` 和 `aion-object.exe` 的子目录名；两工具与脚本同目录时用 `bash build-ball.sh .`。脚本在新 `aion-run-*` 生成 `start.obj`、`ball.obj` 和 `AION.exe`。现有两工具可在无 Node.js 的 PATH 下编译 AION 源码，依赖 Git Bash、MinGW-w64 GCC 和 nm 等工具完成构建；窗口层仍为 C，初始工具生成及独立验收用 Node.js。
- `objcopy --redefine-sym` 把初始化代码节由 36 字节补齐到 48 字节，改为核对 COFF 头和固定符号后只替换末尾等长名 `aion_init` / `aion_tick`，链接前用 cmp 和 nm 复核。两个函数保持 36 和 272 字节。窗口 EXE 仍为 8192 字节；单独链接时第二个函数因对齐偏移 12 字节，完整文件与 v2 不同。
- 全量为 v23 的 17 组命令再加 `node verify-ball-native.cjs`，18 组通过。原路径与新路径各对照 4096 帧、82 次碰撞和窗口操作，暂停单步到第 53 帧的 816×568 客户区 BMP 逐字节一致。验证非法源码中止及清理、两份完整 COFF、两个独立目录构建结果一致。v0 五个与原 v2 窗口均复现。

## AION v27 / 原生工具对重建（`6ae4106`）

- Git Bash 在根目录运行 `bash build-tools.sh 工具目录名`，本地可信目录提供 `aion-pack.exe` 与 `aion-object.exe`，脚本打印新目录。`native-build.sh` 供它和 `build-ball.sh` 共用，限定源码和 COFF 符号映射，保留原代码节；8 字节 `aion_imm` 内联，长名放入字符串表，链接前核对头、符号和代码区。后续构建需 Git Bash、MinGW-w64 GCC、nm 等，首次种子和独立验收仍用 Node.js。
- `node verify-tools.cjs` 在无 Node.js 的构建 PATH 中运行两次重建。第二代启动前，核对按种子独立构造并经相同 GCC 链接的参考产物。第二代和第三代的 11 个 COFF 对象和 2 个 EXE 均与参考逐字节一致，两个 EXE 各 9216 字节。非法源码拒绝、清理、短名损坏检测通过。第三代工具处理 11 个组件和两个小球函数，实测重建的窗口及两份目标文件与 v26 一致，4096 帧、82 次碰撞和实际交互通过。v26 的 18 组加本轮验收共 19 组通过。

## AION v28 / 全套原生工具重建（`50f078a`）

- `bash build-tools.sh 工具目录名` 仍只需两份可信 AION 工具（pack、object）作为种子。在根目录把 11 个组件各编译一次，链接出 `aion-{pack,check,layout,encode,compile,object}.exe` 六个工具。构建使用 Git Bash、MinGW-w64 GCC 和 binutils；C 仍承担解析调度、平台接口、复核和文件封装。运行单个工具仅需 Windows x64。
- `node verify-tools.cjs` 在无 Node 的构建 PATH 下完成两轮，第二代和第三代各 17 个文件均与独立构造并经同一 GCC 链接的参考逐字节一致。第三代六工具在无 Node/GCC 的 PATH 下各处理 20 份合法样本，核验 IR、检查报告、布局、代码、目标文件和完整 EXE。5 个已比对的整数程序执行结果为 32、22、28、25、16；六工具均拒绝非法输入。源码错误及最后一个工具链接失败时均清掉整轮临时目录。交付样例 `select-sum.aion` 生成 115 字节 IR、196 字节 COFF、1024 字节 EXE，实跑返回 16。

## AION v29 / 复用可信平台目标文件（`c884846`）

- Git Bash：在可信环境用 `bash build-tools.sh --prepare-platform` 以 MinGW-w64 GCC 编译六份 C 平台对象，打印目录名和 64 位十六进制 SHA-256 摘要。单独保管此摘要。`bash build-tools.sh 工具目录名 --reuse 平台目录名 摘要` 用 v28 同一对可信种子、Git Bash 工具、`nm`、`ld` 和 MinGW 的 `libkernel32.a` 重建全部工具。首次种子及独立验收仍用 Node.js，保留 v28 全量源码构建。
- 摘要覆盖两个构建脚本、`check-ir.c`、三个项目头文件及六个对象；先复制平台对象到本轮新目录，再核验，匹配才编译 `.aion` 并链接。脚本与外部工具链须可信。`node verify-platform.cjs` 拦截错误及畸形摘要、越界目录、对象和头文件改动；只给 `parse-digit.aion` 追加 `add 0` 时仅对应对象和前端 EXE 改变。
- 构建 PATH 排除 `node/gcc/cc/clang/as`，两代各 17 个文件均与独立参考逐字节一致。六工具各验 20 份源码，5 个程序实跑及 6 个拒绝测试通过；`node verify-tools.cjs`、`node verify-ball-native.cjs` 回归通过（两窗口第 53 帧像素一致）。同一对种子交替串行 3 轮，含 Bash 启动、排除事后比对的中位时间：全量 28.735 秒，复用 19.600 秒；首次制备另计，单次 12.867 秒。

## AION v30 / 原生组件符号（`7e2c7d6`）

- Git Bash：先用 `bash build-tools.sh 旧工具目录名` 从 v29 过渡。已有 v30 的 pack/object 后用 `bash build-tools.sh --named 工具目录名` 或 `bash build-ball.sh --named 工具目录名`。前者可追加 `--reuse 平台目录名 摘要`，脚本和头文件已变，须按 v29 重新制备平台层。省去 `dd` 和符号改写；仍用 `od/cmp/nm` 等独立核对头和完整符号记录，依赖见 v29。
- `aion-object.exe` 接受普通 IR（默认 `aion_step`）或 13 个固定组件名之一加 LF 和单份 IR（总长上限 344 字节）。例如 `{ printf 'aion_tick\n'; ./aion-pack.exe < ball.aion; } | ./aion-object.exe > ball.obj`，使用 `set -o pipefail`。IR 校验和仅覆盖原帧；脚本在链接前独立核对期望名称。`step-coff.h` 用编号查表替换初始化的静态指针，去掉额外的 `.data/.reloc`，工具 10752→9728 字节，仍只导入 9 个 KERNEL32 函数。
- `node verify-check.cjs`、`node verify-tools.cjs`、`node verify-platform.cjs`、`node verify-ball-native.cjs` 通过。覆盖 13 个命名对象、796 字节最大对象、18 个非法请求、合法等长符号错配拦截；三个窗口各 4096 帧、82 次碰撞，第 53 帧逐像素一致。小球 EXE 与 v26 完全相同。v30 同一对种子复用同一平台，交替串行 3 轮，构建中位数脚本改名 10.984 秒、直接命名 7.973 秒，六轮各 17 份文件一致。

## AION v31 / AION 计算 COFF 布局（`85dca26`）

- `node aion.cjs batch '[[6,8],[699,13],[700,8]]' < layout-coff.aion` 返回 90、796、0。`layout-coff.aion`（28 条、138 字节）槽 0/1 输入函数长度 6..699、符号长度 8..13；槽 2..5 输出符号表文件偏移、字符串表文件偏移、字符串表大小和文件总长。返回值同槽 5，非法输入清零四个输出，槽 6/7 保留。`step-coff.h` 独立核对全部槽和返回值，再用结果定位、写出 COFF。
- 用 `bash build-tools.sh 旧工具目录名` 过渡一次；v31 支持第 14 个命名符号 `aion_coff` 后用 `bash build-tools.sh --named 工具目录名`。复用平台须重新制备，依赖同 v29。实测两代直接命名重建均与独立构造的 12 份对象和 6 个工具逐字节一致，含自身 `layout-coff.obj`（232 字节）。原生 `aion-object.exe` 10240 字节，单份汇编基线 9728 字节；九个 AION 函数内容一致，单独对象按 16 字节对齐，代码节从 0x15f0 增至 0x1620，跨过一个 512 字节文件块边界。
- `node verify-check.cjs` 实际链接后逐槽核对 9113 组（4164 合法、4949 越界），9 处布局返回值和槽故障均在输出前拒绝。`verify-front`、`verify-tools`、`verify-platform`、`verify-ball-native`、`verify-rebuild-ir`、`verify-encode`（均 `node 名称.cjs`）通过。六工具各验 21 个程序，原生小球与 v30 逐字节相同。

## AION v32 / AION 计算整数 PE 布局（`d312334`）

- `node aion.cjs batch '[[512,0],[497,1],[498,1],[700,0]]' < layout-image.aion` 返回 1024、1024、1536、0。`layout-image.aion`（26 条、119 字节）槽 0/1 输入函数长度 6..699、是否用槽 0/1；槽 2..6 输出前缀长度、含前缀的代码长度、代码块数、对齐后长度、文件总长，返回值同槽 6。非法时输出和返回值清零。`integer-pe.h` 复核全部槽、返回值与容量后使用计算结果，C 仍负责写文件头、填入初始化代码和函数。
- 先用 `bash build-tools.sh 旧工具目录名` 过渡；支持 `aion_image` 后用 `bash build-tools.sh --named 工具目录名`。按 v29 重新制备平台层，两代直接命名重建均与独立构造的 13 个对象和 6 个工具逐字节一致。原生 `aion-compile.exe` 9728 字节，含 9 个 AION 函数；首份种子及验收用 Node.js，平台制备用 GCC，复用仍需 Git Bash、binutils 和 MinGW 导入库。
- `node verify-check.cjs` 链接后实际核对 3520 组（1388 合法、2132 越界），11 处 PE 布局故障均在输出前拦截。`node verify-tools.cjs`、`node verify-platform.cjs` 核验原生管道，六工具各测 22 个程序；20 个 EXE 执行样本含有槽和无槽的 511/512/513 字节边界。`verify-front`、`verify-ball-native`、`verify-rebuild-ir`、`verify-encode`（均 `node 名称.cjs`）通过。

## AION v33 / 独立原生批处理编译器（`360ada7`）

- `node build-check.cjs --batch` 构建 `aion-batch.exe`。从 v32 过渡先用 `bash build-tools.sh 旧工具目录名`，之后用 `bash build-tools.sh --named 工具目录名`。复用时按 v29 重新制备七份平台对象。首份种子和独立验收用 Node.js，平台制备和链接依赖同 v32。已有原生 pack、batch 后，源码到批处理 EXE 只需 Windows x64。Git Bash 在新目录执行 `set -o pipefail; ./aion-pack.exe < ball.aion | ./aion-batch.exe > ball-batch.exe`。编译器只读一份 v1 IR，编译失败诊断走 stderr，退出码同 v21。
- 产物走 v4 的二进制管道，读到 EOF 后处理 1..256 组，每组 8 个小端 u32，输出为返回值和 8 个新槽。调用方负责超时。对已核验的小球产物用 `{ printf '\x68\x01\0\0\xb4\0\0\0\x05\0\0\0\x04\0\0\0'; printf '\0%.0s' {1..16}; } | timeout 2s ./ball-batch.exe | od -An -tu4 -w36`，得到 `184 365 184 5 4 0 0 0 0`。
- `layout-batch.aion`（25 条、104 字节）用槽 0 的函数长度算出槽 1..6 的入口长度、代码长度、块数、对齐长度、元数据位置及总长。`batch-pe.h` 固定 v5 的 428 字节管道入口，独立复核后写 PE。只导入 KERNEL32 五个函数；代码 RX、元数据 R、状态 RW。原生批处理编译器 10752 字节。两代直接命名重建各 14 份对象、7 个工具均与参考逐字节一致。
- `node verify-check.cjs` 核对布局 704 组、1..64 条指令、32 个非法帧和 19 个错误组件；`node verify-tools.cjs`、`node verify-platform.cjs` 各核对七工具 × 23 份源码。批处理 PE 与 v5 逐字节一致，实跑 511/512/513 和 1023/1024/1025 字节代码节、3 组小球、256 组全部状态和 7 种异常输入。`verify-batch`、`verify-front`、`verify-ball-native`、`verify-rebuild-ir`、`verify-encode`（均 `node 名称.cjs`）通过。

## AION v34 / AI 可直接使用的原生 JSON 管道（`dd5d7e6`）

- 在同一目录放可信工具和已核验的 v33 小球批处理程序。Git Bash：`set -o pipefail; timeout 7s ./aion-input.exe <<< '[[360,180,5,4],[585,360,5,4]]' | timeout 2s ./ball-batch.exe | timeout 7s ./aion-output.exe`。成功返回 `{"ok":true,"rows":[...]}`，每行有 `result`（此例 184、356）和完整 `state`。检查整条管道退出码；转换器失败输出 JSON 到 stderr。原始二进制结果没有行数头，调用方另核对输入输出行数。
- 输入 JSON 限 24576 字节、1..256 行，每行 0..8 个十进制 u32，缺项补零。整批验证后才写出；定位字段 `row` 从 1 起、`slot` 从 0 起。输入端（5120 字节）与前端共享 `decimal.h` 和 `parse-digit.aion`，输出端（4608 字节）复用 `ir-codec.aion` 的小端解码；C 负责结构解析、独立复核和 JSON 输出。原生管道无需 Node/GCC。
- `node build-check.cjs --input`、`--output` 分别构建转换器；`bash build-tools.sh --named 工具目录名` 可直接用 v33 工具。按 v29 重制九份平台对象；恢复静态缓冲区声明顺序后，v33 的 21 个文件均逐字节复现。`node verify-rows.cjs` 覆盖最大输入、28 个非法数组、4 个定位、7 个坏结果流、分段、超时和第二行组件故障。隔离重建的九个工具和十四个对象与独立参考一致；真实管道核对小球和筛选器 256 个返回值、2048 个槽。

## AION v35 / 用原生 JSON 管道验证精确反弹（`7794d01`）

- `node verify-reflect.cjs`：Node.js 与 GCC 制备参考工具，原生 pack/batch 编译后对照种子，再在无 Node/GCC 的 PATH 通过 v34 管道核对返回值和全部槽。`ball.aion` 是原窗口基线，`ball-reflect.aion` 是批处理候选。前提：x/y 在 0..720、0..360 内，每轴速度绝对值不超过该轴跨度（补码 u32），状态约定同 v2。恰好到墙时保留速度，继续向外才算碰撞。
- 先用逐像素独立模型生成预期，再实跑两版。原轨迹 4096 个单步输入（82 次碰撞）都通过。另测 1706 组定向压力输入，覆盖全部 16 个按键掩码、两轴各整数位置及步长、计数回绕；基线 1160 组偏差，其中 566 组出界；候选偏差和出界均 0。`[[718,359,5,4]]` 旧位置 `(713,355)`，新位置 `(717,357)`。压力集刻意包含大步长，计数仅针对该集合。
- 直接扩写旧碰撞代码在第二轴超出 64 条。候选用 `each` 合并按键解码，以速度反向后的符号位选择反射中心；源码 54→42 行，展开 62→64 条，函数 272→290 字节，批处理 EXE 均 2048 字节。按键速度改为 7/11，基线改 4 行、候选改 1 行，机器码改 4/2 字节；改后候选在 1706 组压力输入上仍正确。`verify-rows`、`verify-tools`、`verify-platform`（均 `node 名称.cjs`）通过。

## AION v36 / Reflect 原生变速窗口（`e03575c`）

- `bash build-ball.sh --named --reflect 工具目录名`，也可省略 `--named`；省略 `--reflect` 构建原 Vector。依赖见 v26；`native-build.sh` 有更新，复用平台需按 v29 重新制备。双击输出目录的 `AION.exe`。`1` 常速 5/4、`2` 加速 7/11，支持数字小键盘；切档保留方向，方向键转向，空格暂停/恢复，暂停时 `N` 单步，`R` 重置为常速并保留暂停，`Esc` 退出。
- 每帧先用 `ball-steer.aion`（46 条、195 字节，通用符号 `aion_step`）消费槽 4 方向位和加速位 16，写速度、清槽 4/7，再用 v35 反弹函数。两个有界函数组合，各自遵守 64 条限制。C 负责按键、显示、调度和状态范围检查。两种符号路径的 Reflect EXE 同为 9216 字节且逐字节相同；旧窗口复现 8192 字节历史产物。
- `node verify-ball-native.cjs` 实测三种原窗口第 53 帧一致；变速版独立逐像素运动模型对照 8192 个连续帧、245 次碰撞、32 种输入，实际窗口验收切档、转向、下沿 y=353、右沿 x=716、闪光和重置。首次整组运行原窗口像素断言失败、进程清理遇文件占用；增加颜色和坐标诊断，清理前等待进程退出，整组复测通过，首次像素差异原因未定位。`node verify-tools.cjs`、`node verify-platform.cjs` 通过。

## AION v37 / 单命令受校验运行（`9afb2ca`）

- 项目根目录 Git Bash：`runner=$(node prepare-run.cjs)` 一次制备（Node.js、MinGW-w64 GCC），保管打印的本地目录名。之后 `bash "$runner/run.sh" ball-reflect.aion <<< '[[718,359,5,4],[360,180,5,4]]'`，结果 357、184。运行用 Windows x64、Git Bash 自带命令和五个原生工具，PATH 限 `/usr/bin`。源码限当前目录普通 `.aion` 文件，名称主体 1..81 个 ASCII 字母、数字、下划线或连字符，首字符不可为连字符。JSON 按 v34 通过标准输入传入；最初尝试从命令行传入，实测 24576 字节被截到 8186 字节。
- 信任制备环境、生成的 `run.sh` 及本地工作目录。脚本核对私有副本的五个工具摘要，用种子制备三种固定 PE 模板，结合 `aion-encode` 报告的函数和长度，运行前比对 `aion-batch` 的整份 EXE。两个工具共享编码组件，单独的 JS 种子对照仍由验收承担。程序限时 2 秒，核对输入输出行数，完成后清理；stdout 单条 JSON，退出 0 成功、2 用法或输入错误、1 内部错误。失败有 `stage` 和可用的定位字段。
- `node verify-run.cjs` 通过六个 PE 边界、699 字节函数、最大源码和 256 组满载、错误定位、五个工具改动、八种 EXE 改动、结果缺行、超时与清理。`eligible.aion` 256 组同机交替 3 轮，含进程启动和 JSON 解析，不计制备，中位耗时 `node aion.cjs batch` 371 ms，`run.sh` 3165 ms，结果一致。后者另含工具复制、完整性检查和多个进程。

## AION v38 / 单次调用内复用已核验程序（`c2688ce`）

- 重新 `runner=$(node prepare-run.cjs)`，Git Bash：`bash "$runner/run.sh" --many ball-reflect.aion <<< $'[[718,359,5,4]]\n[[360,180,5,4],[715,356,5,4]]'`。每行一批 JSON，1..8 批，每批 1..256 组、至多 24576 字节。支持 LF/CRLF，最后换行可省略，拒绝空行和 NUL，输入总长至多 196624 字节，读取限时 7 秒。未传 `--many` 沿用 v37。
- 只读一次源码并生成 IR，所有批次输入通过后才生成一个 EXE。每批启动前复核工具及整个程序，在独立进程内执行（每批限时 2 秒），核对返回行数。全部成功才输出 `batches`（按批次排列的行数组），失败时只发单条错误 JSON，适用时带一基 `batch`。退出即清理；下一次调用重新读源码。
- `node verify-run.cjs` 通过旧验收及 8×256 满载、混合大小、批次间源码改动、工具及 EXE 篡改、结果缺行、越界与超时。对同一套五工具和 `eligible.aion`，第 j 批第 i 行 `[i,j%2,64,i%2,65,j,255-i,4294967295-j]`，j=0..3，i=0..255。交替串行 3 轮，含进程启动和 JSON 解析、不计制备，每轮核对 1024 个返回值和 8192 个槽；v37 单批跑 4 次与 v38 多批跑 1 次的中位耗时分别 11.453、8.717 秒（减少 23.9%）。

## AION v39 / 双组件原生组合（`84422e3`）

- `runner=$(node prepare-run.cjs)` 后用 `bash "$runner/run.sh" --pair ball-steer.aion ball-reflect.aion <<< '[[718,359,5,4,16]]'`，返回 350，位置 715/350。可在 `--pair` 前加 `--many`。制备和运行依赖同 v37，更新平台层须重制摘要。每组依次运行两个程序，传递全部 8 槽，后段 `set` 重置累加器，取后段返回值。每段 1..64 条，合计代码限 699 字节（含末尾返回），源码错误标明 `program` 1/2。
- `aion-batch.exe` 支持单帧和 v16 数量为 2 的流（最多 661 字节），分别核验 CRC、语义和布局。移除首段末尾返回指令，原跳到该处的分支自然到达第二段首指令。初试搬移输入被 GCC 优化成未链接的 `memmove`，改为按偏移直接读两帧。JS 种子分别解析后合并指令重新编码；运行入口分别获取原生编码并按 v37 核验整份 EXE。
- `node verify-pair.cjs` 对照 256 组转向和反弹的中间、最终状态（32 种掩码），验证换序、重复组件、末尾跳转、128 条短指令、699/700 字节、双帧损坏和跨界跳转。组合 110 条、484 字节、EXE 2048 字节。以该测试的 256 组数据交替串行 3 轮，含启动和 JSON 转换，分开两次运行中位 3087 ms，组合运行 1894 ms。`verify-run`、`verify-check`、`verify-tools`、`verify-platform`、`verify-front`、`verify-ai`、`verify-batch` 通过；`verify-ir` 并行时一次子进程超时，单独按原时限复测通过。命令均为 `node 名称.cjs`。

## AION v40 / 组合前的状态槽分析（`da91c6b`）

- `runner=$(node prepare-run.cjs)` 后 `bash "$runner/run.sh" --effects ball-steer.aion`，或 `bash "$runner/run.sh" --effects --pair ball-steer.aion ball-reflect.aion`。只分析，不运行目标；`aion-effects.exe`（7680 字节）接收 v39 同款单/双帧。首次从 v39 用 `bash build-tools.sh 旧工具目录名` 过渡一次，新工具支持 `aion_effect` 符号后可直接 `--named`；平台层按 v29 重新制备，制备运行入口依赖同 v37。
- `effect-slot.aion`（21 条、102 字节）按每槽每条指令反向推导；`effects.h` 合并两条后继并逐步独立复核。`readsInput`/`writeFirst` 代表至少一条路径首次访问为读/写；`mayWrite` 包含 `mustWrite`，`preserves` 为从未写入。组合 `external` 为可能读到初始值；`provided`/`conditional` 为后段可能读入且前段必写/条件写；`mayDiscard`/`mustDiscard` 为可能/一定发生前段写、后段未读即覆盖。按结构路径统计，含不可达分支，仅报告，不自动拒绝；不代替组合的 699 字节限制检查。
- 转向后反弹 `provided=[2,3,4]`、`conditional=[]`、`mustDiscard=[7]`（有意清空临时槽），反向则 `conditional=[2,3]`。`node verify-effects.cjs` 通过 3072 组单步、8 个单程序及 64 个组合的独立正向路径枚举、实际条件传值、错误组件及损坏帧拒绝。`verify-check`、`verify-front`、`verify-run`、`verify-pair`、`verify-ball-native`、`verify-tools`、`verify-platform` 通过（`node 名称.cjs`），两代各 15 个对象和 10 个 EXE 与参考一致。

## AION v41 / 跨组件常量传播（`329fa64`）

- `runner=$(node prepare-run.cjs)` 后运行 `bash "$runner/run.sh" --constants --pair ball-steer.aion ball-reflect.aion`，单程序省略 `--pair` 和第二个文件。`aion-effects.exe`（8704 字节）在 v40 帧前识别 `C` 加 LF，原 `--effects` 保留结构路径对照。首次从 v40 过渡用 `bash build-tools.sh 旧工具目录名`，后续可 `--named`；更新平台层后重制摘要。制备和运行依赖同 v37。
- `effects.h` 从未知状态开始，按 u32 规则推导每条指令入口处的槽和累加器。合流只保留一致常量，前段出口的槽传到后段。`effect-edge.aion`（18 条、94 字节）选取顺序、跳转或两者，C 独立复核。新增 `exitSlots`（未知为 null）、`unreachable`（从 1 起的展开指令号）。仅用于分析，所有路径仍做完整语法和语义校验；未知值间的关联未追踪。
- 实测前段清零槽 4 后，后段第 10..14、18..22 条不可达，`mayDiscard` 从 `[2,3,7]` 缩为 `[7]`，单独分析后段时保留两个分支。`node verify-constants.cjs` 核验 120 组分支、算术回绕、合流、末指令、256 组原生小球结果、死分支非法写入与错误组件。`verify-tools`、`verify-platform` 的 26 份报告各核对 256 条具体轨迹，两代 16 个对象和 10 个工具逐字节复现。`verify-effects`、`verify-pair`、`verify-run`、`verify-front`、`verify-check`、`verify-ball-native` 通过（均用 `node 名称.cjs`）。

## 当前：AION v42 / 原生不可达代码裁剪实验

- 重新 `runner=$(node prepare-run.cjs)` 后，Git Bash 新文件：`bash "$runner/run.sh" --pruned-ir --pair ball-steer.aion ball-reflect.aion > motion.aionir`。单程序省略 `--pair` 和第二个文件。显式输出二进制 IR，错误 JSON 走 stderr。对应原生接口 `aion-effects.exe` 读 `P` 加 LF 和完整单/双帧。双帧后段利用前段常量，只作为同一有序组合使用。日常执行路径仍走 v39，制备依赖同 v37。
- `effects.h` 在 v41 校验与常量分析后逆序统计保留指令，删除不可达指令及跳距归零的分支，复用 `parse-block.aion` 重算保留跳距，独立复核并重新验证、编码和计算 CRC。原组合仍受 699 字节限制。`node verify-prune.cjs` 另用 JS 反复过滤原索引对照 IR，再用种子逐字节检查两版 PE，限时运行并比对独立解释器、返回值和 8 槽。
- 8 例各 256 组结果一致，二次裁剪字节一致。小球组合 110→98 条，IR 571→511 字节，函数 484→422 字节，EXE 均 2048 字节；单独反弹保留 64 条。跳到返回的极端样本 696→6 字节，EXE 2560→1536 字节。跨区跳转、空分支连锁、满容量、无效死分支、上限、CRC 和错位组件均验证。`verify-tools`、`verify-platform` 核对 26 组裁剪 IR 和 PE；`verify-front`、`verify-check`、`verify-effects`、`verify-constants`、`verify-pair`、`verify-run` 通过（均 `node 名称.cjs`）。未测运行速度。
- 下一步：实验剔除被覆盖且无人使用的累加器运算，例如小球后段残留的两组按键读取和掩码。保留控制流、所有槽写入和最终返回值，比较收益与验证成本。

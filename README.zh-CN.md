# AION

[English](README.md) · [MITNC-1.1 许可证](LICENSE) · [研发与实验记录](AGENTS.md)

AION 是一门面向 AI 编写、组合和验证程序的实验性语言。首个公开源码版本为 **v42**，目标平台为 Windows x86-64。

每个程序使用一个 32 位累加器和 8 个无符号 32 位状态槽。工具链能生成独立运行的 Windows EXE、批处理程序，以及可供其他程序调用的 COFF 目标文件。交互示例 **Reflect** 用 AION 编写转向和碰撞逻辑，C 负责 Win32 窗口、输入和绘制。

## 快速体验

在 Windows x64 的 Git Bash 中进入项目根目录。参考实现使用 Node.js 内置模块，实测版本为 24.18.0。

```bash
node aion.cjs check < baseline.aion
node aion.cjs batch '[[718,359,5,4],[360,180,5,4]]' < ball-reflect.aion
```

[baseline.aion](baseline.aion) 用四条指令计算 `(7 + 5) × 3 − 4 = 32`：

```text
set 7
add 5
mul 3
sub 4
```

第二条命令分别模拟两组初态的一帧运动。第一组撞到两面墙，反弹到 `(717,357)`；第二组移动到 `(365,184)`。每组返回计算结果 `result` 和 8 个状态槽 `state`。负速度以补码表示。

## 构建与验证

以下命令还需要把 MinGW-w64 GCC 和 GNU binutils 加入 `PATH`，开发环境使用 GCC 16.2。可分别运行：

```bash
node prepare-run.cjs
node verify-prune.cjs
node verify-ball-native.cjs
```

`prepare-run.cjs` 会打印新目录名。把下面的 `aion-run-XXXXXX` 替换为实际目录名。后续调用使用 Git Bash 工具和原生程序。

```bash
runner=aion-run-XXXXXX
bash "$runner/run.sh" --pair ball-steer.aion ball-reflect.aion <<< '[[718,359,5,4,16]]'
bash "$runner/run.sh" --constants --pair ball-steer.aion ball-reflect.aion
```

第一条运行命令先转向再反弹，返回 `350`，位置为 `(715,350)`。第二条命令报告不可达指令以及程序退出时能够确定的槽值。每个组件独立验证，只允许前向分支，展开后最多 64 条指令，组合后的函数体上限为 699 字节。运行入口在启动前核对完整 EXE，每个目标进程限时 2 秒。

`verify-prune.cjs` 用独立解释器核对优化前后原生程序的结果。`verify-ball-native.cjs` 会打开并自动关闭真实窗口，需要可交互桌面。

### 构建 Reflect 变速小球

用可信的本地工具构建两个种子，重建完整工具链，再链接窗口：

```bash
set -e
seed=$(mktemp -d aion-run-XXXXXX)
cp "$(node build-check.cjs --pack)" "$seed/aion-pack.exe"
cp "$(node build-check.cjs --object)" "$seed/aion-object.exe"
tools=$(bash build-tools.sh --named "$seed")
bash build-ball.sh --named --reflect "$tools"
```

双击最后一条命令输出目录里的 `AION.exe`。按 `1` 常速、`2` 加速，方向键转向，空格暂停或继续，暂停时按 `N` 单步，`R` 重置，`Esc` 退出。

## v42 的实验成果和局限

- 工具链已使用 16 个 AION 组件。给定两份可信原生工具，可以重新生成这些组件和 10 个原生工具。从源码制备首套工具和独立验收仍使用 Node.js，构建还依赖 C、Bash 和外部工具链。
- 转向与反弹组合启用不可达代码裁剪后，函数体从 484 字节缩至 422 字节。受文件对齐影响，两版 EXE 均为 2,048 字节。具体对照见 [v42 验收程序](verify-prune.cjs)。
- 后续研究方向包括消除无用的累加器运算、改进组件组合的安全性和推进自举。[研发记录](AGENTS.md) 保存了技术选择、限制及历次实验结果。

## 参与和许可

欢迎提交 Issue 和 Pull Request。请附最小 `.aion` 输入、预期行为及可复现的验证命令。提交前排除生成的二进制文件、日志和凭据。

Copyright (c) 2026 qxcnm。本项目按 [MIT + No Capture License（MITNC-1.1）](LICENSE) 公开源码，标识为 `LicenseRef-MITNC-1.1`。符合条件的非排除方可按条款商用。第 2 节根据行为规定排除条件及例外。这是一份自定义源码可用许可证，区别于标准 MIT 和 OSI 定义的开源许可证。请阅读[上游许可原文](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)。

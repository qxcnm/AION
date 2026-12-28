# AION

[简体中文](README.zh-CN.md) · [MITNC-1.1](LICENSE) · [Experiment log (Chinese)](AGENTS.md)

AION is an experimental programming language for AI agents to write, compose, and verify small native programs. The first public source release is **v42**, targeting Windows x86-64.

A program operates on a 32-bit accumulator and eight unsigned 32-bit state slots. AION can turn a program into a standalone Windows executable, a batch processor, or a COFF object that another program can call. The **Reflect** demo uses AION for steering and collisions and a small C host for the Win32 window, input, and drawing.

## Try it

Run these commands from the repository root in Git Bash on Windows x64. The reference path was tested with Node.js 24.18.0 and uses only built-in modules.

```bash
node aion.cjs check < baseline.aion
node aion.cjs batch '[[718,359,5,4],[360,180,5,4]]' < ball-reflect.aion
```

[baseline.aion](baseline.aion) computes `(7 + 5) * 3 - 4 = 32`:

```text
set 7
add 5
mul 3
sub 4
```

The batch example starts two independent frames. The first ball crosses both walls and ends at `(717,357)`; the second ends at `(365,184)`. Each row returns `result` and all eight slots in `state`. Velocities use two's complement.

## Build and verify

Add MinGW-w64 GCC and GNU binutils to `PATH` for the following commands. The development environment used GCC 16.2. Run each command separately.

```bash
node prepare-run.cjs
node verify-prune.cjs
node verify-ball-native.cjs
```

`prepare-run.cjs` prints a new directory name. Set `runner` to that name. The prepared runner uses Git Bash utilities and native tools for subsequent calls.

```bash
runner=aion-run-XXXXXX
bash "$runner/run.sh" --pair ball-steer.aion ball-reflect.aion <<< '[[718,359,5,4,16]]'
bash "$runner/run.sh" --constants --pair ball-steer.aion ball-reflect.aion
```

The first command applies steering before reflection and returns `350` at `(715,350)`. The second reports which instructions are unreachable and which slot values are known at exit. Each component is validated separately, allows only forward branches, and expands to at most 64 instructions. The combined function is limited to 699 bytes. The runner verifies the executable before launch and limits each target process to two seconds.

`verify-prune.cjs` compares the original and optimized native programs against a separate interpreter. `verify-ball-native.cjs` opens and closes real windows and requires an interactive desktop.

### Build Reflect

Build a fresh seed pair, rebuild the full toolchain, then link the window. Use only trusted local tools for these steps.

```bash
set -e
seed=$(mktemp -d aion-run-XXXXXX)
cp "$(node build-check.cjs --pack)" "$seed/aion-pack.exe"
cp "$(node build-check.cjs --object)" "$seed/aion-object.exe"
tools=$(bash build-tools.sh --named "$seed")
bash build-ball.sh --named --reflect "$tools"
```

Open `AION.exe` in the directory printed by the last command. Use **1 / 2** for cruise / boost, **arrow keys** to steer, **Space** to pause, **N** to step while paused, **R** to reset, and **Esc** to exit.

## What v42 demonstrates

- The toolchain uses 16 AION components. Starting with two trusted native tools, the build can regenerate the components and ten tools. Bootstrapping from source and independent checks still use Node.js; C, Bash and external build tools remain part of the workflow.
- In the steering + reflection example, opt-in unreachable-code pruning reduced the combined function from 484 to 422 bytes. Both executables occupy 2,048 bytes after file alignment. See [the v42 experiments](verify-prune.cjs) for the cases and checks.
- Future work includes eliminating unused accumulator operations, safer component composition and further self-hosting. The [research log](AGENTS.md) records decisions, limitations and earlier experiments.

## Contributing and licensing

Issues and pull requests are welcome. Include a minimal `.aion` input, expected behavior and a reproducible verification command. Keep generated binaries, logs and credentials out of commits.

Copyright (c) 2026 qxcnm. AION is **source-available** under the [MIT + No Capture License (MITNC-1.1)](LICENSE), `LicenseRef-MITNC-1.1`. It allows commercial use for non-excluded parties subject to its terms. Section 2 defines conduct-based exclusions and safe harbors. This is a custom license, not the standard MIT license or an OSI open-source license. See the [upstream license](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE).

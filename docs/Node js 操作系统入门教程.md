# Node.js 操作系统原语深度剖析

> 以 [NanoClaw](../README.md) 项目真实代码为线索，从每个 Node.js API 的函数签名出发，
> 向下挖掘到操作系统系统调用层面，结合项目使用场景理解"为什么这样调用"。
>
> 组织方式：按操作系统经典子系统分章节，每章内逐个 API 深入剖析。
>
> 每个条目包含：函数签名 → 操作系统执行流程图 → 系统调用映射表 → 参数与 OS 原语对应 → NanoClaw 使用场景 → 进程/资源关系图。

---

## 目录

- [第一节：进程与子进程](#第一节进程与子进程)
  - [1.1 spawn()](#11-spawn)
  - [1.2 execSync()](#12-execsync)
  - [1.3 execFile()](#13-execfile)
  - [1.4 process.on('SIGTERM' / 'SIGINT')](#14-processonsigterm--sigint)
  - [1.5 process.on('uncaughtException')](#15-processonuncaughtexception)
  - [1.6 process.kill(pid, signal)](#16-processkillpid-signal)
  - [1.7 process.exit(code)](#17-processexitcode)
- [第二节：文件系统与 I/O](#第二节文件系统与-io)
  - [2.1 fs.writeFileSync + fs.renameSync — 原子写入模式](#21-fswritefilesync--fsrenamesync--原子写入模式)
  - [2.2 fs.readFileSync](#22-fsreadfilesync)
  - [2.3 fs.mkdirSync({ recursive })](#23-fsmkdirsync-recursive)
  - [2.4 fs.readdirSync + fs.statSync](#24-fsreaddirsync--fsstatsync)
  - [2.5 fs.unlinkSync](#25-fsunlinksync)
  - [2.6 fs.existsSync](#26-fsexistssync)
  - [2.7 fs.openSync / fs.closeSync — 文件描述符操作](#27-fsopensync--fclosesync--文件描述符操作)
  - [2.8 fs.realpathSync — 符号链接解析](#28-fsrealpathsync--符号链接解析)
  - [2.9 path.resolve / path.join / path.relative](#29-pathresolve--pathjoin--pathrelative)
- [第三节：网络与流](#第三节网络与流)
  - [3.1 createServer()](#31-createserver)
  - [3.2 req.on('data') + Buffer.concat()](#32-reqondata--bufferconcat)
  - [3.3 readable.pipe(writable)](#33-readablepipewritable)
  - [3.4 spawn() stdio 选项对比](#34-spawn-stdio-选项对比)
- [第四节：平台抽象与设备](#第四节平台抽象与设备)
  - [4.1 os.platform()](#41-osplatform)
  - [4.2 os.networkInterfaces()](#42-osnetworkinterfaces)
  - [4.3 os.homedir()](#43-oshomedir)
- [第五节：环境与进程元信息](#第五节环境与进程元信息)
  - [5.1 process.env](#51-processenv)
  - [5.2 process.cwd()](#52-processcwd)
  - [5.3 process.pid](#53-processpid)
- [附录：NanoClaw 进程架构全景图](#附录nanoclaw-进程架构全景图)

---

## 第一节：进程与子进程

Unix 系统创建新进程采用 **fork + exec** 模型：

1. **fork()**：父进程复制自己，创建一个子进程。子进程获得父进程内存、文件描述符表的完整副本。
2. **exec()**：子进程调用 exec，用新程序的机器码替换自己的内存映像，变成一个全新的进程。

两者分离的设计允许在 fork 之后、exec 之前对子进程进行配置（如重定向文件描述符、设置环境变量）。

> **fork() 的 Copy-on-Write（写时复制）优化**：fork 看似"复制整个内存"，但内核使用 COW 技巧——fork 后父子进程共享同一块物理内存页，直到某一方尝试修改时，内核才复制被修改的页。这意味着 fork 的开销主要只是复制页表（几 MB），而不是真正复制全部内存（可能几 GB）。在 `exec()` 替换内存映像后，子进程的旧内存页完全不需要复制。

> **pipe() 管道的本质**：pipe 是内核维护的一个固定大小缓冲区（Linux 默认 64KB）。它有两个端——读端和写端，各对应一个文件描述符。写入端的数据暂存在内核缓冲区中，读取端从中取出。管道是单向的：数据只能从写端流向读端。当缓冲区满时，写端阻塞；当缓冲区空时，读端阻塞。这就是父子进程通信的基础机制。

**信号（Signal）** 是操作系统向进程发送的异步通知。SIGTERM（15）是"请优雅退出"，SIGKILL（9）是"强制杀死"。进程可以捕获 SIGTERM 做清理工作，但无法捕获 SIGKILL。

**进程组与会话**：每个进程属于一个进程组，进程组属于一个会话（session）。`setsid()` 创建新会话和新进程组，脱离终端控制——这就是 Unix 守护进程的创建方式。

### 1.1 spawn()

```
spawn(command: string, args: string[], options?: SpawnOptions): ChildProcess
```

#### Node.js 官方文档解释

`child_process.spawn(command[, args][, options])` 使用给定的 command 和 args 异步地衍生一个新进程。不创建 shell（除非指定 `shell: true`），返回 ChildProcess 实例，通过流（stdin/stdout/stderr）与子进程通信。这是 child_process 模块中最通用的方法，其他方法（exec、execFile、fork）都基于它实现。

#### 操作系统层面的执行过程

```
Node.js 主进程 (PID 1000)
    │
    │  1. pipe() × 3 → 创建 stdin/stdout/stderr 管道
    │
    │  2. fork() → 创建子进程 (PID 1001)
    │     子进程继承父进程的 fd 表副本
    │     子进程将 fd 0/1/2 重定向到管道端
    │
    │  3. 子进程调用 execve(command, args, env)
    │     — 替换子进程内存映像为目标程序
    │
    │  4. 主进程继续执行（不阻塞！）
    │     通过 pipe 读写子进程的 stdin/stdout
    │     子进程异步运行，通过事件通知结果
    ▼
主进程事件循环正常运转
```

#### NanoClaw 使用场景

**场景 1：启动 Docker 容器**（`src/container-runner.ts:350`）

```typescript
const container = spawn(CONTAINER_RUNTIME_BIN, containerArgs, {
  stdio: ['pipe', 'pipe', 'pipe'],
});
```

- stdio 全部用 pipe，因为宿主进程需要收集容器的输出、向容器发送输入
- 返回 ChildProcess 对象，通过 `.stdout.on('data')` 异步接收输出
- 容器长时间运行（可能几分钟），必须用异步 spawn 而非 execSync

**场景 2：启动 detached Claude Remote Control**（`src/remote-control.ts:112`）

```typescript
const stdoutFd = fs.openSync(STDOUT_FILE, 'w');
const stderrFd = fs.openSync(STDERR_FILE, 'w');

proc = spawn('claude', ['remote-control', '--name', 'NanoClaw Remote'], {
  cwd,
  stdio: ['pipe', stdoutFd, stderrFd],
  detached: true,
});

// 子进程已继承 fd 副本，父进程关闭自己的
fs.closeSync(stdoutFd);
fs.closeSync(stderrFd);
proc.unref();  // 告诉事件循环不要等这个子进程
```

关键设计：
- `detached: true` + `proc.unref()` → 子进程成为独立守护进程
- stdout/stderr 重定向到文件而非 pipe → 父进程重启时不会触发 SIGPIPE
- 父进程关闭 fd → 子进程通过 fork 继承了副本，不受影响

#### 关键系统调用

| 系统调用 | 作用 |
|----------|------|
| `pipe()` | 创建管道对（读端 + 写端），用于父子进程通信 |
| `fork()` | 复制当前进程，创建子进程 |
| `execve()` | 用新程序替换子进程的内存映像 |
| `dup2()` | 将子进程的 fd 0/1/2 重定向到管道 |

> **`dup2()` 的作用**：`dup2(old_fd, new_fd)` 将 `new_fd` 指向 `old_fd` 所指的同一个文件/管道。例如 `dup2(pipe_write_fd, 1)` 让 fd 1（stdout）指向管道写端——此后所有 `printf()` 输出都写入管道而不是终端。这是 shell 管道 `|`、重定向 `>` 的底层机制。

#### 参数与 OS 原语对应

```typescript
spawn('docker', ['run', '-i', '--rm', 'image'], {
  stdio: ['pipe', 'pipe', 'pipe'],  // 每个元素调用 pipe()
  cwd: '/tmp',                       // 子进程调用 chdir('/tmp')
  env: { FOO: 'bar' },               // 传递给 execve 的环境变量
  detached: true,                     // 子进程调用 setsid()
  uid: 1000,                          // 子进程调用 setuid(1000)
  gid: 1000,                          // 子进程调用 setgid(1000)
});
```

**stdio 选项与 OS 原语的对应**：

| stdio 值 | OS 行为 |
|----------|---------|
| `'pipe'` | 调用 `pipe()` 创建管道，子进程写、父进程读 |
| `'inherit'` | 子进程的 fd 直接指向父进程的同一个终端设备 |
| `'ignore'` | 子进程的 fd 指向 `/dev/null` |
| `fd number` | 子进程的 fd 直接 `dup2()` 到指定的已打开文件 |

**detached 选项**：底层调用 `setsid()`，让子进程成为新的会话领导者和进程组组长。效果是：父进程退出后子进程继续存活，不受父进程终端的信号影响。

> **`proc.unref()` 的作用**：默认情况下，Node.js 事件循环会保持对子进程的引用——只要子进程还活着，父进程就不会退出。`proc.unref()` 告诉事件循环"不要因为这个子进程而阻止父进程退出"。这不会杀死子进程，只是解除了父子进程之间的生命周期绑定。通常与 `detached: true` 配合使用。

#### 进程关系图

```
场景 1：Docker 容器

  Node.js 主进程 (PID 1000)
    │
    ├─ pipe(stdin)  ←── 写入 JSON 输入
    ├─ pipe(stdout) ──→ 读取容器输出
    └─ pipe(stderr) ──→ 读取容器日志
         │
         └─ docker (PID 1001) ← spawn 创建
              │
              └─ [Docker 守护进程] → 容器进程

场景 2：detached 守护进程

  Node.js 主进程 (PID 1000)
    │
    │  spawn(detached: true)
    │  proc.unref()
    │
    └─ [新会话] claude remote-control (PID 1001)
         │ setsid() → 脱离父进程会话
         │ stdout → stdout.log (文件)
         │ stderr → stderr.log (文件)
         │
         │  父进程退出后继续存活
```

---

### 1.2 execSync()

```
execSync(command: string, options?: ExecSyncOptions): Buffer | string
```

#### Node.js 官方文档解释

`child_process.execSync(command[, options])` 同步执行一个 shell 命令并返回其 stdout。命令通过 shell 执行（默认 `/bin/sh`），支持管道、重定向等 shell 特性。会阻塞 Node.js 事件循环，直到子进程完全退出。返回值是 Buffer（除非指定 `encoding`）。适用于简单的命令行工具调用，不适用于大量数据输出。

#### 操作系统层面的执行过程

```
Node.js 主进程 (PID 1000)
    │
    │  1. fork() → 创建子进程 (PID 1001)
    │
    │  2. 子进程调用 execve("/bin/sh", ["-c", "docker info"])
    │     — 替换子进程的内存映像为 shell
    │     — shell 再 fork + execve 启动 docker 客户端
    │
    │  3. 主进程调用 waitpid() 阻塞等待子进程结束
    │     ⚠️ 此时 Node.js 事件循环被完全冻结
    │
    │  4. 子进程退出，waitpid() 返回
    │     主进程恢复执行，拿到 stdout/stderr
    ▼
继续执行下一行代码
```

#### NanoClaw 使用场景

**场景 1：停止容器**（`src/container-runtime.ts:65`）

```typescript
execSync(`${CONTAINER_RUNTIME_BIN} stop -t 1 ${name}`, { stdio: 'pipe' });
```

- `docker stop -t 1` 先发 SIGTERM，1 秒后发 SIGKILL
- `stdio: 'pipe'` 抑制输出，避免日志污染
- 容器名先用正则 `/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/` 校验，防止 shell 注入

**场景 2：检查 Docker 状态**（`src/container-runtime.ts:71`）

```typescript
execSync(`${CONTAINER_RUNTIME_BIN} info`, {
  stdio: 'pipe',
  timeout: 10000,
});
```

- 启动阶段调用一次，`docker info` 通常几百毫秒就返回
- `timeout: 10000` 防止 Docker 无响应时永久阻塞
- 为什么用 execSync 而不是异步版本：启动阶段阻塞可接受，后续消息处理用异步路径

**场景 3：清理孤儿容器**（`src/container-runtime.ts:111`）

```typescript
const output = execSync(
  `${CONTAINER_RUNTIME_BIN} ps --filter name=nanoclaw- --format '{{.Names}}'`,
  { stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf-8' },
);
const orphans = output.trim().split('\n').filter(Boolean);
```

- 需要拿到命令输出，所以用 `encoding: 'utf-8'` 让返回值为 string
- 仍然是启动阶段的一次性调用

#### 关键系统调用

| 系统调用 | 作用 |
|----------|------|
| `fork()` | 创建子进程（复制当前进程） |
| `execve()` | 用新程序替换子进程（加载 /bin/sh） |
| `pipe()` | 创建管道连接父子进程的 stdout/stderr |
| `waitpid()` | 父进程阻塞等待子进程退出 |

#### 参数与 OS 原语对应

```typescript
execSync('docker info', {
  stdio: 'pipe',       // 调用 pipe() 创建管道，捕获输出
  timeout: 10000,      // 10s 后发 SIGTERM，再发 SIGKILL
  cwd: '/tmp',         // 子进程 chdir('/tmp')
  env: { FOO: 'bar' }, // 传递给 execve 的环境变量
  encoding: 'utf-8',   // 返回 string 而非 Buffer
  shell: '/bin/bash',  // 指定 shell（默认 /bin/sh）
  maxBuffer: 1024*1024 // stdout 最大缓冲（超出则崩溃）
});
```

**stdio 三种模式**：

```typescript
// 1. 'pipe' — 捕获输出，返回给调用者
const out = execSync('echo hello', { stdio: 'pipe' });
// out → Buffer <68 65 6c 6c 6f 0a>

// 2. 'inherit' — 直接输出到父进程的终端
execSync('echo hello', { stdio: 'inherit' });
// 终端直接看到 "hello"，函数返回 null

// 3. 'ignore' — 丢弃输出
execSync('echo hello', { stdio: 'ignore' });
// 输出被丢弃，函数返回 null
```

底层区别：`pipe` 模式调用 `pipe()` 系统调用创建管道，子进程写管道、父进程读管道；`inherit` 则直接把子进程的 fd 指向父进程的同一个终端设备。

**timeout 的工作原理**：

```
时间线：
0s      fork() + execve()
...     子进程运行中
10s     kill(childPid, SIGTERM)  → 内核将信号投递到子进程
        子进程被终止
        waitpid() 返回
        execSync 抛出 Error (code = 'ETIMEDOUT')
```

Node.js 设置一个定时器，超时后向子进程发送 SIGTERM，如果还不退出再发 SIGKILL，然后让 `waitpid()` 返回。

#### 进程关系图

```
执行 execSync('docker info') 时的进程树：

init/systemd (PID 1)
  └─ node (PID 1000) ← NanoClaw 主进程
       │  waitpid() 阻塞中...
       │
       └─ /bin/sh (PID 1001) ← fork 出的子进程
            └─ docker (PID 1002) ← shell 又 fork 出的子进程
                 └─ [Docker 守护进程通信]
```

三次 fork：Node → shell → 实际命令。这也是为什么 execSync 比 spawn 慢——多了一层 shell 解析。如果不需要 shell 特性（管道 `|`、重定向 `>`、通配符 `*`），用 `execFileSync` 可以跳过 shell，少一次 fork。

---

### 1.3 execFile()

```
execFile(file: string, args: string[], options?, callback?): ChildProcess
```

#### Node.js 官方文档解释

`child_process.execFile(file[, args][, options][, callback])` 类似 exec() 但默认不衍生 shell。直接执行指定的可执行文件，参数作为独立数组传递，避免了 shell 注入风险。返回 ChildProcess 实例。如果需要 shell 的特性（通配符、管道），应显式设置 `shell: true`。

#### 操作系统层面的执行过程

```
Node.js 主进程 (PID 1000)
    │
    │  1. pipe() × 3 → 创建管道
    │
    │  2. fork() → 创建子进程 (PID 1001)
    │
    │  3. 子进程直接调用 execve(file, args, env)
    │     ⚠️ 不经过 /bin/sh！直接执行目标程序
    │
    │  4. 异步版本：主进程继续运行
    │     同步版本 (execFileSync)：waitpid() 阻塞等待
    ▼
```

#### NanoClaw 使用场景

**执行清理脚本**（`src/session-cleanup.ts:10`）

```typescript
const SCRIPT_PATH = path.resolve(process.cwd(), 'scripts/cleanup-sessions.sh');

execFile('/bin/bash', [SCRIPT_PATH], { timeout: 60_000 }, (err, stdout) => {
  if (err) {
    logger.error({ err }, 'Session cleanup failed');
    return;
  }
  const summary = stdout.trim().split('\n').pop();
  if (summary) logger.info(summary);
});
```

- 用 `execFile` 而非 `execSync`：清理是异步操作，不应阻塞主循环
- 参数以数组传递（`[SCRIPT_PATH]`），不经过 shell 解析，避免注入风险
- `timeout: 60_000`：清理脚本最多运行 60 秒

#### 与 execSync 的对比

| 特征 | execSync | execFile / execFileSync |
|------|----------|------------------------|
| 是否经过 shell | 是，`/bin/sh -c` | 否，直接 execve |
| fork 次数 | 2 次（Node→sh→命令） | 1 次（Node→命令） |
| 命令注入风险 | 高（shell 解析特殊字符） | 低（参数数组传递） |
| 能否用管道/通配符 | 能（shell 处理） | 不能 |
| 返回时机 | 同步阻塞，子进程退出后返回 | 异步回调（execFile）/ 同步阻塞（execFileSync） |
| 适用场景 | 需要 shell 语法的一次性命令 | 直接执行程序、运行脚本 |

#### 关键系统调用

| 系统调用 | 作用 |
|----------|------|
| `pipe()` | 创建管道对，用于捕获 stdout/stderr |
| `fork()` | 创建子进程（复制当前进程） |
| `execve()` | **直接**替换子进程内存映像为目标程序（不经过 shell） |
| `dup2()` | 将子进程 fd 0/1/2 重定向到管道端 |

> **`execve()` vs shell 的本质区别**：`execve()` 是内核提供的系统调用，直接用目标程序的机器码替换当前进程。而 `/bin/sh -c "cmd"` 是先启动 shell 进程，shell 内部再调用 `fork()` + `execve()` 执行实际命令。这多了一次 fork，且 shell 会解析特殊字符（`;`、`|`、`$()`、`` ` ``），导致命令注入风险。

#### 参数与 OS 原语对应

```typescript
execFile('/bin/bash', ['scripts/cleanup.sh'], {
  timeout: 60_000,      // 超时后 kill(childPid, SIGTERM)
  maxBuffer: 1024*1024, // stdout 缓冲区上限
  cwd: '/tmp',          // 子进程 chdir('/tmp')
  env: { FOO: 'bar' },  // 传递给 execve 的环境变量
  encoding: 'utf-8',    // 返回 string 而非 Buffer
  shell: false,         // 默认 false — 不经过 shell
}, (err, stdout, stderr) => {
  // 异步回调，子进程退出后触发
});
```

**`shell` 选项**：虽然 `execFile` 默认不经过 shell，但可以设置 `shell: true` 让参数通过 shell 解析。这样做会失去安全优势（参数不再被隔离），但能用 shell 特性如通配符。NanoClaw 不使用此选项。

#### 进程关系图

```
execFile('/bin/bash', ['/path/to/script.sh'])

Node.js 主进程 (PID 1000)
  │
  └─ /bin/bash (PID 1001) ← 直接 fork + execve
       │  无 /bin/sh 中间层
       └─ [执行 cleanup-sessions.sh]
```

---

### 1.4 process.on('SIGTERM' / 'SIGINT')

```
process.on('SIGTERM', (signal: string) => void): void
process.on('SIGINT', (signal: string) => void): void
```

#### Node.js 官方文档解释

`process.on('signal', listener)` 为进程注册信号事件监听器。Node.js 默认对 SIGTERM 执行退出，对 SIGINT 也执行退出。注册监听器后，进程不会因该信号退出，而是执行监听器回调。注意：SIGKILL 和 SIGSTOP 无法被捕获。信号处理函数中不应执行耗时操作，因为某些信号可能会被操作系统重复发送。

#### 操作系统层面的信号投递

```
用户按 Ctrl+C
    │
    │  终端驱动检测到 Ctrl+C
    │
    │  内核向前台进程组发送 SIGINT (信号 2)
    │
    │  ┌─────────────────────────────────────┐
    │  │  NanoClaw 主进程                     │
    │  │                                     │
    │  │  信号队列: [SIGINT]                 │
    │  │       ↓                             │
    │  │  V8 中断 JS 执行                    │
    │  │       ↓                             │
    │  │  检查是否注册了信号处理器            │
    │  │       ↓ 是                          │
    │  │  调用 process.on('SIGINT') 的回调   │
    │  └─────────────────────────────────────┘
```

**常见信号**：

| 信号 | 编号 | 含义 | 能否捕获 |
|------|------|------|----------|
| SIGINT | 2 | 用户按下 Ctrl+C | 能 |
| SIGTERM | 15 | 请求进程终止（"请优雅退出"） | 能 |
| SIGKILL | 9 | 强制终止进程 | 不能 |
| SIGPIPE | 13 | 写入已关闭的管道/Socket | 能（Node.js 默认忽略） |
| SIGCHLD | 17 | 子进程状态改变（退出/暂停） | 能（Node.js 内部处理） |

> **SIGCHLD 的作用**：当子进程退出时，内核自动向父进程发送 SIGCHLD。Node.js 内部捕获此信号并调用 `waitpid()` 回收子进程资源，防止僵尸进程堆积。这也是 `ChildProcess` 对象能触发 `'exit'` 事件的原因。

#### NanoClaw 使用场景

**优雅关闭**（`src/index.ts:561-569`）

```typescript
const shutdown = async (signal: string) => {
  logger.info({ signal }, 'Shutdown signal received');
  proxyServer.close();              // 1. 停止接受新请求
  await queue.shutdown(10000);      // 2. 等待消息队列排空（最多 10s）
  for (const ch of channels) await ch.disconnect();  // 3. 断开所有通道
  process.exit(0);                  // 4. 主动退出
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
```

#### 优雅关闭时序图

```
SIGTERM 到达
    │
    ├─ 1. proxyServer.close()
    │     停止接受新的 HTTP 请求
    │     但已建立的连接继续处理
    │
    ├─ 2. queue.shutdown(10000)
    │     设置 shuttingDown = true
    │     不杀容器（detached），等它们自然退出
    │     最多等待 10 秒
    │
    ├─ 3. channels.forEach(ch => ch.disconnect())
    │     关闭 WhatsApp/Telegram/Slack 连接
    │
    └─ 4. process.exit(0)
          调用 exit(0) 系统调用
          内核回收进程资源（fd、内存、管道）
```

不注册信号处理器的后果：SIGTERM 的默认行为是立即终止进程——正在处理的请求会被丢弃，数据库写入可能未完成，网络连接被强制关闭。

---

### 1.5 process.on('uncaughtException')

```
process.on('uncaughtException', (error: Error) => void): void
process.on('unhandledRejection', (reason: unknown) => void): void
```

#### Node.js 官方文档解释

`process.on('uncaughtException', listener)` 捕获未被 try/catch 处理的异常。Node.js 官方不建议使用此事件恢复应用状态（因为可能导致资源泄漏和不一致状态），推荐的做法是记录异常日志后立即关闭进程。在 Node.js 中，未捕获的异常默认会导致进程退出（退出码 1）。

#### 操作系统层面的关系

V8 引擎在 JS 代码抛出异常且未被 try/catch 捕获时，会触发 `uncaughtException` 事件。这不是操作系统信号，而是 **V8 层面的异常传播机制**。但如果未被处理，Node.js 默认会将异常打印到 stderr 然后以退出码 1 调用 `exit()`。

> **V8 异常传播链**：当 JS 抛出异常（`throw new Error()`），V8 逐帧展开调用栈（stack unwinding），寻找 `try/catch`。如果直到事件循环顶层（即 libuv 的事件回调入口）都没有找到 catch，Node.js 触发 `uncaughtException`。注意：Promise 的 `.catch()` 和 `try/catch` 是两条独立的错误处理链，互不干扰。

```
JS 代码抛出异常
    │
    │  没有 try/catch 捕获
    │
    │  V8 逐帧展开调用栈（stack unwinding）
    │  从 throw 点沿调用链向上查找 catch
    │       ↓
    │  到达事件循环顶层（libuv 回调入口）
    │  未找到 catch
    │       ↓
    │  检查是否注册了 uncaughtException 处理器
    │       ↓ 是
    │  调用回调（进程不会自动退出）
    │  ⚠️ 但进程可能处于不一致状态！
    │       ↓ 否
    │  打印堆栈到 stderr
    │  调用 exit(1)
    ▼
```

**`uncaughtException` vs `unhandledRejection` 的本质区别**：

| 特征 | uncaughtException | unhandledRejection |
|------|-------------------|-------------------|
| 触发源 | 同步代码中未捕获的 `throw` | Promise 链中未处理的 `.catch()` |
| 进程状态 | 通常已不一致（中间状态变量、未完成的操作） | 通常可恢复（Promise 只是缺少处理函数） |
| Node.js 默认行为 | 打印堆栈 + `exit(1)` | Node.js v15+ 默认也 `exit(1)`，v14 仅警告 |
| 官方建议 | 记录日志后立即退出 | 可选择记录后继续运行 |

#### NanoClaw 使用场景

**全局错误兜底**（`src/logger.ts:76-83`）

```typescript
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);  // 带时间戳记录后退出
});

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled rejection');
  // 不退出！Promise 拒绝可能是非致命的
});
```

策略差异：
- `uncaughtException`：致命错误，进程状态可能已不一致，记录后立即退出
- `unhandledRejection`：可能是可恢复的错误，仅记录日志，不退出

---

### 1.6 process.kill(pid, signal)

```
process.kill(pid: number, signal?: string | number): boolean
```

#### Node.js 官方文档解释

`process.kill(pid[, signal])` 向指定进程发送信号。当 signal 为 0 时，仅检测进程是否存在（不实际发送信号），这是检查进程存活状态的惯用方法。不是所有信号都能被目标进程捕获（SIGKILL 和 SIGSTOP 不可捕获）。发送信号需要当前进程有相应的权限。

#### 操作系统层面的执行

```
process.kill(pid, signal)
    │
    │  调用 kill() 系统调用
    │  注意：kill() 的名字有误导性——它的作用是发送信号，不一定杀死进程
    │
    │  内核将信号投递到目标进程的信号队列
    │
    │  目标进程下次被调度时处理信号
    │
    │  返回 true（成功）
    │  或抛出 Error（进程不存在 / 无权限）
    ▼
```

#### NanoClaw 使用场景

**场景 1：进程存活检测**（`src/remote-control.ts:40`）

```typescript
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);  // 不发信号，仅检测
    return true;
  } catch {
    return false;          // 进程不存在或无权限
  }
}
```

用于在 NanoClaw 重启后检查之前的 Remote Control 进程是否仍在运行。

**场景 2：杀死整个进程组**（`src/remote-control.ts:183`）

```typescript
// 超时后清理
try {
  process.kill(-pid, 'SIGTERM');  // 负号 = 杀死进程组
} catch {
  try {
    process.kill(pid, 'SIGTERM');  // 回退：只杀主进程
  } catch {
    // already dead
  }
}
```

先尝试杀进程组（claude 可能 fork 了子进程），失败则回退到只杀主进程。

**场景 3：强制杀死容器进程**（`src/container-runner.ts:463`）

```typescript
// 优雅停止失败后
container.kill('SIGKILL');  // SIGKILL 不能被捕获，立即终止
```

**signal=0 的妙用**：`kill(pid, 0)` 不发送任何信号，仅检查进程是否存在。如果进程存在返回 `true`，不存在则抛出异常。这是一个进程存活检测的经典技巧。

**负 PID 的含义**：`kill(-pid, signal)` 向整个进程组发送信号。负号是 POSIX 规范中表示进程组 ID 的方式。

#### 进程关系图

```
进程组与会话：

  会话 (Session)
    │
    ├─ 进程组 1 (PGID 1000)
    │    └─ NanoClaw 主进程 (PID 1000, PGID 1000)
    │
    └─ 进程组 2 (PGID 1001)  ← detached: true 创建
         └─ claude remote-control (PID 1001, PGID 1001)
              └─ 子进程 (PID 1002, PGID 1001)

process.kill(-1001, 'SIGTERM')
  → 向 PGID 1001 的所有进程发送 SIGTERM
  → PID 1001 和 1002 都会收到
```

---

### 1.7 process.exit(code)

```
process.exit(code?: number): never
```

#### Node.js 官方文档解释

`process.exit([code])` 以指定的退出码终止 Node.js 进程。默认退出码为 0（成功）。调用此方法会强制退出进程，即使仍有异步操作未完成（如定时器、I/O 请求）。推荐使用 process.exitCode 设置退出码，让进程自然退出，而非直接调用 process.exit()。

#### 操作系统层面的执行过程

```
process.exit(0)
    │
    │  1. 触发 'exit' 事件（最后一次同步清理机会）
    │
    │  2. 调用 C 标准库的 exit(code)
    │     — 执行 atexit() 注册的清理函数
    │     — 刷新所有打开的 stdio 缓冲区
    │
    │  3. 调用内核的 _exit(code) 系统调用
    │     — 关闭所有打开的文件描述符（fd）
    │     — 释放进程占用的虚拟内存
    │     — 向父进程发送 SIGCHLD 信号
    │     — 退出码保存在内核进程表中
    │
    │  4. 内核调度另一个进程运行
    ▼
进程消失
```

#### NanoClaw 使用场景

```typescript
// src/index.ts:566 — 优雅关闭后正常退出
process.exit(0);

// src/logger.ts:78 — 未捕获异常后退出
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});
```

`process.exit()` 会**立即**终止进程。如果在 exit 之前有未完成的异步操作（如正在写入的数据库事务），它们会被丢弃。这就是为什么 NanoClaw 在 `shutdown()` 中先完成所有清理工作，最后才调用 `process.exit(0)`。

**退出码含义**：

| 退出码 | 含义 | NanoClaw 使用场景 |
|--------|------|-------------------|
| 0 | 正常退出 | 优雅关闭完成 |
| 1 | 一般错误 | 未捕获异常、启动失败 |

---

## 第二节：文件系统与 I/O

**虚拟文件系统（VFS）** 是操作系统内核中的一层抽象——无论底层是 SSD、U 盘还是网络存储，应用程序都用同一套 API（open/read/write/close）操作文件。

**inode** 是文件系统的核心数据结构，存储文件的元数据（权限、大小、时间戳、数据块位置）。文件名存储在目录项中，目录项将文件名映射到 inode 编号。`unlink()` 只是删除目录项（减少 inode 引用计数），当引用归零时才真正删除数据。

> **inode 的"硬链接"本质**：一个 inode 可以有多个目录项指向它（硬链接）。`ln original hardlink` 创建的硬链接与原文件共享同一个 inode。`unlink()` 只删除一个目录项，inode 的引用计数减 1，只有计数归零且没有进程持有 fd 时，数据块才会被释放。这就是为什么 NanoClaw 的 IPC 消息处理中，`unlinkSync` 删除消息文件后，如果容器进程还在读取该文件，读取不会失败——inode 仍然存活。

**文件描述符（fd）** 是进程访问文件的句柄。`open()` 返回一个非负整数（fd），之后所有操作通过这个数字完成。每个进程有独立的 fd 表，fd 0/1/2 固定为 stdin/stdout/stderr。

> **fd 的继承与关闭**：`fork()` 后子进程获得父进程 fd 表的副本。内核为每个打开的文件维护一个引用计数——`close()` 只是减少计数，只有计数归零时才真正关闭底层资源。这就是 NanoClaw 中父进程 `closeSync(fd)` 不影响子进程的原因：子进程有自己独立的引用计数副本。

**原子操作**：在 POSIX 系统上，`rename()` 系统调用是原子的——要么成功要么失败，不会出现"半个文件"。这是构建可靠文件操作的基础。

### 2.1 fs.writeFileSync + fs.renameSync — 原子写入模式

```
fs.writeFileSync(path: string, data: string | Buffer, options?): void
fs.renameSync(oldPath: string, newPath: string): void
```

#### Node.js 官方文档解释

`fs.writeFileSync(file, data[, options])` — 同步地将数据写入文件。如果文件已存在则覆盖。options 可指定编码（如 'utf-8'）、文件模式（mode）和标志（flag，默认 'w'）。如果 data 是 Buffer 则忽略编码选项。写入失败时抛出异常。

`fs.renameSync(oldPath, newPath)` — 同步地将文件从 oldPath 重命名/移动到 newPath。在 POSIX 系统上，如果 newPath 已存在则会被覆盖。在同一文件系统内，rename 是原子操作。跨文件系统的移动会抛出错误（需要手动复制+删除）。

#### 操作系统层面的执行过程

```
原子写入模式（两步写入）：

步骤 1：fs.writeFileSync(tempPath, data)

  Node.js 进程
    │  open(tempPath, O_WRONLY|O_CREAT) → fd
    │  write(fd, data) → 写入临时文件
    │  close(fd)
    │
    │  ⚠️ 此时不安全！进程崩溃会产生不完整的文件

步骤 2：fs.renameSync(tempPath, filepath)

  Node.js 进程
    │  rename(tempPath, filepath)
    │  — 内核原子操作：更新目录项的 inode 指针
    │  — 数据不需要移动，只是目录项更新
    │  — 要么成功（读者看到完整文件）要么失败（临时文件仍在）
    ▼
安全完成
```

为什么 `rename` 是原子的？因为它只修改目录项（一个磁盘块的写入），不涉及数据块的移动。POSIX 规范保证 `rename()` 在同一文件系统上是原子操作。

#### NanoClaw 使用场景

**场景 1：容器 IPC 原子写入**（`src/group-queue.ts:168-173`）

```typescript
const inputDir = path.join(DATA_DIR, 'ipc', state.groupFolder, 'input');
fs.mkdirSync(inputDir, { recursive: true });
const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`;
const filepath = path.join(inputDir, filename);
const tempPath = `${filepath}.tmp`;
fs.writeFileSync(tempPath, JSON.stringify({ type: 'message', text }));
fs.renameSync(tempPath, filepath);
```

**场景 2：容器端 MCP IPC**（`container/agent-runner/src/ipc-mcp-stdio.ts`）

```typescript
function writeIpcFile(dir: string, data: object): string {
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  const filepath = path.join(dir, filename);
  const tempPath = `${filepath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2));
  fs.renameSync(tempPath, filepath);
  return filename;
}
```

两步组合保证：读取方（宿主进程轮询 `.json` 文件）要么读到完整文件，要么读不到文件。`.tmp` 文件会被忽略。

#### 原子写入时序图

```
写入方（容器进程）              文件系统                    读取方（宿主进程）
    │                            │                            │
    │  writeFileSync(.tmp)       │                            │
    │──────────────────────────→│                            │
    │                            │  .tmp 文件存在             │
    │  renameSync(.tmp → .json)  │                            │
    │──────────────────────────→│                            │
    │                            │  .json 文件原子出现        │
    │                            │←──────────────────────────│
    │                            │  readdirSync → 发现 .json  │
    │                            │  readFileSync → 完整数据   │
    │                            │  unlinkSync → 删除         │
```

#### 关键系统调用 / 参数与 OS 原语对应

| 系统调用 | 作用 |
|----------|------|
| `open()` | 打开/创建文件，返回 fd |
| `write()` | 通过 fd 向文件写入数据 |
| `close()` | 关闭 fd |
| `rename()` | 原子性地重命名/移动文件 |

---

### 2.2 fs.readFileSync

```
fs.readFileSync(path: string, options?: BufferEncoding | Object): string | Buffer
```

#### Node.js 官方文档解释

`fs.readFileSync(path[, options])` — 同步读取整个文件内容并返回。如果指定 encoding 则返回字符串，否则返回 Buffer。options 可以是字符串（编码名）或对象。文件不存在时抛出 ENOENT 异常。

#### 操作系统层面的执行过程

```
fs.readFileSync('/path/to/file', 'utf-8')
    │
    │  1. open('/path/to/file', O_RDONLY) → fd
    │     — 内核查找路径：目录项 → inode → 检查权限
    │
    │  2. fstat(fd) → 获取文件大小
    │     — 如果文件较大，内核可能需要多次 read
    │
    │  3. read(fd, buffer, size) 循环读取
    │     — 内核将数据从页缓存（page cache）拷贝到用户空间 buffer
    │     — 如果页不在缓存中，触发缺页中断，从磁盘加载

> **页缓存（Page Cache）**：操作系统内核维护的一块内存区域，缓存最近读写过的磁盘数据。当你 `read()` 一个文件时，内核先在页缓存中查找——如果命中（cache hit），直接从内存拷贝，不访问磁盘；如果未命中（cache miss），触发**缺页中断**（page fault），内核从磁盘加载对应数据块到缓存，再拷贝给用户。这就是为什么"第二次读同一个文件比第一次快得多"——数据已经在内存中了。
    │
    │  4. close(fd)
    │
    │  5. 如果指定 encoding，将 Buffer 转为 string
    ▼
返回文件内容
```

#### NanoClaw 使用场景

**读取 IPC 消息**（`src/ipc.ts:76`）

```typescript
const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
```

**读取持久化状态**（`src/remote-control.ts:54`）

```typescript
data = fs.readFileSync(STATE_FILE, 'utf-8');
```

NanoClaw 大量使用同步文件操作（`*Sync`），因为许多操作在启动阶段或消息处理的同步路径中执行。Node.js 单线程模型下，同步操作会阻塞事件循环，但 NanoClaw 的设计是：启动阶段同步初始化，运行阶段通过文件轮询实现异步。

#### 关键系统调用 / 参数与 OS 原语对应

| 系统调用 | 作用 |
|----------|------|
| `open()` | 打开文件，返回 fd |
| `fstat()` | 获取文件元数据（大小等） |
| `read()` | 从 fd 读取数据到 buffer |
| `close()` | 关闭 fd |

---

### 2.3 fs.mkdirSync({ recursive })

```
fs.mkdirSync(path: string, options?: { recursive: boolean; mode?: number }): void
```

#### Node.js 官方文档解释

`fs.mkdirSync(path[, options])` — 同步创建目录。默认只创建最后一级目录。当 `recursive: true` 时，自动创建所有不存在的父目录（类似 mkdir -p）。目录已存在时，如果不设 recursive 会抛出 EEXIST 异常；设了 recursive 则静默忽略。

#### 操作系统层面的执行过程

```
fs.mkdirSync('/a/b/c/d', { recursive: true })

  当 recursive: false 时：
    mkdir('/a/b/c/d')
    → 如果 /a/b/c 不存在 → 抛出 ENOENT

  当 recursive: true 时（Node.js 内部逻辑）：
    stat('/a')   → 存在，跳过
    stat('/a/b') → 存在，跳过
    mkdir('/a/b/c')   → 创建
    mkdir('/a/b/c/d') → 创建

  每一级目录对应一次 mkdir() 系统调用
```

#### NanoClaw 使用场景

这是 NanoClaw 中使用频率最高的 API 之一，用于创建各种目录结构：

```typescript
// src/container-runner.ts:190-192 — per-group IPC 目录
fs.mkdirSync(path.join(groupIpcDir, 'messages'), { recursive: true });
fs.mkdirSync(path.join(groupIpcDir, 'tasks'), { recursive: true });
fs.mkdirSync(path.join(groupIpcDir, 'input'), { recursive: true });

// src/container-runner.ts:145 — per-group 会话目录
fs.mkdirSync(groupSessionsDir, { recursive: true });

// src/ipc.ts:38 — IPC 基目录
fs.mkdirSync(ipcBaseDir, { recursive: true });
```

`recursive: true` 的好处是幂等性——目录已存在时不报错，不存在时自动创建所有中间目录。这消除了"先检查是否存在再创建"的竞态条件（TOCTOU 问题）。

> **TOCTOU（Time-of-Check-to-Time-of-Use）竞态**：安全领域的经典问题。如果代码写成 `if (!fs.existsSync(dir)) { fs.mkdirSync(dir); }`，在 `existsSync` 返回 `false` 到 `mkdirSync` 执行之间，另一个进程可能已经创建了该目录（导致报错）或创建了同名的符号链接（导致安全漏洞）。`recursive: true` 是原子性的单次操作，将检查和创建合并，避免了这个时间窗口。

---

### 2.4 fs.readdirSync + fs.statSync

```
fs.readdirSync(path: string, options?): string[]
fs.statSync(path: string): fs.Stats
```

#### Node.js 官方文档解释

`fs.readdirSync(path[, options])` — 同步读取目录内容，返回文件名数组（非完整路径）。options 可指定编码、`withFileTypes: true`（返回 Dirent 对象数组，包含 name 和文件类型信息）。目录不存在时抛出异常。

`fs.statSync(path[, options])` — 同步获取文件/目录的元信息，返回 fs.Stats 对象。包含 size（字节数）、atime/mtime/ctime（访问/修改/状态变更时间）、mode（权限位）、isFile()/isDirectory() 等方法。通过符号链接会自动解析到目标文件。如需获取链接本身的元信息，使用 fs.lstatSync()。

#### 操作系统层面的执行过程

```
fs.readdirSync('/path')
    │
    │  1. opendir('/path') → dirp（目录流指针）
    │
    │  2. readdir(dirp) 循环调用
    │     — 每次返回一个目录项（文件名 + inode 编号）
    │     — 不返回 . 和 .. （Node.js 过滤）
    │
    │  3. closedir(dirp)
    │
    │  返回文件名数组 ['file1.json', 'file2.json', 'subdir']

fs.statSync('/path/file1.json')
    │
    │  1. stat('/path/file1.json')
    │     — 内核通过路径找到 inode
    │     — 读取 inode 中的元数据
    │
    │  返回 { isFile: true, size: 1024, mtime: ..., ... }
```

#### NanoClaw 使用场景

**扫描 IPC 消息目录**（`src/ipc.ts:44-46`）

```typescript
groupFolders = fs.readdirSync(ipcBaseDir).filter((f) => {
  const stat = fs.statSync(path.join(ipcBaseDir, f));
  return stat.isDirectory() && f !== 'errors';
});
```

先用 `readdirSync` 列出所有条目，再用 `statSync` 过滤出目录。这是一个典型的"目录扫描 + 类型检查"模式。

**扫描 skills 目录**（`src/container-runner.ts:174`）

```typescript
for (const skillDir of fs.readdirSync(skillsSrc)) {
  const srcDir = path.join(skillsSrc, skillDir);
  if (!fs.statSync(srcDir).isDirectory()) continue;
  // ... 复制 skill 目录
}
```

---

### 2.5 fs.unlinkSync

```
fs.unlinkSync(path: string): void
```

#### Node.js 官方文档解释

`fs.unlinkSync(path)` — 同步删除文件（解除文件名到 inode 的链接）。如果文件是最后一个硬链接，则释放磁盘空间。不能删除目录（需要用 fs.rmdirSync）。文件不存在时抛出 ENOENT 异常。

#### 操作系统层面

`unlink()` 的名字有误导性——它不是"删除文件"，而是"解除目录项与 inode 的链接"。效果是：文件的目录项被移除，但如果进程仍然打开着这个文件（持有 fd），文件数据不会被删除，直到所有 fd 关闭且 inode 引用计数归零。

> **"删了但还在"的实际例子**：当你 `rm` 一个正在被写入的日志文件时，`df` 显示磁盘空间并没有释放——因为写入进程仍持有 fd，inode 的引用计数 > 0。只有当写入进程关闭 fd（或被杀死），空间才会真正释放。这也是为什么 NanoClaw 的 IPC 设计中，读取方先 `readFileSync` 再 `unlinkSync`——即使 unlink 后文件数据仍安全地在内存中。

```
unlink('/path/to/file')
    │
    │  1. 内核找到文件名对应的 inode
    │
    │  2. 删除目录项（文件名 → inode 的映射）
    │
    │  3. inode 引用计数 -1
    │     如果引用计数 = 0 且无打开的 fd → 释放数据块
    │     如果仍有 fd 打开 → 数据保留（直到 fd 关闭）
    ▼
```

#### NanoClaw 使用场景

**消费后删除消息文件**（`src/ipc.ts:96`）

```typescript
const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
// ... 处理消息 ...
fs.unlinkSync(filePath);  // 处理完毕，删除
```

IPC 消息的生命周期：写入方创建 `.json` 文件 → 读取方扫描并读取 → 处理完毕后 `unlinkSync` 删除。这就是"文件即消息队列"的消费模式。

---

### 2.6 fs.existsSync

```
fs.existsSync(path: string): boolean
```

#### Node.js 官方文档解释

`fs.existsSync(path)` — 同步检查文件或目录是否存在，返回布尔值。不推荐在 fs.open()、fs.readFile() 或 fs.writeFile() 之前使用此函数做存在性检查（存在 TOCTOU 竞争条件），建议直接操作并在 catch 中处理错误。但用于简单的存在性检查场景仍然常用。

#### 操作系统层面

底层调用 `access()` 系统调用（Windows 上为 `GetFileAttributesW()`），检查文件是否存在且当前用户有权限访问。与其他 `fs.*Sync` 方法不同，`existsSync` 不会抛出异常——文件不存在时返回 `false`。

> **`access()` vs `stat()`**：`access()` 使用调用进程的**真实 UID/GID** 检查权限，而 `stat()` 返回文件的元数据但不检查访问权限。Node.js 用 `access()` 实现 `existsSync` 因为它更轻量——不需要填充完整的 stat 结构体。注意：`access()` 存在 TOCTOU 风险（检查后、使用前文件可能被删除），不应用于安全决策，应直接尝试操作并处理错误。

```
fs.existsSync('/path/to/file')
    │
    │  access('/path/to/file', F_OK)
    │  — F_OK 仅检查文件是否存在
    │  — 返回 0（存在）或 -1（不存在）
    │
    │  存在 → true
    │  不存在 / 无权限 → false
    ▼
```

#### NanoClaw 使用场景

全项目大量使用，主要在初始化和条件分支中：

```typescript
// src/container-runner.ts:84 — 检查 .env 文件
if (fs.existsSync(envFile)) {
  // 用 /dev/null 遮蔽 .env，防止容器读取密钥
  mounts.push({ hostPath: '/dev/null', containerPath: '/workspace/project/.env', readonly: true });
}

// src/ipc.ts:69 — 检查消息目录
if (fs.existsSync(messagesDir)) {
  const messageFiles = fs.readdirSync(messagesDir).filter(...);
}
```

---

### 2.7 fs.openSync / fs.closeSync — 文件描述符操作

```
fs.openSync(path: string, flags: string, mode?: number): number  // 返回 fd
fs.closeSync(fd: number): void
```

#### Node.js 官方文档解释

`fs.openSync(path[, flags][, mode])` — 同步打开文件并返回文件描述符（fd，非负整数）。flags 指定打开模式：'r'（只读）、'w'（写入，截断）、'a'（追加）等。mode 指定文件权限（八进制，默认 0o666）。返回的 fd 可用于 fs.readSync、fs.writeSync、fs.closeSync 等底层操作。

`fs.closeSync(fd)` — 同步关闭文件描述符。关闭后该 fd 不再有效，重复关闭会抛出 EBADF 异常。进程退出时所有打开的 fd 会自动关闭，但显式关闭是良好实践，可以及时释放系统资源。

#### 操作系统层面的执行过程

```
fs.openSync('/path/to/file', 'w')
    │
    │  open('/path/to/file', O_WRONLY|O_CREAT|O_TRUNC, 0666)
    │  — 内核分配一个新的文件描述符（最小可用数字）
    │  — 创建 fd 表条目：fd → 文件对象（inode、偏移量、打开模式）
    │
    │  返回 fd（如 3）
    ▼

进程的文件描述符表：

  ┌──────┬───────────────────────────────┐
  │ fd 0 │ stdin（标准输入）              │
  │ fd 1 │ stdout（标准输出）             │
  │ fd 2 │ stderr（标准错误）             │
  │ fd 3 │ /path/to/file（新打开的文件）  │  ← openSync 返回
  └──────┴───────────────────────────────┘
```

#### NanoClaw 使用场景

**fd 继承给 detached 子进程**（`src/remote-control.ts:107-131`）

```typescript
// 父进程打开文件，获得 fd
const stdoutFd = fs.openSync(STDOUT_FILE, 'w');  // 例如 fd=3
const stderrFd = fs.openSync(STDERR_FILE, 'w');  // 例如 fd=4

// spawn 时将子进程的 fd 1/2 指向这些文件
proc = spawn('claude', [...], {
  stdio: ['pipe', stdoutFd, stderrFd],  // fd 0=pipe, fd 1=file, fd 2=file
  detached: true,
});

// 子进程通过 fork 继承了 fd 副本（内核增加引用计数）
// 父进程关闭自己的 fd（不影响子进程）
fs.closeSync(stdoutFd);
fs.closeSync(stderrFd);
```

#### fd 继承关系图

```
fork() 之前：

  父进程 fd 表
  ┌──────┬───────────────────┐
  │ fd 0 │ stdin             │
  │ fd 1 │ stdout            │
  │ fd 2 │ stderr            │
  │ fd 3 │ stdout.log (文件) │
  │ fd 4 │ stderr.log (文件) │
  └──────┴───────────────────┘

fork() 之后：

  父进程 fd 表                    子进程 fd 表
  ┌──────┬───────────────────┐   ┌──────┬───────────────────┐
  │ fd 0 │ stdin             │   │ fd 0 │ stdin (副本)      │
  │ fd 1 │ stdout            │   │ fd 1 │ stdout (副本)     │
  │ fd 2 │ stderr            │   │ fd 2 │ stderr (副本)     │
  │ fd 3 │ stdout.log        │   │ fd 3 │ stdout.log (副本) │
  │ fd 4 │ stderr.log        │   │ fd 4 │ stderr.log (副本) │
  └──────┴───────────────────┘   └──────┴───────────────────┘
         │                              │
         │  各自独立                    │  spawn 后 dup2()
         │                              │  fd 0 → pipe 读端
         │  closeSync(3, 4)             │  fd 1 → fd 3 (stdout.log)
         │  不影响子进程                │  fd 2 → fd 4 (stderr.log)
         ▼                              ▼
```

为什么重定向到文件而不是 pipe？注释说得很清楚：如果用 pipe 连接父进程，父进程重启时 pipe 会被销毁，子进程写入已关闭的 pipe 会触发 SIGPIPE 信号导致崩溃。重定向到文件后，子进程完全独立于父进程。

---

### 2.8 fs.realpathSync — 符号链接解析

```
fs.realpathSync(path: string, options?): string
```

#### Node.js 官方文档解释

`fs.realpathSync(path[, options])` — 同步解析路径中的符号链接和 `.`/`..` 引用，返回解析后的绝对路径。类似 shell 的 realpath 命令。如果路径中的任何部分不存在（无法解析），会抛出 ENOENT 异常。options 可指定编码。

#### 操作系统层面

`realpathSync` 解析路径中的所有符号链接，返回规范化的绝对路径。底层通过循环调用 `readlink()` 实现：

```
fs.realpathSync('/home/user/symlink/../file')
    │
    │  1. 解析 /home → 不是符号链接
    │  2. 解析 /home/user → 不是符号链接
    │  3. 解析 /home/user/symlink → 是符号链接！
    │     readlink() → /actual/path
    │  4. 替换为 /actual/path/../file
    │  5. 规范化 → /actual/file
    │
    │  返回 '/actual/file'
    ▼
```

#### NanoClaw 使用场景

**路径遍历防御**（`src/mount-security.ts:134-139`）

```typescript
function getRealPath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}
```

在 `findAllowedRoot()` 中用于确保攻击者无法通过符号链接逃逸到允许范围之外：

```typescript
const realPath = getRealPath(expandedPath);    // 解析真实路径
const realRoot = getRealPath(expandedRoot);    // 解析允许根目录的真实路径
const relative = path.relative(realRoot, realPath);
if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
  return root;  // realPath 确实在 realRoot 之下
}
```

如果不做 `realpathSync`，攻击者可以创建一个指向 `/etc` 的符号链接，绕过路径检查。

---

### 2.9 path.resolve / path.join / path.relative

```
path.resolve(...paths: string[]): string
path.join(...paths: string[]): string
path.relative(from: string, to: string): string
```

#### Node.js 官方文档解释

`path.resolve([...paths])` — 将路径或路径片段解析为绝对路径。从右到左处理每个参数，直到构造出绝对路径。如果不传参数，返回当前工作目录的绝对路径。始终返回以 `/` 开头的路径（Unix）或盘符开头的路径（Windows）。不验证路径是否实际存在。

`path.join([...paths])` — 使用平台特定的分隔符连接所有路径片段，并规范化结果路径（处理 `.` 和 `..`）。路径片段不要求是绝对路径。结果不一定是绝对路径（取决于输入）。主要用于拼接用户提供的路径部分。

`path.relative(from, to)` — 返回从 from 到 to 的相对路径。如果两个路径在同一个根目录下，结果可能以 `..` 开头。常用于检查一个路径是否在另一个路径的子目录下。

#### 操作系统层面

这三个函数是**纯字符串操作**，不涉及任何系统调用。它们在用户空间完成路径拼接和规范化。

| 函数 | 行为 | 示例 |
|------|------|------|
| `path.join('a', 'b', 'c')` | 拼接路径 | `'a/b/c'` |
| `path.resolve('a', 'b')` | 拼接并转为绝对路径 | `'/cwd/a/b'` |
| `path.relative('/a/b', '/a/c')` | 计算相对路径 | `'../c'` |

#### NanoClaw 使用场景

**路径安全检查**（`src/mount-security.ts:171-187`）

```typescript
function findAllowedRoot(realPath: string, allowedRoots: AllowedRoot[]): AllowedRoot | null {
  for (const root of allowedRoots) {
    const expandedRoot = expandPath(root.path);
    const realRoot = getRealPath(expandedRoot);
    if (realRoot === null) continue;
    // 关键检查：path.relative 判断 realPath 是否在 realRoot 之下
    const relative = path.relative(realRoot, realPath);
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
      return root;
    }
  }
  return null;
}
```

判断逻辑：`path.relative(A, B)` 如果 B 在 A 之下，返回不以 `..` 开头的相对路径（如 `subdir/file`）。如果 B 在 A 之外，返回以 `..` 开头的路径（如 `../../etc/passwd`）。

**路径遍历防御多层检查流程**：

```
用户输入的挂载路径
    │
    ├─ 第 1 层：isValidContainerPath()
    │   禁止 .. / 绝对路径 / 空路径 / 冒号
    │
    ├─ 第 2 层：expandPath()
    │   将 ~/ 展开为真实 home 目录
    │   调用 path.resolve() 规范化
    │
    ├─ 第 3 层：getRealPath() → fs.realpathSync()
    │   解析所有符号链接
    │
    ├─ 第 4 层：findAllowedRoot() → path.relative()
    │   检查真实路径是否在白名单目录下
    │
    └─ 第 5 层：matchesBlockedPattern()
        扫描路径组件，拦截 .ssh/.env/credentials 等
```

---

## 第三节：网络与流

操作系统的网络管理像一套分层的快递系统（**TCP/IP 四层模型**）：

- **应用层**（HTTP）：定义"数据是什么"
- **传输层**（TCP）：保证数据不丢不乱，通过 segment 逐个传输
- **网络层**（IP）：决定数据走哪条路到达目标
- **链路层**（网卡驱动）：物理传输

**Socket** 是操作系统对网络连接的统一抽象。创建 Socket 时，内核分配一个文件描述符，之后所有网络操作都通过这个 fd 完成——和操作文件一样。

TCP 建立连接需要**三次握手**（SYN → SYN+ACK → ACK），断开时**四次挥手**。TCP 不是一次性发完所有数据，而是切成小块（segment）逐个传输，接收端按序拼回——这就是**流式传输**。

> **Buffer**：Node.js 中的 Buffer 是 V8 堆外的一块固定大小内存，用于处理二进制数据。底层对应 C 的 `malloc()` 分配。与 JS 的 `string` 不同，Buffer 存储原始字节，不做编码转换。`Buffer.alloc(1024)` 分配 1KB 内存并清零，`Buffer.from('hello')` 将字符串编码为字节序列。在 I/O 操作中，数据总是以 Buffer 形式在内核和用户空间之间传递。

### 3.1 createServer()

```
createServer(requestListener?: (req, res) => void): Server
server.listen(port: number, host: string, callback?: () => void): Server
```

#### Node.js 官方文档解释

`http.createServer([options][, requestListener])` 创建一个 HTTP 服务器实例。requestListener 是一个自动添加到 'request' 事件的函数，接收两个参数：IncomingMessage（请求对象，包含 URL、headers、method 等）和 ServerResponse（响应对象，用于设置状态码、headers 和发送响应体）。返回 http.Server 实例，需要调用 `server.listen()` 开始监听。

#### 操作系统层面的执行过程

```
createServer(callback)
    │
    │  1. socket(AF_INET, SOCK_STREAM, 0) → fd
    │     — 创建 TCP Socket，获得 fd
    │
    │  2. setsockopt(fd, SO_REUSEADDR) → 允许端口复用
    │
    │  3. bind(fd, {port, host}) → 绑定地址
    │     — 将 Socket 关联到指定 IP 和端口
    │
    │  4. listen(fd, backlog) → 开始监听
    │     — 内核创建连接等待队列（backlog 大小）

> **SO_REUSEADDR**：TCP 连接关闭后，端口会进入 TIME_WAIT 状态（持续约 60 秒），期间该端口不可被其他进程绑定。`SO_REUSEADDR` 告诉内核"允许绑定处于 TIME_WAIT 状态的端口"，这对服务器重启至关重要——否则进程崩溃重启后可能要等一分钟才能重新监听端口。

> **backlog**：`listen()` 的第二个参数，指定内核连接等待队列的最大长度。当客户端发起 TCP 三次握手完成但应用还没调用 `accept()` 时，连接暂存在这个队列中。如果队列满了，新连接会被内核静默丢弃（客户端会超时重试）。Node.js 默认 backlog 为 511（`server.listen()` 源码中的常量）。
    │
    │  5. 事件循环中：
    │     accept() → 新连接到达时返回新的 fd
    │     每个连接获得独立的 fd
    │
    ▼
回调函数处理请求
```

#### NanoClaw 使用场景

**Credential Proxy 反向代理**（`src/credential-proxy.ts:48-122`）

```typescript
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    // ... 注入凭证，构造 headers ...

    const upstream = makeRequest({...}, (upRes) => {
      res.writeHead(upRes.statusCode!, upRes.headers);
      upRes.pipe(res);  // 零拷贝转发
    });
    upstream.write(body);
    upstream.end();
  });
});
server.listen(port, host, () => {
  logger.info({ port, host, authMode }, 'Credential proxy started');
});
```

Credential Proxy 的工作流：容器发送 API 请求 → Proxy 拦截 → 注入真实凭证 → 转发给上游 API → 响应流式传回容器。容器永远看不到真实的 API 密钥。

#### 进程关系图

```
容器进程                         NanoClaw 主进程                      Anthropic API
    │                                │                                    │
    │  HTTP 请求                      │                                    │
    │  (placeholder API key)          │                                    │
    │──────────────────────────────→│                                    │
    │                                │  HTTP 请求                          │
    │                                │  (真实 API key)                     │
    │                                │───────────────────────────────────→│
    │                                │                                    │
    │                                │  HTTP 响应（流式）                   │
    │                                │←───────────────────────────────────│
    │  HTTP 响应（流式）              │                                    │
    │←──────────────────────────────│                                    │
    │                                │                                    │
    │  :port (内部端口)              │  createServer() 监听                │
```

#### 关键系统调用 / 参数与 OS 原语对应

| 系统调用 | 作用 |
|----------|------|
| `socket()` | 创建 Socket，返回 fd |
| `bind()` | 绑定到指定 IP 和端口 |
| `listen()` | 开始监听，设置连接队列 |
| `accept()` | 接受新连接，返回新的 fd |
| `recv()` | 从 Socket 读取数据 |
| `send()` | 向 Socket 写入数据 |

---

### 3.2 req.on('data') + Buffer.concat()

```
req.on('data', (chunk: Buffer) => void): void
req.on('end', () => void): void
Buffer.concat(list: Buffer[], totalLength?: number): Buffer
```

#### Node.js 官方文档解释

`request.on('data', callback)` 当请求体数据块到达时触发 'data' 事件。callback 接收一个 Buffer 参数（chunk）。HTTP 请求体以流的方式传输，'data' 事件可能触发多次（取决于数据大小和内部缓冲策略）。所有数据接收完毕后触发 'end' 事件。如果未注册 'data' 监听器，请求体将被丢弃。

`Buffer.concat(list[, totalLength])` 将 Buffer 数组合并为一个新的 Buffer。list 必须是 Buffer 或 Uint8Array 数组。totalLength 可选，如果提供则用作预分配大小（提高性能），不提供则自动计算。返回的新 Buffer 包含所有输入 Buffer 的数据按顺序拼接。如果 list 为空，返回一个零长度的 Buffer。

#### 操作系统层面的执行过程

```
TCP 流式到达与 Node.js Stream 的映射：

  TCP 层面：
    segment 1 到达 → 内核放入 Socket 接收缓冲区
    segment 2 到达 → 追加到缓冲区
    segment 3 到达 → ...
    （TCP 保证顺序，但到达时间不确定）

  Node.js 层面：
    事件循环检测到 Socket fd 有数据可读
         │
         │  从 Socket 缓冲区 read() 一个 chunk
         │  触发 'data' 事件，传入 chunk (Buffer)
         │
         │  用户代码：chunks.push(chunk)
         │  → V8 在堆上分配新的 Buffer 对象
         │  → Buffer 底层对应 malloc 的内存块
         │
         │  TCP 连接关闭（FIN）
         │  触发 'end' 事件
         │
         │  用户代码：Buffer.concat(chunks)
         │  → malloc(总大小) 分配连续内存
         │  → memcpy 每个 chunk 到新内存
         │  → 返回合并后的 Buffer
         ▼
```

#### NanoClaw 使用场景

**收集请求体**（`src/credential-proxy.ts:50-53`）

```typescript
const chunks: Buffer[] = [];
req.on('data', (c) => chunks.push(c));
req.on('end', () => {
  const body = Buffer.concat(chunks);
  // ... 使用 body 转发请求
});
```

每个 chunk 到达时，V8 在堆上分配一块新的 Buffer（对应 `malloc`）。`Buffer.concat()` 执行一次内存重分配——在堆上开辟一块新的大内存，将所有 chunk 拷贝过去。旧的 chunk 在没有其他引用后由 GC 回收。

---

### 3.3 readable.pipe(writable)

```
readable.pipe(writable: WritableStream, options?): WritableStream
```

#### Node.js 官方文档解释

`readable.pipe(destination[, options])` 将可读流的输出通过管道连接到可写流。数据自动从 source 流向 destination，无需手动管理 'data' 事件和写入。options 支持 `end: true`（默认，当 source 结束时自动调用 destination.end()）。返回 destination 流，支持链式调用。管道会自动管理背压（backpressure），当 destination 写入速度跟不上时会暂停 source。

#### 操作系统层面的执行过程

```
upRes.pipe(res) 的数据流：

  上游 API 响应数据
      │
      │  到达内核网络缓冲区（Socket fd A 的接收缓冲区）
      │
      │  Node.js 事件循环检测到 fd A 可读
      │  read(fd_A, buffer) → 读取一个 chunk
      │
      │  ┌──────────────────────────────────────────────┐
      │  │  pipe() 内部逻辑（背压控制）：                │
      │  │                                              │
      │  │  chunk → writable.write(chunk)               │
      │  │  → write(fd_B, chunk) 写入客户端 Socket      │
      │  │                                              │
      │  │  如果 fd_B 的发送缓冲区满了（背压）          │
      │  │  → 暂停读取 fd_A（不再 read）                │
      │  │  → 等 fd_B 缓冲区可写时恢复                  │
      │  └──────────────────────────────────────────────┘
      │
      │  数据不经过用户空间的大 buffer
      │  每个 chunk 直接从 fd_A 读到 fd_B
      ▼
客户端收到响应
```

**pipe() vs 手动收集的对比**：

| 特征 | pipe() | 手动收集 |
|------|--------|----------|
| 内存占用 | O(chunk)，常数 | O(总数据量) |
| 背压控制 | 自动 | 需手动实现 |
| 代码量 | 一行 | 多行 |
| 适用场景 | 转发/流式 | 需要完整数据时 |

#### NanoClaw 使用场景

**零拷贝响应转发**（`src/credential-proxy.ts:99`）

```typescript
res.writeHead(upRes.statusCode!, upRes.headers);
upRes.pipe(res);
```

上游 API 的响应数据从内核 Socket 缓冲区直接"管道"到客户端 Socket 缓冲区。如果不用 pipe，就需要手动收集所有 chunk 再 `res.end()`，那就会在内存中保存整个响应体。

---

### 3.4 spawn() stdio 选项对比

三种 stdio 模式的完整对比，结合 NanoClaw 两个使用场景：

#### Node.js 官方文档解释

spawn() 的 options.stdio 配置子进程的标准 I/O。接受字符串或数组：字符串 'pipe'/'inherit'/'ignore' 应用于所有三个 stdio；数组则分别配置 stdin(0)、stdout(1)、stderr(2)。数组元素可以是字符串（'pipe' 创建管道、'inherit' 继承父进程、'ignore' 丢弃）、fd 数字（直接使用已打开的文件描述符）、null/undefined（默认为 'pipe'）、或 Stream/IPC 对象。

#### pipe 模式

```
// src/container-runner.ts:350 — Docker 容器
spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] });

  Node.js 进程                     子进程 (docker)
  ┌──────────────────┐             ┌──────────────────┐
  │ fd 0 → stdin     │ ← pipe ←   │ fd 0 → pipe 读端 │
  │ fd 1 → stdout    │ → pipe →   │ fd 1 → pipe 写端 │
  │ fd 2 → stderr    │ → pipe →   │ fd 2 → pipe 写端 │
  └──────────────────┘             └──────────────────┘

  每条 pipe 调用一次 pipe() 系统调用
  父子进程通过管道通信，数据缓存在内核中
```

#### fd 模式

```
// src/remote-control.ts:112 — detached 进程
const stdoutFd = fs.openSync(STDOUT_FILE, 'w');
spawn('claude', args, { stdio: ['pipe', stdoutFd, stderrFd], detached: true });

  Node.js 进程                     子进程 (claude)
  ┌──────────────────┐             ┌──────────────────┐
  │ fd 3 → stdout.log│             │ fd 0 → pipe 读端 │
  │ fd 4 → stderr.log│             │ fd 1 → fd 3 副本 │→ stdout.log
  │ (之后 closeSync)  │             │ fd 2 → fd 4 副本 │→ stderr.log
  └──────────────────┘             └──────────────────┘

  子进程直接写文件，不经过管道
  父进程关闭 fd 后不影响子进程
```

#### inherit 模式

```
// 假设 spawn('echo', ['hello'], { stdio: 'inherit' })
  Node.js 进程                     子进程 (echo)
  ┌──────────────────┐             ┌──────────────────┐
  │ fd 1 → /dev/tty  │             │ fd 1 → /dev/tty  │（同一个）
  └──────────────────┘             └──────────────────┘

  子进程和父进程共享同一个终端设备
  输出直接显示在终端，Node.js 无法捕获
```

---

## 第四节：平台抽象与设备

Linux 内核提供两把关键武器实现容器隔离：

- **cgroup（Control Group）**：限制进程组的 CPU、内存、磁盘 IO 资源。比如"这个容器最多用 512MB 内存"。Docker 通过 cgroup 限制容器的资源使用，防止单个容器耗尽宿主机资源。
- **namespace**：隔离进程组的系统视图。PID namespace 让容器看不到宿主进程，Network namespace 给容器独立网络栈，Mount namespace 给容器独立文件系统。Docker 通过 namespace 让每个容器以为自己是系统上唯一的进程。

> **cgroup vs namespace 的区别**：cgroup 管的是"能用多少"（资源限制），namespace 管的是"能看到什么"（视图隔离）。两者是正交的——一个容器可以只使用 cgroup 不使用 namespace（限制资源但共享视图），反之亦然。

**容器**就是 cgroup + namespace 的组合——不是虚拟机，没有模拟硬件、没有独立内核，而是通过内核原生机制实现轻量级隔离。容器的启动本质上是一组 `clone()` 系统调用（带 CLONE_NEWPID | CLONE_NEWNET | CLONE_NEWNS 等标志），加上 cgroup 配置写入（`/sys/fs/cgroup/` 虚拟文件系统）。

Docker 是最流行的容器运行时，它通过 `/var/run/docker.sock`（Unix Socket）与 Docker 守护进程通信。NanoClaw 通过 `execSync('docker ...')` 间接调用 Docker CLI，Docker CLI 再通过 Socket 与守护进程通信。

### 4.1 os.platform()

```
os.platform(): string
```

#### Node.js 官方文档解释

`os.platform()` 返回标识操作系统平台的字符串。可能值包括 `'darwin'`（macOS）、`'linux'`、`'win32'`（Windows，包括 64 位）、`'freebsd'`、`'openbsd'`、`'aix'`、`'sunos'`。该返回值等同于 `process.platform`。注意 `'win32'` 始终用于 Windows，无论底层架构是 32 位还是 64 位。

#### NanoClaw 使用场景

**平台检测决定网络配置**（`src/container-runtime.ts:27-41`）

```typescript
function detectProxyBindHost(): string {
  if (os.platform() === 'darwin') return '127.0.0.1';

  // WSL 使用 Docker Desktop（同 macOS VM 路由）
  if (fs.existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) return '127.0.0.1';

  // 裸机 Linux：绑定到 docker0 网桥 IP
  const ifaces = os.networkInterfaces();
  const docker0 = ifaces['docker0'];
  if (docker0) {
    const ipv4 = docker0.find((a) => a.family === 'IPv4');
    if (ipv4) return ipv4.address;
  }
  return '0.0.0.0';
}
```

为什么需要区分平台？Docker Desktop 在 macOS 上运行于虚拟机中，`host.docker.internal` 自动解析到宿主机，所以只需绑定 `127.0.0.1`。裸机 Linux 上 Docker 直接用宿主内核，需要绑定 docker0 网桥 IP 让容器能访问宿主服务。

#### 操作系统层面

底层调用 `uname()` 系统调用（POSIX）或 `GetVersionExW()`（Windows），返回内核类型标识。等价于 `process.platform`——两者返回完全相同的值，区别是 `os.platform()` 是函数调用，`process.platform` 是启动时缓存的属性值（开销更低）。

| 返回值 | 系统 |
|--------|------|
| `'darwin'` | macOS（Darwin 内核） |
| `'linux'` | Linux |
| `'win32'` | Windows（包括 64 位 — 历史命名） |
| `'freebsd'` | FreeBSD |
| `'aix'` | IBM AIX |

> **为什么 64 位 Windows 也返回 `'win32'`？** 这是 Windows API 的历史遗留。Windows NT 内核从 3.1 版本开始使用 Win32 子系统名称，后续 64 位版本（Win64）仍沿用 Win32 子系统作为兼容层，因此 Node.js 统一返回 `'win32'`。用 `os.arch()` 区分 32/64 位（返回 `'x64'` 或 `'ia32'`）。

---

### 4.2 os.networkInterfaces()

```
os.networkInterfaces(): { [name: string]: NetworkInterfaceInfo[] }
```

#### Node.js 官方文档解释

`os.networkInterfaces()` 返回一个对象，键为网络接口名称（如 `'lo0'`、`'eth0'`、`'en0'`），值为该接口的地址信息数组。每个地址对象包含 `address`（IP 地址）、`netmask`（子网掩码）、`family`（`'IPv4'` 或 `'IPv6'`）、`mac`（MAC 地址）、`internal`（是否为回环接口）、`cidr`（CIDR 表示法）。仅返回已启用的接口。

#### NanoClaw 使用场景

**检测 docker0 网桥 IP**（`src/container-runtime.ts:34-39`）

```typescript
const ifaces = os.networkInterfaces();
const docker0 = ifaces['docker0'];
if (docker0) {
  const ipv4 = docker0.find((a) => a.family === 'IPv4');
  if (ipv4) return ipv4.address;  // 例如 '172.17.0.1'
}
```

#### 操作系统层面

底层调用 `getifaddrs()`（Linux/macOS）或 `GetAdaptersAddresses()`（Windows），返回所有网络接口信息。包括物理网卡（eth0、wlan0）和虚拟接口（docker0、lo）。

```
os.networkInterfaces() 返回值示例：

{
  lo: [ { address: '127.0.0.1', family: 'IPv4', internal: true } ],
  eth0: [ { address: '192.168.1.100', family: 'IPv4', internal: false } ],
  docker0: [ { address: '172.17.0.1', family: 'IPv4', internal: false } ]
}
```

#### Docker 网络架构图

```
  宿主机
  ┌──────────────────────────────────────────────┐
  │                                              │
  │  docker0 网桥 (172.17.0.1)                   │
  │  ┌─────────┐  ┌─────────┐  ┌─────────┐     │
  │  │ vethXXX │  │ vethYYY │  │ vethZZZ │     │
  │  └────┬────┘  └────┬────┘  └────┬────┘     │
  └───────┼────────────┼────────────┼───────────┘
          │            │            │
  ┌───────┼────────────┼────────────┼───────────┐
  │       │            │            │           │
  │  ┌────┴────┐  ┌────┴────┐  ┌────┴────┐     │
  │  │ 容器 1  │  │ 容器 2  │  │ 容器 3  │     │
  │  │eth0     │  │eth0     │  │eth0     │     │
  │  │172.17.0.2│  │172.17.0.3│  │172.17.0.4│  │
  │  └─────────┘  └─────────┘  └─────────┘     │
  │         (Network Namespace 隔离)             │
  └──────────────────────────────────────────────┘

  每个容器有独立的 Network Namespace（IP、路由表、防火墙）
  通过 veth pair（虚拟网线）连接到 docker0 网桥
  宿主机通过 docker0 IP (172.17.0.1) 与容器通信

> **veth pair（虚拟以太网设备对）**：Linux 内核提供的一种虚拟网络设备，总是成对出现——像一根虚拟网线，一端连着容器（容器内看到的是 eth0），另一端连着宿主机的 docker0 网桥。从一端写入的数据会从另一端读出。Docker 为每个容器创建一对 veth：容器内叫 `eth0`，宿主机端叫 `vethXXX`（随机命名）。
```

---

### 4.3 os.homedir()

```
os.homedir(): string
```

#### Node.js 官方文档解释

`os.homedir()` 返回当前用户的主目录路径。在 Unix 上通过环境变量 `$HOME` 获取，在 Windows 上通过用户配置获取。如果 `$HOME` 未设置，会尝试其他方式（如 `getpwuid`）。返回的是绝对路径字符串。

#### NanoClaw 使用场景

**路径展开**（`src/mount-security.ts:120`）

```typescript
function expandPath(p: string): string {
  const homeDir = process.env.HOME || os.homedir();
  if (p.startsWith('~/')) {
    return path.join(homeDir, p.slice(2));
  }
  if (p === '~') {
    return homeDir;
  }
  return path.resolve(p);
}
```

将挂载白名单中的 `~/projects` 展开为 `/home/user/projects`，确保路径比较在相同的绝对路径空间中进行。

#### 操作系统层面

返回当前用户的主目录路径。底层解析逻辑因平台而异：

**Linux/macOS 优先级**：环境变量 `HOME` > `/etc/passwd` 中当前用户的条目（通过 `getpwuid(getuid())->pw_dir` 读取）。

**Windows 优先级**：环境变量 `USERPROFILE` > `HOMEDRIVE` + `HOMEPATH` 组合 > Shell API `SHGetFolderPath()`。

```
Linux/macOS:
  process.env.HOME → '/home/user'
  或 getpwuid(getuid())->pw_dir → '/home/user'

Windows:
  process.env.USERPROFILE → 'C:\Users\user'
  或 process.env.HOMEDRIVE + process.env.HOMEPATH → 'C:' + '\Users\user'
```

> **`/etc/passwd` 是什么？** Linux 系统的用户账户数据库，每行一个用户，格式为 `username:x:uid:gid:gecos:home_dir:shell`。`getpwuid()` 是 POSIX C 库函数，通过 UID 查找用户信息。当 `HOME` 环境变量未设置时（罕见），Node.js 通过这个函数获取主目录。

---

## 第五节：环境与进程元信息

### 5.1 process.env

```
process.env: { [key: string]: string | undefined }
```

#### Node.js 官方文档解释

`process.env` 返回包含用户环境的对象，键为环境变量名，值为对应的字符串值。赋值可以修改当前进程的环境变量（如 `process.env.NODE_ENV = 'production'`），但修改不会影响已创建的子进程，需要通过 `spawn`/`exec` 的 `env` 选项传递。注意：环境变量值始终是字符串类型，删除属性使用 `delete process.env.VAR_NAME`。

#### 操作系统层面

每个进程在创建时（`execve`）从父进程继承一块称为**环境块（environ）**的内存。环境块是一个以 `NULL` 结尾的字符串指针数组，格式为 `["KEY=VALUE", "PATH=/usr/bin", ..., NULL]`。

```
execve("/usr/bin/node", ["node", "app.js"], environ)
                                       ↑
                                   环境变量数组

进程的内存布局：
  ┌────────────────────┐ 高地址
  │  环境变量字符串     │  "HOME=/home/user\0"
  │  环境变量指针数组   │  char *environ[]
  │  命令行参数         │  char *argv[]
  └────────────────────┘

  process.env 是 V8 对这个数组的 JavaScript 封装
  读取 → 查找 environ 数组中的匹配项
  写入 → 修改当前进程的 environ（不影响父进程）
  设置新值 → 调用 putenv() 或 setenv()
```

> **Windows 的环境变量差异**：Windows 使用 `GetEnvironmentStrings()` / `SetEnvironmentVariableW()` API 而非 POSIX 的 `environ` 数组。Windows 环境变量**不区分大小写**（`PATH` 和 `Path` 是同一个变量），而 Linux/macOS 区分大小写。Node.js 在 Windows 上做了统一封装——`process.env.PATH` 和 `process.env.Path` 都能工作。

子进程通过 `fork()` 继承父进程的环境块副本，`execve()` 时可以选择替换或保留。

#### NanoClaw 使用场景

全项目通过 `process.env` 读取配置，集中在 `src/config.ts` 中：

```typescript
// src/config.ts
export const CONTAINER_IMAGE = process.env.CONTAINER_IMAGE || 'nanoclaw-agent';
export const CONTAINER_TIMEOUT = parseInt(process.env.CONTAINER_TIMEOUT || '300000');
export const CREDENTIAL_PROXY_PORT = parseInt(process.env.CREDENTIAL_PROXY_PORT || '0');
export const MAX_CONCURRENT_CONTAINERS = parseInt(process.env.MAX_CONCURRENT_CONTAINERS || '3');
```

容器启动时通过 Docker `-e` 参数传递环境变量：

```typescript
// src/container-runner.ts:257-258
args.push('-e', `ANTHROPIC_BASE_URL=http://${CONTAINER_HOST_GATEWAY}:${CREDENTIAL_PROXY_PORT}`);
args.push('-e', 'ANTHROPIC_API_KEY=placeholder');
```

容器的环境变量是宿主进程构造后传递给 `execve` 的——容器进程看到的是 placeholder，真实凭证由 Proxy 注入。

---

### 5.2 process.cwd()

```
process.cwd(): string
```

#### Node.js 官方文档解释

`process.cwd()` 返回 Node.js 进程的当前工作目录（Current Working Directory）。这个值在进程启动时确定，后续可以通过 `process.chdir()` 修改。返回的是绝对路径字符串，如果工作目录被删除，调用 `cwd()` 会抛出异常。

#### 操作系统层面

底层调用 `getcwd()` 系统调用（Windows 上为 `GetCurrentDirectoryW()`），返回进程的当前工作目录。每个进程维护一个 `cwd` 字段，指向内核中的一个 dentry（目录缓存项）。

```
getcwd() → '/home/user/project/nanoclaw'

  内核中进程的 cwd 指向一个 dentry（目录项）
  dentry 指向 inode → 文件系统中的目录
```

> **`cwd` vs `__dirname` 的区别**：`process.cwd()` 返回**进程启动时**的工作目录（可以用 `chdir()` 修改），而 `__dirname` 返回**当前 JS 文件所在**的目录（不可变）。在 NanoClaw 中，`process.cwd()` 用于定位项目根，`path.resolve(__dirname, ...)` 用于定位源码文件附近的资源。

可以通过 `process.chdir(path)` 修改 cwd，底层调用 `chdir()` 系统调用。但 NanoClaw 不使用 `chdir()`——启动后 cwd 保持不变，所有路径都用绝对路径构建。

#### NanoClaw 使用场景

**项目根目录检测**（`src/config.ts:24`）

```typescript
const PROJECT_ROOT = process.cwd();
```

**容器挂载路径构建**（`src/container-runner.ts:66`）

```typescript
const projectRoot = process.cwd();
mounts.push({ hostPath: projectRoot, containerPath: '/workspace/project', readonly: true });
```

NanoClaw 假设 `process.cwd()` 就是项目根目录，所有路径都基于此构建。这要求用户必须在项目根目录下启动 NanoClaw。

---

### 5.3 process.pid

```
process.pid: number
```

#### Node.js 官方文档解释

`process.pid` 返回当前进程的 PID（Process ID），是操作系统分配给每个进程的唯一正整数标识符。PID 在进程生命周期内不变，进程退出后可被回收重用。在 Unix 系统上，可以用 `kill -0 <pid>` 检测 PID 对应的进程是否存活。

#### 操作系统层面

底层调用 `getpid()` 系统调用（Windows 上为 `GetCurrentProcessId()`）。PID 是内核分配给每个进程的唯一数字标识，在进程存活期间不会改变。进程退出后，PID 可以被内核回收并分配给新进程。

```
getpid() → 1000

  内核的进程表：
  ┌───────┬─────────────────┬─────────┬────────┐
  │ PID   │ 进程名           │ 状态    │ PPID   │
  ├───────┼─────────────────┼─────────┼────────┤
  │ 1000  │ node             │ RUNNING │ 999    │  ← getpid() 返回这个
  │ 1001  │ docker           │ RUNNING │ 1000   │  ← PPID 指向父进程
  │ ...   │ ...              │ ...     │ ...    │
  └───────┴─────────────────┴─────────┴────────┘
```

> **PPID（父进程 ID）**：每个进程除 PID 外还记录 PPID，指向创建它的父进程。当父进程先于子进程退出时，子进程变成**孤儿进程**，被 `init`（PID 1）接管。这也是 NanoClaw 使用 `detached: true` + `proc.unref()` 让子进程独立存活的基础——子进程被 init 接管后不再依赖父进程。

> **PID 回收**：进程退出后，内核不会立即回收 PID，而是进入僵尸状态（Zombie），保留 PID 和退出码直到父进程调用 `waitpid()` 读取。如果父进程不调用 `waitpid()`，僵尸进程会一直占用 PID 资源。Node.js 的 `ChildProcess` 对象内部会自动调用 `waitpid()` 回收子进程。

#### NanoClaw 使用场景

**日志标识**（`src/logger.ts:53`）

```typescript
stream.write(`[${ts()}] ${tag} (${process.pid}): ${MSG_COLOR}${dataOrMsg}${RESET}\n`);
```

每条日志都包含 PID，用于在多个 NanoClaw 实例或子进程的日志中区分来源。

**持久化进程标识**（`src/remote-control.ts:136`）

```typescript
const pid = proc.pid;
if (!pid) {
  return { ok: false, error: 'Failed to get process PID' };
}
```

将子进程的 PID 保存到磁盘，以便重启后检查该进程是否仍在运行。

---

## 附录：NanoClaw 进程架构全景图

### 完整进程关系图

```
init / systemd (PID 1)
  │
  └─ Node.js (PID 1000) ← NanoClaw 主进程
       │
       │  ┌──────────────────────────────────────────┐
       │  │ 内部组件                                 │
       │  │  ├─ Credential Proxy (HTTP Server :port) │
       │  │  ├─ IPC Watcher (文件轮询)               │
       │  │  ├─ Group Queue (并发控制)               │
       │  │  ├─ Task Scheduler (cron/interval/once)  │
       │  │  └─ SQLite DB (messages.db)              │
       │  └──────────────────────────────────────────┘
       │
       ├─ [Channel 连接]
       │   ├─ WhatsApp / Telegram / Slack / Discord / Gmail / Feishu
       │   └─ (每个通道是独立的 WebSocket/HTTP 长连接)
       │
       ├─ docker run ... (每个消息触发)
       │   └─ Docker 守护进程
       │        └─ 容器进程 (PID 隔离，cgroup 限制)
       │             └─ Claude Agent SDK (Node.js)
       │                  ├─ 执行 LLM 推理
       │                  ├─ 读写 /workspace/ipc/ (文件 IPC)
       │                  └─ 通过 Proxy 调用 API
       │
       └─ claude remote-control (detached 守护进程)
            ├─ setsid() → 独立会话
            ├─ stdout/stderr → 日志文件
            └─ proc.unref() → 父进程退出后继续运行
```

### 信号流向图

```
用户 / 系统管理员
    │
    │  kill PID / Ctrl+C / systemctl stop
    │
    ▼
SIGTERM / SIGINT 到达 NanoClaw 主进程
    │
    ├─ process.on('SIGTERM') 捕获
    │
    ├─ proxyServer.close()       ← 停止接受新请求
    │
    ├─ queue.shutdown(10000)     ← 等待容器自然退出（不杀）
    │   │
    │   └─ 容器通过 --rm 自动清理
    │      或 idle timeout 后自行退出
    │
    ├─ channels.forEach(disconnect)  ← 断开消息通道
    │
    └─ process.exit(0)           ← exit() 系统调用
        │
        ├─ 关闭所有 fd（包括 Channel 连接）
        ├─ 刷新 stdio 缓冲区
        └─ 内核回收进程资源
```

### 文件 IPC 数据流

```
容器进程                         宿主进程 (IPC Watcher)
    │                                │
    │  写入 /workspace/ipc/           │
    │  (容器内路径)                   │
    │                                │  轮询 data/ipc/{group}/
    │                                │  (宿主路径，Docker volume 挂载)
    │                                │
    │  writeFileSync(msg.tmp)        │
    │  renameSync(msg.tmp → msg.json)│
    │  ═════════════════════════════  │  (Docker volume 同步)
    │                                │  readdirSync() → 发现 msg.json
    │                                │  readFileSync() → 解析 JSON
    │                                │  sendMessage() → 发送到通道
    │                                │  unlinkSync() → 删除消息文件
    │                                │
    │  ←── input/msg.json ──────────│  sendMessage() 写入后续消息
    │  readFileSync() → 处理         │  (原子写入：.tmp → rename → .json)
    │                                │
```

### 跨 API 对比速查表

**子进程 API 对比**：

| API | 同步/异步 | 经过 Shell | fork 次数 | 典型场景 |
|-----|----------|-----------|----------|----------|
| `spawn()` | 异步 | 否 | 1 | 长时间运行的子进程（Docker 容器） |
| `execSync()` | 同步 | 是（`/bin/sh -c`） | 2 | 启动阶段一次性命令，需要 shell 语法 |
| `execFileSync()` | 同步 | 否 | 1 | 启动阶段一次性命令，不需要 shell |
| `execFile()` | 异步 | 否 | 1 | 执行脚本文件，不阻塞事件循环 |
| `exec()` | 异步 | 是（`/bin/sh -c`） | 2 | 需要 shell 语法但不想阻塞 |

> **选择指南**：需要 shell 语法（管道 `|`、重定向 `>`、通配符 `*`）→ `execSync` / `exec`；不需要 shell → `spawn`（长时间）或 `execFile`（一次性）；安全敏感 → 避免经过 shell 的版本（防止命令注入）。

**进程控制 API 对比**：

| API | 同步/异步 | 典型场景 |
|-----|----------|----------|
| `process.kill(pid, signal)` | 同步 | 发送信号 / 检测进程存活 |
| `process.exit(code)` | 同步 | 终止当前进程 |
| `process.on('SIGTERM')` | 异步事件 | 捕获信号做优雅关闭 |

| fs API | 系统调用 | 原子性 | 典型场景 |
|--------|---------|--------|----------|
| `writeFileSync` | open+write+close | 否 | 写入临时文件 |
| `renameSync` | rename | **是** | 原子提交 |
| `mkdirSync` | mkdir | 单级原子 | 创建目录结构 |
| `readdirSync` | opendir+readdir | — | 扫描 IPC 目录 |
| `readFileSync` | open+read+close | — | 读取消息文件 |
| `unlinkSync` | unlink | — | 删除已处理消息 |
| `openSync/closeSync` | open/close | — | fd 操作（给子进程继承） |
| `realpathSync` | readlink 循环 | — | 解析符号链接（安全检查） |

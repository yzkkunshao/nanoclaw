# Linux 常用命令笔记

筛选出跟 Docker 有可能一起使用的命令讲解，目标：能学会后辅助增强 Docker 的使用，知道 Linux 的设计哲学。

---

# 第一部分：Linux 命令入门 — Docker 协同篇

## Linux 设计哲学

- **一切皆文件**：进程、设备、网络都通过文件路径访问
- **只做一件事，做好它**：每个命令专注单一职责，通过管道组合
- **文本流为通用接口**：命令间用纯文本传递数据，不依赖私有格式

这三个原则直接决定了 Docker 的设计——容器本质是隔离的 Linux 进程，通过文件系统（镜像层、volume）和文本流（日志、stdin/stdout）交互。

---

## 一、文件与目录

Docker 的 volume、bind mount、COPY 都在操作文件路径，理解这些命令是基础。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `ls -la` | 列出文件（含隐藏文件、权限） | 检查 .dockerignore、volume 挂载内容 |
| `pwd` | 当前目录 | 确认 build context 位置 |
| `mkdir -p` | 递归创建目录 | 创建 volume 宿主机目录 |
| `cp -r` | 递归复制 | 容器↔宿主机文件拷贝 |
| `ln -s` | 创建符号链接 | 配置文件版本管理 |
| `find /path -name "*.log"` | 按名称搜索文件 | 排查容器生成的文件 |

**重点理解 `ls -la` 输出：**

```
drwxr-xr-x  2 user  staff  64  Apr 5  nginx.conf
│││└┬┘└┬┘
│││ │ └─ 其他用户权限
│││ └─── 同组用户权限
││└───── 所有者权限
│└────── 目录(d)/文件(-)/链接(l)
└─────── 特殊权限位
```

Docker volume 权限问题几乎都和这三组权限有关。

---

## 二、文件查看

Docker 日志和配置都是文本，文本处理是日常高频操作。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `cat file` | 输出文件全部内容 | 查看 Dockerfile、配置 |
| `less file` | 分页查看（可上下滚动、搜索） | 看长日志、大配置文件 |
| `tail -f file` | 实时跟踪文件末尾 | docker logs -f 的底层原理 |
| `head -20 file` | 查看前 20 行 | 检查 Dockerfile 开头 |
| `wc -l file` | 统计行数 | 统计日志条数 |

```bash
# 组合示例：查看容器日志中最近的错误
docker logs mycontainer 2>&1 | tail -100 | grep -i error
```

---

## 三、文本处理（管道哲学）

这是 Linux 最强大的能力。Docker 的 `docker inspect` 输出 JSON，配合文本处理命令可以提取任何信息。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `grep "pattern" file` | 文本搜索 | 过滤日志、搜索 Dockerfile 指令 |
| `grep -r "pattern" dir/` | 递归搜索目录 | 在项目中查找所有引用某镜像的位置 |
| `grep -i` | 忽略大小写 | `docker logs \| grep -i error` |
| `grep -v "skip"` | 反向过滤（排除匹配行） | 排除 debug 日志 |
| `awk '{print $2}'` | 按列提取 | 解析 docker ps 输出 |
| `sed 's/old/new/'` | 文本替换 | 批量修改配置 |
| `sort \| uniq -c` | 排序+去重计数 | 统计错误出现频率 |
| `cut -d':' -f2` | 按分隔符切割 | 提取端口号 |

```bash
# 统计每个镜像被多少容器使用
docker ps --format '{{.Image}}' | sort | uniq -c | sort -rn

# 提取所有容器的端口映射
docker ps --format '{{.Names}}: {{.Ports}}' | grep -oP '\d+(?=->)'
```

---

## 四、进程管理

Docker 容器本质是进程，理解进程命令就能理解容器的生命周期。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `ps aux` | 查看所有进程 | 找到 docker daemon 和容器进程 |
| `ps aux \| grep nginx` | 过滤特定进程 | 确认容器内服务是否运行 |
| `top / htop` | 实时资源监控 | 监控容器资源占用 |
| `kill -9 PID` | 强制终止进程 | docker kill 的底层操作 |
| `lsof -i :8080` | 查看端口占用 | 排查端口冲突 |
| `kill -SIGTERM PID` | 优雅终止 | 理解 docker stop 为什么比 kill 更安全 |

**关键概念——信号：**

- `SIGTERM (15)` → "请优雅退出" → 应用可以清理资源后退出
- `SIGKILL (9)` → "立即死亡" → 不可拦截，进程被强制终止

```
docker stop   = 发送 SIGTERM，等 10s，再 SIGKILL
docker kill   = 直接 SIGKILL
```

这就是为什么 Dockerfile 里推荐写 ENTRYPOINT 时处理 SIGTERM。

---

## 五、网络

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `curl url` | HTTP 请求 | 测试容器内服务是否响应 |
| `curl -s -o /dev/null -w "%{http_code}" url` | 只看状态码 | 健康检查 |
| `wget -qO- url` | 下载输出到 stdout | 类似 curl |
| `ping host` | 测试连通性 | 容器间网络排查 |
| `nslookup host` | DNS 查询 | 排查容器名解析失败 |
| `ss -tlnp` | 查看监听端口 | 确认服务在容器内监听了哪个端口 |
| `netstat -tlnp` | 同上（旧版） | CentOS 等旧系统 |

```bash
# 排查容器网络问题的经典路径
docker exec mycontainer ping db          # 1. 能 ping 通吗？
docker exec mycontainer nslookup db      # 2. DNS 能解析吗？
docker exec mycontainer ss -tlnp         # 3. 服务在监听吗？
curl http://localhost:8080               # 4. 从宿主机能访问吗？
```

---

## 六、磁盘与存储

Docker 镜像层、volume、overlay 文件系统都依赖磁盘操作。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `df -h` | 磁盘使用情况（人类可读） | Docker 镜像/层占用过多时排查 |
| `du -sh /path/*` | 目录大小排序 | 找出哪个 volume 占空间 |
| `mount \| grep overlay` | 查看挂载点 | 理解容器 overlay 文件系统 |
| `tree -L 2 dir/` | 树形显示目录结构 | 查看镜像构建上下文 |

```bash
# Docker 清理后磁盘仍满？找罪魁祸首
du -sh /var/lib/docker/* | sort -rh | head -10
```

---

## 七、权限与用户

容器内文件权限问题是最常见的 Docker 陷阱之一。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `chmod 755 file` | 修改权限 | 让 entrypoint 脚本可执行 |
| `chown user:group file` | 修改所有者 | 解决 volume 挂载后的权限不匹配 |
| `id` | 查看当前用户信息 | 容器内确认运行身份 |
| `whoami` | 当前用户名 | 同上 |

**经典权限陷阱：**

```bash
# 宿主机创建的文件，容器内是 root，改不了
# 解决方案 1：Dockerfile 中匹配 UID
RUN useradd -u 1000 appuser
USER appuser

# 解决方案 2：docker run 指定
docker run -u $(id -u):$(id -g) ...
```

---

## 八、管道与重定向（Linux 哲学的核心）

```
命令1 的输出  →  管道  →  命令2 的输入  →  管道  →  命令3 的输入
```

| 符号 | 含义 | Docker 示例 |
|------|------|-------------|
| `\|` | 管道：前一个命令的 stdout → 后一个的 stdin | `docker logs c \| grep error` |
| `>` | 重定向 stdout 到文件（覆盖） | `docker logs c > log.txt` |
| `>>` | 重定向 stdout 到文件（追加） | `docker logs c >> log.txt` |
| `2>` | 重定向 stderr | `docker logs c 2> errors.txt` |
| `2>&1` | stderr 合并到 stdout | `docker logs c 2>&1 \| grep error` |
| `<` | 从文件读取 stdin | `docker load < image.tar` |
| `&&` | 前一个成功才执行下一个 | `docker build . && docker run ...` |
| `\|\|` | 前一个失败才执行下一个 | `docker rm c \|\| true` |
| `;` | 无论成功失败都执行下一个 | `docker stop c ; docker rm c` |

```bash
# 实战：导出所有容器日志并压缩
for c in $(docker ps -q); do
  docker logs "$c" > "log_${c}.txt" 2>&1
done
tar czf logs.tar.gz log_*.txt
```

---

## 九、环境变量

Docker 高度依赖环境变量传递配置，这是 12-Factor App 的核心原则。

| 命令 | 用途 | Docker 场景 |
|------|------|-------------|
| `env` | 查看所有环境变量 | 容器内确认配置 |
| `export VAR=value` | 设置环境变量 | 宿主机配置后 -e VAR 传入 |
| `echo $VAR` | 查看单个变量 | 调试 |
| `unset VAR` | 删除变量 | 测试默认行为 |
| `.env` 文件 | 持久化变量 | `docker run --env-file .env` |

```bash
# 两种传递方式的区别
docker run -e NODE_ENV=production ...       # 命令行，适合敏感值
docker run --env-file .env ...               # 文件，适合批量配置

# docker-compose.yml 中
environment:
  - NODE_ENV=${NODE_ENV:-development}       # 带默认值
```

---

## 十、实用组合（学完就够用）

```bash
# 清理所有停止的容器
docker ps -aq --filter status=exited | xargs docker rm

# 查看哪个容器占用 CPU 最多
docker stats --no-stream --format "table {{.Name}}\t{{.CPUPerc}}" | sort -k2 -rn | head -5

# 进入正在运行的容器的 shell
docker exec -it mycontainer /bin/sh    # Alpine 用 sh
docker exec -it mycontainer /bin/bash  # Ubuntu 用 bash

# 复制文件进出容器
docker cp mycontainer:/app/log.txt ./log.txt
docker cp ./config.yml mycontainer:/app/config.yml

# 查看容器完整启动命令（镜像怎么构建的）
docker inspect mycontainer --format '{{.Config.Cmd}}'
```

---

## 总结：Linux 设计哲学 → Docker 设计的一一对应

| Linux 哲学 | Docker 体现 |
|------------|-------------|
| 一切皆文件 | 镜像是文件层，volume 是目录，配置是环境变量 |
| 只做一件事 | 每个容器只跑一个进程（PID 1） |
| 文本流接口 | docker logs 输出纯文本，docker inspect 输出 JSON |
| 组合小工具 | docker + grep + awk + sort 解决复杂问题 |

---

# 第二部分：Linux 开箱即用指令（进阶篇）

> "开箱即用" = 无需安装，系统自带，登录就能用

---

## 一、进程：从概念到命令

### 1.1 进程的本质

```
程序（文件）  →  加载到内存  →  成为进程（运行中的实例）
```

同一个程序可以产生多个进程：

```bash
python app.py    # 进程 PID 1001
python app.py    # 进程 PID 1002
# 同一个文件，两个独立的进程
```

进程的标识：**PID**（Process ID）

- PID 1 → init/systemd，所有进程的祖先
- PID 0 → kernel scheduler，看不见摸不着
- Docker 容器的 PID 1 → 你的 ENTRYPOINT/CMD，这就是为什么容器必须前台运行

### 1.2 ps — 快照式进程查看

```bash
# 最常用组合
ps aux                    # BSD 风格，显示所有用户的所有进程
ps -ef                    # System V 风格，同上，输出格式不同
ps aux | grep docker      # 找 docker 相关进程
```

**输出字段含义：**

```
USER       PID   %CPU  %MEM    VSZ    RSS   TTY   STAT   START   TIME COMMAND
root        1    0.0   0.1  16936   8420   ?     Ss    Mar30   0:42 /sbin/init
```

- USER — 运行用户
- PID — 进程 ID
- %CPU — CPU 占用百分比
- %MEM — 内存占用百分比
- VSZ — 虚拟内存大小
- RSS — 物理内存（RSS）占用量
- TTY — 终端（? = 无终端）
- STAT — 状态码
- START — 启动时间
- TIME — 累计 CPU 时间
- COMMAND — 完整启动命令

**STAT 状态码（最常用的几个）：**

| 状态码 | 含义 |
|--------|------|
| S | sleeping（休眠，等待事件） |
| R | running（正在运行或等待 CPU） |
| Z | zombie（僵尸进程，已退出但父进程未回收）— Docker 健康检查要关注的 |
| I | idle（空闲内核线程） |
| + | 前台进程组 |
| s | session leader |
| l | 多线程 |

```bash
# Docker 实用场景
ps aux | grep -E 'containerd|dockerd'   # Docker 引擎的完整进程树
ps aux | grep my-app                     # 容器内应用是否在运行
ps -ef --forest                          # 树形显示，看父子关系
```

### 1.3 top / htop — 实时监控

```bash
top                       # 实时进程监控（自带）
htop                      # 增强版（可能需要安装）
```

**top 内常用操作：**

| 按键 | 功能 |
|------|------|
| P | 按 CPU 排序 |
| M | 按内存排序 |
| 1 | 显示所有 CPU 核心 |
| c | 显示完整命令 |
| q | 退出 |

```bash
# top 启动时过滤
top -p $(docker inspect --format '{{.State.Pid}}' mycontainer)  # 监控容器主进程
```

### 1.4 信号机制（核心概念）

信号 = 内核给进程发送的异步通知，共 64 种

**常用信号：**

- **SIGTERM (15)** — 优雅退出请求，进程可以：保存状态 → 关闭数据库连接 → 完成当前请求 → 然后退出。进程可以捕获并自定义处理。
- **SIGKILL (9)** — 立即终止，进程无法：捕获 / 忽略 / 执行清理。内核直接回收资源。
- **SIGHUP (1)** — 终端断开（配置重载的惯例）
- **SIGINT (2)** — Ctrl+C 发的就是这个
- **SIGQUIT (3)** — Ctrl+\，退出并 core dump
- **SIGUSR1 (10)** — 用户自定义信号 1
- **SIGUSR2 (12)** — 用户自定义信号 2

```bash
# 发送信号
kill PID                # 默认发 SIGTERM
kill -9 PID             # 发 SIGKILL
kill -TERM PID          # 同 kill PID
kill -HUP PID           # 让进程重载配置（nginx: nginx -s reload 底层就是这个）
```

**Docker 对照：**

```bash
docker stop  mycontainer    # = kill SIGTERM → 等 10s → kill SIGKILL
docker kill  mycontainer    # = 直接 kill SIGKILL
docker restart mycontainer  # = stop + start
```

**Dockerfile 中正确处理信号：**

```bash
# Node.js 示例
ENTRYPOINT ["node", "app.js"]
# node 自动处理 SIGTERM，会优雅关闭 HTTP server

# Shell 脚本示例（陷阱！）
ENTRYPOINT ["/entrypoint.sh"]
# 如果 entrypoint.sh 是 #!/bin/bash，bash 不会把信号转发给子进程！
# 解决方案：用 exec

#!/bin/bash
# entrypoint.sh — 最后一行必须是 exec
exec "$@"
# exec 替换当前 shell 进程为 $@（CMD 的内容）
# 这样 PID 1 就是你的应用，直接接收信号
```

### 1.5 进程树

```bash
pstree                          # 树形显示所有进程
pstree -p                       # 显示 PID
pstree -a                       # 显示完整命令
pstree -sp $(docker inspect --format '{{.State.Pid}}' mycontainer)
```

**输出示例：**

```
systemd─┬─containerd─┬─containerd-shim─┬─nginx
        │            │                ├─nginx worker
        │            │                └─nginx worker
        │            └─6*[containerd-shim]
        └─dockerd
```

---

## 二、文件系统：从概念到命令

### 2.1 文件系统的层次结构

```
/                          ← 根目录，一切从这里开始
├── bin/                   ← 基本命令（ls, cp, cat...）
├── sbin/                  ← 系统管理命令（需要 root）
├── usr/
│   ├── bin/               ← 用户级命令
│   ├── sbin/              ← 用户级系统命令
│   └── local/             ← 手动编译安装的软件
├── etc/                   ← 配置文件（全局）
├── var/
│   ├── log/               ← 日志
│   ├── lib/               ← 持久化数据（数据库等）
│   └── tmp/               ← 临时文件（重启保留）
├── tmp/                   ← 临时文件（重启清除）
├── dev/                   ← 设备文件（一切皆文件）
│   ├── null               ← 写入即丢弃（黑洞）
│   ├── zero               ← 读出无限零字节
│   ├── random             ← 随机数生成器
│   ├── stdin              ← 标准输入
│   ├── stdout             ← 标准输出
│   └── stderr             ← 标准错误
├── proc/                  ← 内核和进程信息（虚拟文件系统）
│   ├── 1/                 ← PID 1 的信息
│   ├── cpuinfo            ← CPU 信息
│   ├── meminfo            ← 内存信息
│   └── mounts             ← 挂载信息
├── sys/                   ← 内核参数（虚拟文件系统）
├── run/                   ← 运行时数据
└── home/                  ← 用户主目录
```

**Docker 中的体现：**

- 容器内的 `/proc/1/` → 容器主进程的信息（不是宿主机的 PID 1）
- `docker run -v /proc:/host_proc` → 把宿主机的 proc 挂进去（安全风险！）
- `Dockerfile: VOLUME /var/lib/data` → 声明数据持久化目录

### 2.2 /proc — 内核窗口

```bash
# 查看 CPU 信息
cat /proc/cpuinfo | grep "model name" | head -1

# 查看内存信息
cat /proc/meminfo | head -5

# 查看某个进程的完整启动命令
cat /proc/PID/cmdline | tr '\0' ' '

# 查看某个进程打开的文件描述符
ls -la /proc/PID/fd/

# 查看进程的环境变量
cat /proc/PID/environ | tr '\0' '\n'

# 查看进程的工作目录
ls -la /proc/PID/cwd

# Docker 实用：从宿主机查看容器进程的 mounts
cat /proc/$(docker inspect --format '{{.State.Pid}}' mycontainer)/mounts
```

### 2.3 文件权限深入

```
# 权限的三维模型
           读     写     执行
文件：    看内容  改内容  当程序运行
目录：    列文件  增删文件  进入目录
```

```
# 数字表示
r = 4    w = 2    x = 1
7 = rwx  6 = rw-  5 = r-x  4 = r--  0 = ---
```

```
# 权限位结构
- rwx r-x r-x
│ ││  ││  ││
│ ││  ││  └── 其他用户 (other)
│ ││  └───── 同组用户 (group)
│ └────────── 所有者 (owner)
└───────────── 文件类型 (d/l/-/b/c/s/p)
```

```bash
# 常见 Docker 权限问题
chmod +x entrypoint.sh           # 让启动脚本可执行
chmod 644 config.yml             # 所有者可读写，其他人只读
chown 1000:1000 /app/data        # 匹配容器内用户 UID

# 特殊权限
chmod 4755 /usr/bin/sudo         # setuid：以文件所有者身份执行
chmod 2770 /shared               # setgid：新文件继承组
chmod 1777 /tmp                  # sticky bit：只有所有者能删自己的文件
```

### 2.4 ln — 链接

```bash
# 硬链接：同一个文件的两个名字（共享 inode）
ln original.txt hardlink.txt
# 删除 original.txt，hardlink.txt 仍在，数据不丢失

# 软链接（符号链接）：一个指向另一个路径的快捷方式
ln -s /usr/local/bin/node /usr/bin/node
# 删除原文件，软链接变废链

# Docker 中
ln -s /dev/stdout /var/log/app.log    # 把日志写到 stdout（容器最佳实践）
ln -s /dev/stderr /var/log/error.log   # 错误日志写到 stderr
# 这样 docker logs 就能捕获应用日志
```

### 2.5 find — 强大的文件搜索

```bash
# 基本语法：find [路径] [条件] [动作]

# 按名称
find . -name "Dockerfile"
find . -name "*.log"
find /var/lib/docker -name "*.json"

# 按类型
find . -type f          # 普通文件
find . -type d          # 目录
find . -type l          # 符号链接

# 按大小
find . -size +100M      # 大于 100MB
find . -size -1k        # 小于 1KB

# 按时间
find . -mtime -1        # 1 天内修改过
find . -atime +30       # 30 天前访问过

# 按权限
find . -perm 777        # 权限为 777 的文件（安全审计）
find . -perm -4000      # 含 setuid 的文件

# 组合条件
find . -name "*.log" -size +10M -mtime +7    # 7天前的大日志

# 执行动作
find . -name "*.log" -delete                              # 删除
find . -name "*.sh" -exec chmod +x {} \;                  # 修改权限
find . -name "*.js" -exec grep -l "TODO" {} +             # 搜索内容（更高效）

# Docker 场景
find /var/lib/docker/overlay2 -name "*.log" -size +50M    # 找大日志
find . -name ".dockerignore"                              # 找 dockerignore
```

---

## 三、网络：从概念到命令

### 3.1 网络基础模型

```
┌─────────────────────────────────────────────────┐
│                   应用层                          │
│           HTTP  DNS  SSH  TLS                    │
├─────────────────────────────────────────────────┤
│                   传输层                          │
│            TCP（可靠）    UDP（快速）              │
│         端口：0-65535，0-1023 需 root             │
├─────────────────────────────────────────────────┤
│                   网络层                          │
│              IP：定位主机                         │
├─────────────────────────────────────────────────┤
│                   链路层                          │
│         MAC 地址：定位网卡                        │
└─────────────────────────────────────────────────┘
```

端口不是物理接口，是操作系统用数字区分同一台机器上的不同服务：

- 80 → nginx
- 443 → nginx (TLS)
- 5432 → PostgreSQL
- 6379 → Redis

### 3.2 ss — Socket 统计（替代 netstat）

```bash
# 查看所有监听端口
ss -tlnp
#  t = TCP
#  l = listening（监听中）
#  n = 数字格式（不解析域名）
#  p = 显示进程
```

**输出示例：**

```
State   Recv-Q  Send-Q   Local Address:Port    Peer Address:Port   Process
LISTEN  0       128      0.0.0.0:80            0.0.0.0:*           users:(("nginx",pid=1234,fd=6))
LISTEN  0       511      127.0.0.1:5432        0.0.0.0:*           users:(("postgres",pid=5678,fd=3))
```

- 监听地址 `0.0.0.0` → 所有网卡（外部可访问）
- 监听地址 `127.0.0.1` → 仅本机（localhost）
- 监听地址 `172.17.0.1` → Docker bridge 网关

```bash
# 查看已建立的连接
ss -tnp state established

# 查看某个端口
ss -tlnp sport = :8080

# 查看所有 Docker 相关连接
ss -tnp | grep -E 'docker|containerd'
```

### 3.3 curl — HTTP 调试瑞士军刀

```bash
# 基本 GET
curl http://localhost:8080

# 只看状态码（Docker 健康检查常用）
curl -s -o /dev/null -w "%{http_code}" http://localhost:8080/health

# 带请求头
curl -H "Content-Type: application/json" http://localhost:8080/api

# POST JSON
curl -X POST -H "Content-Type: application/json" \
     -d '{"key": "value"}' \
     http://localhost:8080/api

# 详细输出（调试用）
curl -v http://localhost:8080

# 跟随重定向
curl -L http://localhost:8080

# 指定超时
curl --connect-timeout 5 --max-time 10 http://localhost:8080

# 忽略证书错误（仅开发环境！）
curl -k https://localhost:8443
```

### 3.4 DNS 解析

```bash
# 查询 DNS（Ubuntu/Debian）
nslookup myservice           # 在 Docker 网络中解析服务名
nslookup myservice.default.svc.cluster.local  # K8s 内部 DNS

# 查询 DNS（CentOS/RHEL，或更通用）
dig myservice +short         # 只返回 IP
dig myservice ANY            # 查所有记录类型

# 查看 DNS 解析流程
dig +trace example.com       # 从根服务器逐级追踪

# Docker 内部 DNS
docker exec mycontainer cat /etc/resolv.conf   # 查看容器 DNS 配置
# Docker 默认用 127.0.0.11 作为内嵌 DNS 服务器
```

### 3.5 ping 与连通性

```bash
# ICMP 连通性测试
ping -c 4 google.com         # 发 4 个包就停
ping -c 1 -W 2 db            # 超时 2 秒，失败快速返回

# TCP 端口连通性（ping 不测端口）
# 方法 1：timeout + bash（开箱即用）
timeout 2 bash -c 'echo > /dev/tcp/db/5432' && echo "open" || echo "closed"

# 方法 2：curl
curl --connect-timeout 2 http://db:5432 2>/dev/null && echo "open" || echo "closed"

# 方法 3：nc（可能需要安装）
nc -zv db 5432 -w 2

# 路由追踪（排查网络路径）
traceroute google.com        # 可能需要安装
traceroute -n db             # -n 不解析域名，更快
```

### 3.6 iptables — Docker 网络的底层

```bash
# Docker 创建的网络规则
iptables -L -n -v            # 列出所有规则
iptables -t nat -L -n        # 查看 NAT 表（Docker 端口映射在这里）

# Docker 网络原理（简化版）
# 1. docker run -p 8080:80 本质上是在 iptables 的 nat 表添加了：
#    DNAT  0.0.0.0:8080  →  172.17.0.2:80
# 2. 容器访问外部网络通过 MASQUERADE（SNAT）
# 3. 容器间通信通过 bridge 转发

# 查看 Docker 自动创建的链
iptables -L DOCKER -n -v     # Docker 端口映射规则
iptables -L DOCKER-USER -n   # 用户自定义规则（优先级最高）
```

---

## 四、综合实战：Docker 排障思路

**问题：容器启动后服务不可用**

```bash
# Step 1：容器在运行吗？
docker ps -a | grep myservice

# Step 2：进程存在吗？
docker exec myservice ps aux
# 或从宿主机：ps aux | grep myservice

# Step 3：端口在监听吗？
docker exec myservice ss -tlnp
# 期望看到你的服务端口在 LISTEN

# Step 4：日志有什么错误？
docker logs --tail 50 myservice
docker logs -f myservice   # 实时跟踪

# Step 5：能从容器内部访问吗？
docker exec myservice curl -s http://localhost:8080/health

# Step 6：DNS 能解析吗？
docker exec myservice nslookup database
docker exec myservice cat /etc/resolv.conf

# Step 7：网络能通吗？
docker exec myservice ping -c 1 database
docker exec myservice timeout 2 bash -c 'echo > /dev/tcp/database/5432'

# Step 8：防火墙/iptables 有拦截吗？
iptables -L DOCKER -n | grep 8080

# Step 9：宿主机能访问吗？
curl http://localhost:8080
# 不行 → 检查端口映射 docker port myservice
# 不行 → 检查是否绑定了 127.0.0.1（只有本机能访问）
```

---

## 五、shell 通配符与引号

这些在 Docker 命令中经常用错：

```bash
# 引号规则
docker run -e MY_VAR="hello world" ...    # 双引号：变量会被展开
docker run -e MY_VAR='hello $USER' ...    # 单引号：原样传递，$USER 不会展开

# 常见错误
docker run -e PATH=/app/bin:$PATH ...     # $PATH 在宿主机被展开了！
docker run -e PATH='/app/bin:$PATH' ...   # 单引号保护，$PATH 在容器内展开
```

**通配符：**

- `*.log` → 匹配所有 .log 文件
- `?.txt` → 匹配任意单个字符
- `[abc].txt` → 匹配 a.txt 或 b.txt 或 c.txt
- `{a,b,c}` → 大括号展开：a b c

```bash
# Docker 中
docker run -v $(pwd)/config.yml:/app/config.yml ...    # $(pwd) 命令替换
docker run --env-file .env.$(date +%Y%m%d) ...         # 日期作为文件名
```

---

## 六、小工具大用处

```bash
# which / whereis — 找命令在哪
which docker              # /usr/local/bin/docker
whereis docker            # docker: /usr/local/bin/docker /etc/docker

# file — 判断文件类型
file Dockerfile           # Dockerfile: ASCII text
file binary               # binary: ELF 64-bit LSB executable

# md5sum / sha256sum — 校验文件完整性
sha256sum image.tar       # Docker 镜像导出后校验
echo "abc" | sha256sum    # 校验字符串

# xargs — 把 stdin 转为命令参数（和管道配合）
docker ps -q | xargs docker logs --tail 1    # 查所有容器最后一行日志
docker images -q | xargs docker inspect --format='{{.Size}}'  # 查所有镜像大小

# tee — 同时输出到 stdout 和文件
docker logs mycontainer 2>&1 | tee container.log   # 屏幕上看，同时存文件

# yes — 无限输出字符串
yes | apt-get install -y nginx    # 自动确认所有提示
yes n | rm -ri ./build            # 自动回答 no

# base64 — 编码解码
echo -n 'password' | base64          # 编码
echo 'cGFzc3dvcmQ=' | base64 -d      # 解码
# Docker secret 和 K8s secret 经常用 base64

# date — 时间格式化
date +%Y%m%d_%H%M%S    # 20260405_143022
date -r file            # 查看文件的修改时间
date -d "1 hour ago"    # 1 小时前的时间（GNU date）

# watch — 定期执行命令
watch -n 2 'docker ps'         # 每 2 秒刷新容器列表
watch -n 5 'docker stats --no-stream'  # 每 5 秒刷新资源统计
```

---

## 进阶篇速查表

| 我要做什么 | 用什么命令 |
|------------|------------|
| 看所有进程 | `ps aux` |
| 找某个进程 | `ps aux \| grep name` |
| 实时监控 | `top` |
| 杀进程 | `kill PID` |
| 强杀进程 | `kill -9 PID` |
| 看进程树 | `pstree -p` |
| 看监听端口 | `ss -tlnp` |
| 测试 HTTP | `curl -v url` |
| 只看状态码 | `curl -s -o /dev/null -w "%{http_code}" url` |
| DNS 查询 | `nslookup host` |
| 测试连通 | `ping -c 4 host` |
| 测试端口 | `timeout 2 bash -c 'echo > /dev/tcp/host/port'` |
| 看文件权限 | `ls -la` |
| 改权限 | `chmod 755 file` |
| 改所有者 | `chown user:group file` |
| 搜索文件 | `find . -name "pattern"` |
| 看文件类型 | `file file` |
| 找命令位置 | `which cmd` |
| 管道 + 参数 | `cmd1 \| xargs cmd2` |
| 同时输出+存文件 | `cmd \| tee file` |
| 定时执行 | `watch -n 5 'cmd'` |

---

# 第三部分：Shell 脚本编程基础

> Shell 脚本 = 把交互式命令写成文件，批量执行。Linux 的"宏语言"。

---

## 一、第一个脚本

```bash
#!/bin/bash
# ↑ shebang：告诉系统用哪个解释器执行
#   /bin/bash  — 最通用
#   /bin/sh    — POSIX 兼容，更便携
#   /usr/bin/env bash  — 更灵活（自动找 bash 路径）

# 这是注释

echo "Hello, $(whoami)"       # 命令替换：$() 执行命令并返回结果
echo "当前目录: $PWD"          # 变量展开
echo "时间: $(date +%H:%M:%S)"

# 运行方式
bash script.sh       # 用 bash 解释器执行（不需要执行权限）
./script.sh          # 用 shebang 指定的解释器执行（需要执行权限）
chmod +x script.sh   # 赋予执行权限
```

**两种运行方式的本质区别：**

```
bash script.sh       →  bash 是父进程，script 内的命令是子进程
                       退出只退出脚本，不影响当前 shell

./script.sh          →  当前 shell 启动新进程执行
                       同上，不会影响当前 shell

source script.sh     →  在当前 shell 中执行（不创建子进程）
                       会修改当前 shell 的环境变量
. script.sh          →  同 source，是 source 的简写
```

---

## 二、变量

### 2.1 定义与使用

```bash
#!/bin/bash

# 赋值：等号两边不能有空格！
name="nanoclaw"
version=1.0
container_count=5

# 使用：$var 或 ${var}
echo $name
echo "容器数: ${container_count}个"

# 为什么要用 ${}
echo "文件: ${name}.tar.gz"    # ${} 消除歧义
echo "文件: $name.tar.gz"      # shell 会把 $name.tar 当成变量名 → 空
```

### 2.2 变量类型

```bash
# 字符串
name="docker"
echo "名称: $name"

# 数字（shell 不区分类型，都是字符串）
count=10
echo "数量: $count"

# 数组
images=("nginx" "redis" "postgres")
echo "第一个: ${images[0]}"        # nginx
echo "所有: ${images[@]}"          # nginx redis postgres
echo "数量: ${#images[@]}"         # 3

# 关联数组（字典）— 需要 declare
declare -A ports
ports[nginx]=80
ports[redis]=6379
ports[postgres]=5432
echo "nginx 端口: ${ports[nginx]}"
echo "所有服务: ${!ports[@]}"      # 键列表
```

### 2.3 特殊变量

```bash
#!/bin/bash

# 脚本参数
# ./script.sh arg1 arg2 arg3

$0      # 脚本自身名称        → ./script.sh
$1      # 第一个参数           → arg1
$2      # 第二个参数           → arg2
$#      # 参数个数             → 3
$@      # 所有参数（独立）     → "arg1" "arg2" "arg3"
$*      # 所有参数（合为一个） → "arg1 arg2 arg3"
```

```bash
# 实战：Docker 批量操作脚本
#!/bin/bash
# 用法: ./restart.sh nginx redis postgres

for service in "$@"; do
    echo "重启 $service..."
    docker restart "$service"
done
```

```bash
# shift：移除第一个参数，剩余参数前移
# $1=nginx $2=redis $3=postgres
shift           # 现在 $1=redis $2=postgres

# 进程相关
$$      # 当前脚本的 PID
$!      # 最近一个后台进程的 PID
$?      # 上一个命令的退出码（0=成功，非0=失败）

# 示例：利用退出码做错误处理
docker ps > /dev/null 2>&1
if [ $? -ne 0 ]; then
    echo "Docker 未运行"
    exit 1
fi
```

### 2.4 字符串操作

```bash
name="docker-container-nginx"

# 长度
echo ${#name}                    # 24

# 截取
echo ${name:7}                   # container-nginx（从第7个字符开始）
echo ${name:7:9}                 # container（从第7个开始取9个）
echo ${name: -6}                 # nginx（最后6个，注意冒号后有空格）

# 替换
echo ${name/docker/podman}       # podman-container-nginx（替换第一个）
echo ${name//container/cnt}      # docker-cnt-nginx（替换所有）

# 删除（从两端）
filename="/path/to/config.yml"
echo ${filename##*/}             # config.yml（删除最长匹配前缀）— 取文件名
echo ${filename%/*}              # /path/to（删除最短匹配后缀）— 取目录名

# 默认值
echo ${PORT:-8080}               # PORT 未定义或为空 → 8080
echo ${PORT:=8080}               # PORT 未定义或为空 → 设为8080并返回
echo ${PORT:+defined}            # PORT 已定义 → "defined"，否则 → 空
echo ${UNDEFINED:?必须设置}       # 未定义 → 报错退出并显示消息

# Docker 实用：从镜像名提取各部分
image="nginx:1.25-alpine"
echo ${image%%:*}                # nginx     （镜像名）
echo ${image##*:}                # 1.25-alpine（标签）

image="registry.example.com/myapp:v2.0"
echo ${image%%:*}                # registry.example.com/myapp（可能不对）
echo ${image#*/}                 # example.com/myapp:v2.0
# 更可靠的方式
repo=$(echo "$image" | cut -d: -f1)
tag=$(echo "$image" | cut -d: -f2)
```

### 2.5 命令替换

```bash
# $() — 执行命令，返回 stdout
now=$(date +%Y%m%d)
echo "今天是 $now"

# 嵌套
files_count=$(find . -name "*.log" | wc -l)
echo "日志文件: $files_count 个"

# 反引号 ` ` — 旧语法，功能相同但不推荐（嵌套困难）
old_style=`date +%Y%m%d`         # 能用但别用

# Docker 场景
container_id=$(docker create nginx:alpine)
docker start "$container_id"
```

### 2.6 环境变量

```bash
# export 让变量对子进程可见
export DOCKER_HOST=tcp://localhost:2375
# 之后启动的所有子进程都能访问 $DOCKER_HOST

# 临时 export（只对当前命令生效）
DOCKER_HOST=tcp://localhost:2375 docker ps

# 取消变量
unset DOCKER_HOST

# 只读变量
readonly API_KEY="abc123"
# API_KEY="def456"  →  报错：readonly variable
```

---

## 三、条件判断

### 3.1 if / elif / else

```bash
#!/bin/bash

# 基本结构
if [ 条件 ]; then
    命令
elif [ 条件 ]; then
    命令
else
    命令
fi

# 实战：检查 Docker 状态
if ! docker info > /dev/null 2>&1; then
    echo "错误: Docker daemon 未运行"
    exit 1
fi

# 实战：检查命令是否存在
if command -v docker &> /dev/null; then
    echo "Docker 已安装: $(docker --version)"
else
    echo "Docker 未安装"
    exit 1
fi
```

### 3.2 test 和 [ ]（等价写法）

```bash
# 以下三种写法等价：
test -f file.txt
[ -f file.txt ]
# [[ -f file.txt ]]    # bash 扩展版，推荐
```

**`[[ ]]` 比 `[ ]` 更好：**

1. 不需要对变量加双引号（防止空变量报错）
2. 支持 `&&` 和 `||`
3. 支持 正则匹配 `=~`
4. 支持 `< >` 字符串比较（不需要转义）

### 3.3 文件判断

```bash
#!/bin/bash

file="/var/run/docker.pid"

[ -e "$file" ]      # 文件存在（任何类型）
[ -f "$file" ]      # 存在且是普通文件
[ -d "$file" ]      # 存在且是目录
[ -L "$file" ]      # 存在且是符号链接
[ -s "$file" ]      # 存在且非空
[ -r "$file" ]      # 可读
[ -w "$file" ]      # 可写
[ -x "$file" ]      # 可执行

# 组合
[ -f "$file" -a -r "$file" ]     # 且（AND）
[ -f "$file" ] && [ -r "$file" ] # 同上，推荐这种写法
```

### 3.4 字符串判断

```bash
name="nginx"

[ -z "$name" ]           # 字符串为空
[ -n "$name" ]           # 字符串非空
[ "$name" = "nginx" ]    # 等于
[ "$name" != "redis" ]   # 不等于

# [[ ]] 支持的模式匹配
image="nginx:1.25-alpine"
if [[ $image == nginx* ]]; then
    echo "使用 nginx 镜像"
fi

if [[ $image =~ ^[a-z]+:[0-9] ]]; then
    echo "镜像格式正确"
fi
```

### 3.5 数字比较

```bash
count=5

[ "$count" -eq 5 ]      # 等于 (equal)
[ "$count" -ne 0 ]      # 不等于 (not equal)
[ "$count" -gt 3 ]      # 大于 (greater than)
[ "$count" -ge 5 ]      # 大于等于 (greater or equal)
[ "$count" -lt 10 ]     # 小于 (less than)
[ "$count" -le 5 ]      # 小于等于 (less or equal)

# 实战
running=$(docker ps -q | wc -l | tr -d ' ')
if [ "$running" -gt 10 ]; then
    echo "警告: 运行中容器超过 10 个"
fi
```

### 3.6 case — 多分支

```bash
#!/bin/bash
# 用法: ./manage.sh start|stop|restart|status

action=${1:-help}       # 默认值

case "$action" in
    start)
        echo "启动服务..."
        docker compose up -d
        ;;
    stop)
        echo "停止服务..."
        docker compose down
        ;;
    restart)
        echo "重启服务..."
        docker compose restart
        ;;
    status)
        docker compose ps
        ;;
    *)
        echo "用法: $0 {start|stop|restart|status}"
        exit 1
        ;;
esac
```

```bash
# 支持通配符
case "$filename" in
    *.tar.gz)  echo "gzip 压缩包" ;;
    *.tar.bz2) echo "bzip2 压缩包" ;;
    *.log)     echo "日志文件" ;;
    Dockerfile) echo "Docker 配置" ;;
    *)         echo "未知类型" ;;
esac
```

---

## 四、循环

### 4.1 for 循环

```bash
#!/bin/bash

# 遍历列表
for image in nginx redis postgres; do
    echo "拉取 $image..."
    docker pull "$image"
done

# 遍历数组
images=("nginx:alpine" "redis:alpine" "postgres:16-alpine")
for img in "${images[@]}"; do
    docker pull "$img"
done

# 遍历命令输出
for container in $(docker ps --format '{{.Names}}'); do
    echo "检查: $container"
    docker inspect --format='{{.State.Status}}' "$container"
done

# 遍历文件
for file in /var/log/*.log; do
    echo "处理: $file"
    gzip "$file"
done

# C 风格 for（少用，shell 不擅长数字循环）
for ((i=0; i<5; i++)); do
    echo "第 $i 次"
done
```

### 4.2 while 循环

```bash
#!/bin/bash

# 等待某个条件
echo "等待 Docker 就绪..."
while ! docker info &> /dev/null; do
    echo -n "."
    sleep 1
done
echo "Docker 已就绪"

# 读文件逐行处理
while IFS= read -r line; do
    echo "处理: $line"
done < containers.txt

# 带超时的等待
timeout=30
elapsed=0
while ! docker exec "$container" curl -s http://localhost:80/health &> /dev/null; do
    if [ "$elapsed" -ge "$timeout" ]; then
        echo "超时: 服务 $timeout 秒内未就绪"
        exit 1
    fi
    sleep 1
    elapsed=$((elapsed + 1))
done
echo "服务已就绪"
```

### 4.3 循环控制

```bash
# break — 跳出整个循环
for i in $(seq 1 10); do
    if [ "$i" -eq 5 ]; then
        break
    fi
    echo "$i"    # 输出 1 2 3 4
done

# continue — 跳过本次，继续下一次
for container in $(docker ps -aq); do
    status=$(docker inspect --format='{{.State.Status}}' "$container")
    if [ "$status" = "running" ]; then
        continue    # 跳过正在运行的
    fi
    echo "清理已停止的容器: $container"
    docker rm "$container"
done

# break n — 跳出 n 层循环
for a in 1 2 3; do
    for b in x y z; do
        if [ "$b" = "y" ]; then
            break 2    # 跳出两层
        fi
        echo "$a $b"
    done
done
# 输出: 1 x
```

---

## 五、函数

```bash
#!/bin/bash

# 定义
log_info() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [INFO] $*"
}

log_error() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ERROR] $*" >&2
}

# $* — 所有参数合为一个字符串
# $@ — 所有参数各自独立

# 调用
log_info "脚本开始执行"
log_error "文件未找到: /app/config.yml"
```

```bash
# 带返回值
is_container_running() {
    local name=$1           # local：局部变量，不污染全局
    local status
    status=$(docker inspect --format='{{.State.Status}}' "$name" 2>/dev/null)

    if [ "$status" = "running" ]; then
        return 0            # 0 = true（成功）
    else
        return 1            # 非0 = false（失败）
    fi
}

# 使用返回值（注意：函数的返回值是退出码，不是数据）
if is_container_running "nginx"; then
    echo "nginx 正在运行"
else
    echo "nginx 未运行"
fi

# 如果需要返回数据，用 stdout
get_container_ip() {
    docker inspect --format='{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"
}

ip=$(get_container_ip "nginx")
echo "nginx IP: $ip"
```

```bash
# 带默认参数
wait_for_service() {
    local host=${1:-localhost}
    local port=${2:-8080}
    local timeout=${3:-30}

    local count=0
    while ! timeout 1 bash -c "echo > /dev/tcp/$host/$port" 2>/dev/null; do
        count=$((count + 1))
        if [ "$count" -ge "$timeout" ]; then
            echo "超时: $host:$port 在 ${timeout}s 内未就绪"
            return 1
        fi
        sleep 1
    done
    echo "$host:$port 已就绪 (${count}s)"
    return 0
}
```

---

## 六、输入输出

### 6.1 echo

```bash
echo "普通输出"
echo -n "不换行"              # 不追加换行符
echo -e "支持转义\n第二行"     # 启用转义解释
echo -e "\033[31m红色\033[0m"  # ANSI 颜色

# 常用 ANSI 颜色
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'  # No Color

echo -e "${GREEN}成功${NC}: 容器已启动"
echo -e "${RED}失败${NC}: 端口冲突"
echo -e "${YELLOW}警告${NC}: 磁盘空间不足"
```

### 6.2 read — 读取用户输入

```bash
# 交互式输入
read -p "请输入容器名称: " name
echo "你输入了: $name"

# 带默认值
read -p "请输入端口 [8080]: " port
port=${port:-8080}

# 密码输入（不回显）
read -sp "请输入密码: " password
echo

# 限时输入
read -t 10 -p "10秒内输入: " answer

# 读取确认
read -p "确认删除？[y/N] " confirm
if [[ "$confirm" =~ ^[Yy]$ ]]; then
    docker rm -f "$container"
fi
```

### 6.3 printf — 格式化输出

```bash
# 比 echo 更可控
printf "容器: %-20s 状态: %-10s CPU: %5s%%\n" "nginx" "running" "2.3"
printf "容器: %-20s 状态: %-10s CPU: %5s%%\n" "redis" "running" "0.1"
printf "容器: %-20s 状态: %-10s CPU: %5s%%\n" "postgres" "stopped" "0.0"

# 输出：
# 容器: nginx                 状态: running    CPU:   2.3%
# 容器: redis                 状态: running    CPU:   0.1%
# 容器: postgres              状态: stopped    CPU:   0.0%

# 格式说明
# %-20s  — 左对齐，占 20 字符
# %5s    — 右对齐，占 5 字符
# %%     — 输出 % 本身
```

---

## 七、文本处理（脚本内）

### 7.1 awk

```bash
# 基本结构：awk '模式 {动作}'
# $1 $2 ... $n — 第 n 列，$0 — 整行
# NR — 行号，NF — 列数
# -F — 指定分隔符

# 提取列
echo "nginx:80 redis:6379" | awk '{print $2}'          # redis:6379
echo "nginx:80" | awk -F: '{print $1}'                  # nginx
echo "nginx:80" | awk -F: '{print $2}'                  # 80

# Docker 实用：解析 docker stats
docker stats --no-stream --format "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}" | \
    awk 'NR>1 {printf "%-20s CPU: %-6s MEM: %s\n", $1, $2, $3}'

# 过滤+计算
docker stats --no-stream --format "{{.MemUsage}}" | \
    awk -F/ '{gsub(/[^0-9.]/, "", $1); sum+=$1} END {printf "总内存: %.1f GB\n", sum/1024}'

# 条件
docker ps --format "{{.Names}} {{.Status}}" | \
    awk '$2 != "Up" {print $1, "异常"}'
```

### 7.2 sed

```bash
# 基本结构：sed '命令'
# -i — 直接修改文件（危险！先不加 -i 测试）
# -n — 只输出匹配行（配合 p）
# -e — 多个命令

# 替换（全局加 g，否则只替换每行第一个）
echo "docker docker" | sed 's/docker/podman/'          # podman docker
echo "docker docker" | sed 's/docker/podman/g'         # podman podman

# 删除行
sed '/^#/d' config.yml       # 删除注释行
sed '/^$/d' config.yml       # 删除空行
sed '1d' config.yml          # 删除第1行
sed '10,20d' config.yml      # 删除 10-20 行

# 只打印匹配行
sed -n '/error/p' app.log    # 只显示含 error 的行

# Docker 场景：批量修改配置
# 把所有 localhost 替换为容器名
sed -i 's/localhost/database/g' config.yml
```

### 7.3 jq — JSON 处理（Docker 必备）

```bash
# docker inspect 输出 JSON，jq 是处理 JSON 的利器
# 可能需要安装: apt install jq 或 brew install jq

# 获取单个字段
docker inspect nginx | jq '.[0].State.Status'
# "running"

# 获取 IP
docker inspect nginx | jq -r '.[0].NetworkSettings.IPAddress'
# -r: 输出原始字符串（不带引号）

# 提取多个字段
docker inspect nginx | jq '.[0] | {Status: .State.Status, IP: .NetworkSettings.IPAddress}'

# 遍历数组
docker inspect nginx redis | jq '.[] | {Name: .Name, Status: .State.Status}'

# 过滤
docker ps -a --format '{{.Names}}' | xargs docker inspect | \
    jq '[.[] | select(.State.Status == "running") | .Name]'

# 管道组合
docker inspect nginx | jq -r '.[0].Mounts[] | "\(.Source) → \(.Destination)"'
```

---

## 八、错误处理与调试

### 8.1 调试技巧

```bash
# 方法 1：调试模式（打印每条执行的命令）
bash -x script.sh           # 执行前打印每条命令
bash -v script.sh           # 执行前打印脚本原文
bash -xv script.sh          # 两个都开

# 方法 2：在脚本内局部开启
set -x                      # 从这里开始打印命令
docker pull nginx
set +x                      # 从这里停止打印

# 方法 3：errexit（遇到错误立即退出）
set -e                      # 任何命令返回非0就退出
# 注意：在 if、&&、|| 中的命令不受影响

# 方法 4：pipefail（管道中任一命令失败，整个管道失败）
set -o pipefail
docker logs container | grep error
# 如果 docker logs 失败，grep 不会掩盖错误

# 方法 5：nounset（引用未定义变量时报错）
set -u                      # 使用未定义变量时报错
echo "$UNDEFINED"           # 报错: UNDEFINED: unbound variable

# 推荐的脚本开头
#!/bin/bash
set -euo pipefail           # 三件套：错误退出 + 未定义报错 + 管道失败
IFS=$'\n\t'                 # 设置字段分隔符
```

### 8.2 trap — 信号捕获

```bash
#!/bin/bash
set -euo pipefail

# 捕获信号，执行清理
cleanup() {
    echo "清理中..."
    docker stop "$CONTAINER_NAME" 2>/dev/null || true
    rm -f "$LOCK_FILE"
    echo "清理完成"
}

trap cleanup EXIT            # 脚本正常退出或异常退出时执行
trap 'echo "收到 SIGINT (Ctrl+C)"' INT
trap 'echo "收到 SIGTERM"' TERM

CONTAINER_NAME="temp-$(date +%s)"
LOCK_FILE="/tmp/$CONTAINER_NAME.lock"

echo "启动容器: $CONTAINER_NAME"
docker run -d --name "$CONTAINER_NAME" nginx

# 模拟工作
sleep 60

# 脚本结束或被 Ctrl+C 时，cleanup() 会自动执行
```

### 8.3 自定义错误处理

```bash
#!/bin/bash
set -euo pipefail

# 封装错误处理
die() {
    echo "[$(date '+%H:%M:%S')] [FATAL] $*" >&2
    exit 1
}

warn() {
    echo "[$(date '+%H:%M:%S')] [WARN] $*" >&2
}

info() {
    echo "[$(date '+%H:%M:%S')] [INFO] $*"
}

# 带上下文的错误检查
require_cmd() {
    if ! command -v "$1" &> /dev/null; then
        die "需要 $1 但未找到，请先安装"
    fi
}

require_docker() {
    if ! docker info &> /dev/null; then
        die "Docker daemon 未运行"
    fi
}

# 使用
require_cmd docker
require_cmd jq
require_docker

info "开始部署..."

docker pull "$IMAGE" || die "拉取镜像失败: $IMAGE"

# || true：允许失败
docker rm -f old-container 2>/dev/null || true    # 容器不存在不算错
```

---

## 九、完整实战脚本

```bash
#!/bin/bash
set -euo pipefail

# ============================================================
# Docker 服务健康检查脚本
# 用法: ./health-check.sh [--timeout 30] [--verbose]
# ============================================================

# ---- 配置 ----
TIMEOUT=30
VERBOSE=false

# ---- 日志函数 ----
log()  { echo "[$(date '+%H:%M:%S')] $*"; }
warn() { echo "[$(date '+%H:%M:%S')] [WARN] $*" >&2; }

# ---- 参数解析 ----
while [[ $# -gt 0 ]]; do
    case "$1" in
        --timeout) TIMEOUT=$2; shift 2 ;;
        --verbose) VERBOSE=true; shift ;;
        -h|--help)
            echo "用法: $0 [--timeout 秒] [--verbose]"
            exit 0
            ;;
        *) die "未知参数: $1" ;;
    esac
done

# ---- 前置检查 ----
command -v docker &>/dev/null || die "Docker 未安装"
docker info &>/dev/null       || die "Docker daemon 未运行"

# ---- 函数 ----
check_container() {
    local name=$1
    local elapsed=0

    $VERBOSE && log "检查: $name"

    # 检查容器状态
    local status
    status=$(docker inspect --format='{{.State.Status}}' "$name" 2>/dev/null) \
        || { warn "$name: 不存在"; return 1; }

    [ "$status" = "running" ] || { warn "$name: $status (期望 running)"; return 1; }

    # 等待健康检查
    while true; do
        local health
        health=$(docker inspect --format='{{.State.Health.Status}}' "$name" 2>/dev/null) \
            || break    # 没有健康检查配置，跳过

        if [ "$health" = "healthy" ]; then
            $VERBOSE && log "$name: healthy"
            return 0
        elif [ "$health" = "unhealthy" ]; then
            warn "$name: unhealthy"
            return 1
        fi

        if [ "$elapsed" -ge "$TIMEOUT" ]; then
            warn "$name: 超时 (${TIMEOUT}s)"
            return 1
        fi

        sleep 2
        elapsed=$((elapsed + 2))
    done

    # 没有健康检查，检查进程
    local pid
    pid=$(docker inspect --format='{{.State.Pid}}' "$name")
    if [ "$pid" -gt 0 ]; then
        $VERBOSE && log "$name: 运行中 (PID $pid)"
        return 0
    fi

    warn "$name: 进程异常"
    return 1
}

# ---- 主流程 ----
failed=0
total=0

for container in $(docker ps --format '{{.Names}}'); do
    total=$((total + 1))
    if ! check_container "$container"; then
        failed=$((failed + 1))
    fi
done

echo ""
log "结果: $((total - failed))/$total 通过"
[ "$failed" -eq 0 ] || exit 1
```

---

## 十、Shell 脚本速查表

| 语法 | 含义 | 示例 |
|------|------|------|
| `$var / ${var}` | 变量展开 | `${name:-default}` |
| `$(cmd)` | 命令替换 | `$(docker ps -q)` |
| `$((expr))` | 算术运算 | `$((a + 1))` |
| `$?` | 上一个退出码 | `if [ $? -eq 0 ]` |
| `$1 $@ $#` | 脚本参数 | `$0 = 脚本名` |
| `[ 条件 ]` | 测试 | `[ -f file ]` |
| `[[ 条件 ]]` | 增强测试（推荐） | `[[ $x =~ ^a ]]` |
| `if/elif/else/fi` | 条件分支 | — |
| `case/esac` | 多分支匹配 | `case "$1" in start;; esac` |
| `for/do/done` | 遍历循环 | `for f in *.log; do` |
| `while/do/done` | 条件循环 | `while true; do` |
| `break / continue` | 循环控制 | `break 2` |
| `func() { }` | 函数定义 | `log() { echo "$*"; }` |
| `local var=val` | 局部变量 | 函数内使用 |
| `set -euo pipefail` | 严格模式 | 脚本开头推荐 |
| `trap` | 信号捕获 | `trap cleanup EXIT` |
| `>&2` | 重定向到 stderr | 错误信息输出 |
| `2>/dev/null` | 丢弃错误输出 | 静默执行 |

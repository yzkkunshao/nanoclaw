# SQLite 知识笔记

## better-sqlite3 vs 异步 sqlite3 库

两者的区别**仅在 API 层面**，底层操作的是同一种 SQLite 数据库文件，没有区别。

### 核心要点

1. **API 模式不同**：`better-sqlite3` 是同步阻塞调用，`sqlite3`（如 `sql.js` 或 `sqlite3` npm 包）是异步回调/Promise。同步 API 更简单直接，不需要 async/await 链。
2. **性能特征不同**：`better-sqlite3` 通过原生 C++ binding 直接调用 SQLite C API，避免了异步调度的开销（事件循环跳转、Promise 创建等）。在大量小查询场景下，同步方式反而更快。代价是查询期间会阻塞 Node.js 事件循环。
3. **数据库文件完全兼容**：两者生成的 `.db` 文件格式相同，可以互相读写。锁机制、事务语义、数据类型等都由 SQLite 引擎本身决定，与上层 binding 无关。

### 选择建议

- 单进程、I/O 不密集的场景（如 NanoClaw）：`better-sqlite3` 更合适，代码简洁、性能好
- 需要高并发不阻塞事件循环的场景：用异步库

---

## 外键（Foreign Key）

### 什么是外键

外键（Foreign Key）是表中的一个列（或列组合），其值**引用另一个表的主键**，用于建立表与表之间的关联关系。

```sql
-- groups 表
CREATE TABLE groups (id INTEGER PRIMARY KEY, name TEXT);

-- messages 表中 group_id 是外键，引用 groups.id
CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  content TEXT,
  group_id INTEGER REFERENCES groups(id)
);
```

### 作用

1. **数据完整性**：确保 `messages.group_id` 的值在 `groups.id` 中一定存在，不会出现孤立记录
2. **级联操作**：删除 `group` 时可以自动清理关联的 `messages`（`ON DELETE CASCADE`），避免手动维护
3. **明确关系语义**：让数据库 schema 自文档化，一眼就能看出表之间的关联

### 注意事项

1. **SQLite 默认不启用外键检查**，需要手动开启：

   ```sql
   PRAGMA foreign_keys = ON;
   ```

   每个连接都要设置，`better-sqlite3` 中通常在初始化时调用一次。

2. **性能开销**：每次 INSERT/UPDATE/DELETE 都要检查外键约束，写入性能会有小幅下降，数据量越大越明显。

3. **循环引用风险**：A 表引用 B 表，B 表又引用 A 表，会导致插入顺序问题——两个表互相依赖，谁先插入都不行。设计时尽量避免。

4. **迁移困难**：已有数据添加外键约束时，必须先清理不满足约束的脏数据，否则迁移会失败。

5. **ORM 的坑**：部分 ORM（如旧版 Sequelize）不会自动开启外键检查，或者生成的外键操作与你的预期不一致，需要手动验证。

---

## SQL 入门：用 `src/db.ts` 学 SQL

> 以下内容基于项目 `src/db.ts` 中的真实 SQL 语法，面向 SQL 零基础读者。

### 一、什么是 SQL？

SQL（Structured Query Language）是和数据库"对话"的语言。你可以把它想象成在跟一个超级表格软件（Excel）下指令：建表、插数据、查数据、改数据、删数据。

本项目用的是 **SQLite** —— 一个轻量级数据库，所有数据存在一个 `.db` 文件里。

### 二、建表 —— `CREATE TABLE`

一切从"建表"开始。表就像 Excel 的工作表，有列名和类型。

**例 1：最简单的表**（第 63-67 行）

```sql
CREATE TABLE IF NOT EXISTS chats (
  jid TEXT PRIMARY KEY,
  name TEXT,
  last_message_time TEXT,
  channel TEXT,
  is_group INTEGER DEFAULT 0
);
```

逐行解释：

| 语法 | 含义 |
|------|------|
| `CREATE TABLE` | 创建一张新表 |
| `IF NOT EXISTS` | 如果表已经存在就跳过，不会报错 |
| `jid TEXT` | 一列叫 `jid`，类型是文本（字符串） |
| `PRIMARY KEY` | 主键 = 这列的值不能重复，相当于"身份证号" |
| `INTEGER DEFAULT 0` | 整数类型，不填时默认值为 0 |

**例 2：多列联合主键 + 外键**（第 69-79 行）

```sql
CREATE TABLE IF NOT EXISTS messages (
  id TEXT,
  chat_jid TEXT,
  sender TEXT,
  content TEXT,
  PRIMARY KEY (id, chat_jid),        -- 两个列合起来做主键
  FOREIGN KEY (chat_jid) REFERENCES chats(jid)  -- 外键约束
);
```

- **`PRIMARY KEY (id, chat_jid)`**：不是单列做主键，而是 `id + chat_jid` 的组合必须唯一。比如消息 ID 在不同群聊中可能重复，但"消息ID + 群聊ID"一定唯一。
- **`FOREIGN KEY`**：外键，意思是 `chat_jid` 的值必须在 `chats` 表的 `jid` 列中存在。保证数据完整性——不会出现一条消息指向一个不存在的群聊。

**例 3：自增主键**（第 93-101 行）

```sql
CREATE TABLE IF NOT EXISTS task_run_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  ...
);
```

- **`AUTOINCREMENT`**：每次插入新行时，`id` 自动 +1，不需要你手动指定。适合做日志序号。

### 三、建索引 —— `CREATE INDEX`

索引就像书的目录，让查询更快。

```sql
CREATE INDEX IF NOT EXISTS idx_timestamp ON messages(timestamp);
CREATE INDEX IF NOT EXISTS idx_next_run ON scheduled_tasks(next_run);
```

- `idx_timestamp`：索引名（随便取）
- `ON messages(timestamp)`：在 `messages` 表的 `timestamp` 列上建索引

没有索引时，数据库要逐行扫描（全表扫描）；有索引后，可以直接跳到目标行，类似从翻整本书变成查目录。

### 四、改表结构 —— `ALTER TABLE`

项目升级时需要给旧表加新列（第 110-180 行的迁移逻辑）：

```sql
ALTER TABLE scheduled_tasks ADD COLUMN context_mode TEXT DEFAULT 'isolated'
```

就是在已有的 `scheduled_tasks` 表上加一个新列 `context_mode`，默认值为 `'isolated'`。

代码中用 `try/catch` 包裹，因为如果列已经存在，`ALTER TABLE` 会报错，`catch` 让它静默跳过。

### 五、插入数据 —— `INSERT`

**例 1：基本插入**（第 263 行）

```sql
INSERT INTO scheduled_tasks (id, group_folder, chat_jid, prompt, ...)
VALUES (?, ?, ?, ?, ...)
```

- `INSERT INTO 表名 (列1, 列2, ...) VALUES (值1, 值2, ...)`
- `?` 是**参数占位符**，实际值由代码传入（防 SQL 注入）

**例 2：存在则替换**（第 387 行）

```sql
INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)
```

- `OR REPLACE`：如果主键冲突（这行已存在），就替换整行。相当于"插入或更新"。

**例 3：冲突时部分更新**（第 202 行）

```sql
INSERT INTO chats (jid, name, last_message_time, channel, is_group)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(jid) DO UPDATE SET
  name = excluded.name,
  last_message_time = MAX(last_message_time, excluded.last_message_time)
```

这是 SQLite 的高级语法：
- `ON CONFLICT(jid)`：当 `jid` 主键冲突时
- `DO UPDATE SET`：执行更新而不是报错
- `excluded.name`：指"你刚想插入的那个值"
- `MAX(last_message_time, excluded.last_message_time)`：取现有值和新值中更大的那个——保证时间戳只往前走

### 六、查询数据 —— `SELECT`

这是 SQL 最常用的操作。

**例 1：查询单行**（第 375 行）

```sql
SELECT value FROM router_state WHERE key = ?
```

- `SELECT value`：只要 `value` 这一列
- `FROM router_state`：从 `router_state` 表
- `WHERE key = ?`：条件：`key` 列等于传入的参数

**例 2：查询全部并排序**（第 237 行）

```sql
SELECT jid, name, last_message_time, channel, is_group
FROM chats
ORDER BY last_message_time DESC
```

- `ORDER BY ... DESC`：按 `last_message_time` 降序排列（最新的在前）

**例 3：多条件过滤**（第 279 行）

```sql
SELECT id, chat_jid, sender, sender_name, content, timestamp
FROM messages
WHERE timestamp > ? AND chat_jid IN (?, ?, ...)
  AND is_bot_message = 0 AND content NOT LIKE ?
  AND content != '' AND content IS NOT NULL
ORDER BY timestamp DESC
LIMIT ?
```

逐个条件拆解：

| 条件 | 含义 |
|------|------|
| `timestamp > ?` | 时间戳大于某个值 |
| `chat_jid IN (?, ?, ?)` | 群聊 ID 在给定的列表中 |
| `is_bot_message = 0` | 不是机器人消息 |
| `content NOT LIKE ?` | 内容不匹配某个模式（`%` 是通配符） |
| `content != ''` | 内容不为空字符串 |
| `content IS NOT NULL` | 内容不为 NULL |
| `LIMIT ?` | 最多返回多少行 |

**例 4：子查询 + 聚合**（第 313 行）

```sql
SELECT MAX(timestamp) as ts FROM messages
WHERE chat_jid = ? AND (is_bot_message = 1 OR content LIKE ?)
```

- `MAX(timestamp)`：聚合函数，取最大值（即最新时间）
- `as ts`：给结果列取个别名

**例 5：分页子查询**（第 286 行）

```sql
SELECT * FROM (
  SELECT ... FROM messages
  WHERE ... ORDER BY timestamp DESC LIMIT ?
) ORDER BY timestamp
```

内层先取最新的 N 条（倒序），外层再按时间正序排列。效果：拿到"最近的 N 条消息，按时间先后排序"。

### 七、更新数据 —— `UPDATE`

**例 1：简单更新**（第 133 行）

```sql
UPDATE messages SET is_bot_message = 1 WHERE content LIKE ?
```

把所有 `content` 匹配指定模式的行的 `is_bot_message` 设为 1。

**例 2：动态更新**（第 357 行）

```sql
UPDATE scheduled_tasks SET ${fields.join(', ')} WHERE id = ?
```

`fields` 是代码动态拼出来的，比如 `prompt = ?, next_run = ?`。这是代码层面的灵活性，SQL 本身是静态的。

**例 3：带条件判断的更新**（第 373 行）

```sql
UPDATE scheduled_tasks
SET next_run = ?, last_run = ?, last_result = ?,
    status = CASE WHEN ? IS NULL THEN 'completed' ELSE status END
WHERE id = ?
```

- `CASE WHEN ... THEN ... ELSE ... END`：SQL 的 if/else。如果 `next_run` 为空，就把状态设为 `'completed'`，否则保持原状态。

### 八、删除数据 —— `DELETE`

```sql
DELETE FROM task_run_logs WHERE task_id = ?
DELETE FROM scheduled_tasks WHERE id = ?
```

先删子表（日志），再删主表（任务）—— 因为有外键约束，顺序不能反。

### 九、SQL 速查表

| 操作 | 关键字 | 本文示例 |
|------|--------|----------|
| 建表 | `CREATE TABLE` | `CREATE TABLE IF NOT EXISTS chats (...)` |
| 建索引 | `CREATE INDEX` | `CREATE INDEX idx_timestamp ON messages(timestamp)` |
| 改表 | `ALTER TABLE ... ADD COLUMN` | 加 `context_mode` 列 |
| 插入 | `INSERT INTO ... VALUES` | `INSERT INTO chats (jid, name) VALUES (?, ?)` |
| 插入或替换 | `INSERT OR REPLACE` | `INSERT OR REPLACE INTO sessions (...)` |
| 插入或更新 | `INSERT ... ON CONFLICT DO UPDATE` | `storeChatMetadata` 中的冲突处理 |
| 查询 | `SELECT ... FROM ... WHERE` | `SELECT * FROM messages WHERE chat_jid = ?` |
| 排序 | `ORDER BY ... DESC` | `ORDER BY timestamp DESC` |
| 限制行数 | `LIMIT` | `LIMIT 200` |
| 聚合 | `MAX()`, `COUNT()` | `SELECT MAX(timestamp)` |
| 更新 | `UPDATE ... SET ... WHERE` | `UPDATE messages SET is_bot_message = 1` |
| 删除 | `DELETE FROM ... WHERE` | `DELETE FROM sessions WHERE group_folder = ?` |
| 条件判断 | `CASE WHEN ... THEN ... ELSE` | 任务完成时设状态为 `'completed'` |
| 通配符 | `LIKE`, `NOT LIKE` | `content LIKE 'prefix:%'`（`%` 匹配任意字符） |

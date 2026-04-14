# SQLite API 使用方法（基于 better-sqlite3）

> 结合 NanoClaw 项目 `src/db.ts` 实例讲解

---

## 一、库选择与初始化

NanoClaw 使用 **`better-sqlite3`**，这是一个同步的、高性能的 SQLite3 绑定库。

### 1.1 导入与创建数据库

```ts
import Database from 'better-sqlite3';
```

两种创建方式：

```ts
// 文件数据库 — 生产环境使用，数据持久化到磁盘
db = new Database(dbPath);           // db.ts:166

// 内存数据库 — 测试专用，进程退出即丢失
db = new Database(':memory:');       // db.ts:175
```

初始化时确保目录存在：

```ts
fs.mkdirSync(path.dirname(dbPath), { recursive: true }); // db.ts:164
```

---

## 二、Schema 定义 — `db.exec()`

`exec()` 用于**执行多条 SQL 语句**，不需要返回值。适合建表、建索引等 DDL 操作。

```ts
database.exec(`
  CREATE TABLE IF NOT EXISTS chats (...);
  CREATE TABLE IF NOT EXISTS messages (...);
  CREATE INDEX IF NOT EXISTS idx_timestamp ON messages(timestamp);
  -- 可以一次写多张表、多个索引
`);
```

### 关键 SQL 特性一览

| 特性 | 示例 |
|------|------|
| **复合主键** | `PRIMARY KEY (id, chat_jid)` — db.ts:35 |
| **外键约束** | `FOREIGN KEY (chat_jid) REFERENCES chats(jid)` — db.ts:36 |
| **自增主键** | `id INTEGER PRIMARY KEY AUTOINCREMENT` — db.ts:57 |
| **索引** | `CREATE INDEX IF NOT EXISTS idx_status ON scheduled_tasks(status)` — db.ts:54 |
| **复合索引** | `CREATE INDEX IF NOT EXISTS idx_task_run_logs ON task_run_logs(task_id, run_at)` — db.ts:66 |

---

## 三、Schema 迁移 — `ALTER TABLE` + try/catch

这是 better-sqlite3 项目中非常经典的手动迁移模式：

```ts
// db.ts:88-94
try {
  database.exec(`ALTER TABLE scheduled_tasks ADD COLUMN context_mode TEXT DEFAULT 'isolated'`);
} catch {
  /* column already exists — 忽略错误 */
}
```

**原理**：SQLite 不支持 `ADD COLUMN IF NOT EXISTS`，所以用 try/catch 兜底。列已存在时 `ALTER TABLE` 会抛错，catch 住即可。

迁移后还可以做**数据回填**（backfill）：

```ts
// db.ts:109-111 — 标记历史机器人消息
database
  .prepare(`UPDATE messages SET is_bot_message = 1 WHERE content LIKE ?`)
  .run(`${ASSISTANT_NAME}:%`);
```

---

## 四、核心 API — `prepare()` + `.run()` / `.get()` / `.all()`

这是 better-sqlite3 的**三个核心方法**，全部基于预编译语句（prepared statement）。

### 4.1 `.run()` — 执行写操作（INSERT/UPDATE/DELETE）

返回 `{ changes, lastInsertRowid }`，不返回查询数据。

```ts
// db.ts:287-301 — 插入消息
db.prepare(
  `INSERT OR REPLACE INTO messages (...) VALUES (?, ?, ?, ...)`
).run(msg.id, msg.chat_jid, msg.sender, ...);
```

**参数绑定**：`?` 占位符按顺序对应 `.run()` 的参数，**自动防 SQL 注入**。

### 4.2 `.get()` — 查询单行

返回一个对象或 `undefined`。

```ts
// db.ts:430-433 — 按ID查任务
return db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
  | ScheduledTask
  | undefined;
```

```ts
// db.ts:266-269 — 查键值对
const row = db
  .prepare(`SELECT last_message_time FROM chats WHERE jid = '__group_sync__'`)
  .get() as { last_message_time: string } | undefined;
return row?.last_message_time || null;
```

### 4.3 `.all()` — 查询所有匹配行

返回对象数组。

```ts
// db.ts:249-258 — 获取所有聊天
return db.prepare(`
  SELECT jid, name, last_message_time, channel, is_group
  FROM chats ORDER BY last_message_time DESC
`).all() as ChatInfo[];
```

带参数的 `.all()`：

```ts
// db.ts:356-358 — 动态 IN 查询
const rows = db.prepare(sql).all(lastTimestamp, ...jids, `${botPrefix}:%`, limit);
```

---

## 五、高级 SQL 模式

### 5.1 Upsert — `ON CONFLICT DO UPDATE`

存在则更新，不存在则插入（db.ts:200-209）：

```ts
INSERT INTO chats (jid, name, last_message_time, channel, is_group) VALUES (?, ?, ?, ?, ?)
ON CONFLICT(jid) DO UPDATE SET
  name = excluded.name,
  last_message_time = MAX(last_message_time, excluded.last_message_time),
  channel = COALESCE(excluded.channel, channel),
  is_group = COALESCE(excluded.is_group, is_group)
```

要点：
- `ON CONFLICT(jid)` 指定冲突字段（主键/唯一约束）
- `excluded.` 引用本次 INSERT 试图写入的值
- `COALESCE(excluded.channel, channel)` — 新值为 NULL 时保留旧值
- `MAX(last_message_time, excluded.last_message_time)` — 取较新的时间戳

### 5.2 `INSERT OR REPLACE`

更简单的 upsert，直接覆盖整行（db.ts:561-563）：

```ts
db.prepare('INSERT OR REPLACE INTO router_state (key, value) VALUES (?, ?)')
  .run(key, value);
```

**注意**：`INSERT OR REPLACE` 会**先 DELETE 再 INSERT**，触发器会受影响。`ON CONFLICT DO UPDATE` 更安全。

### 5.3 动态 IN 子句

处理动态数量的参数（db.ts:339-358）：

```ts
// 生成 ?,?,? 这样的占位符
const placeholders = jids.map(() => '?').join(',');
const sql = `... WHERE chat_jid IN (${placeholders}) ...`;

// 展开参数
.all(lastTimestamp, ...jids, `${botPrefix}:%`, limit)
```

### 5.4 动态 UPDATE 字段

根据传入的字段动态构建 UPDATE（db.ts:464-497）：

```ts
const fields: string[] = [];
const values: unknown[] = [];

if (updates.prompt !== undefined) {
  fields.push('prompt = ?');
  values.push(updates.prompt);
}
// ... 其他字段

values.push(id);  // WHERE 条件的参数放最后
db.prepare(`UPDATE scheduled_tasks SET ${fields.join(', ')} WHERE id = ?`)
  .run(...values);
```

### 5.5 子查询 + 重排序

先取最新 N 条，再按时间正序排列（db.ts:343-354）：

```sql
SELECT * FROM (
  SELECT ... FROM messages
  WHERE ... ORDER BY timestamp DESC LIMIT ?
) ORDER BY timestamp   -- 外层重新正序排列
```

### 5.6 条件更新 — `CASE WHEN`

在 SQL 中做条件判断（db.ts:525-531）：

```ts
SET status = CASE WHEN ? IS NULL THEN 'completed' ELSE status END
```

当 `nextRun` 为 NULL（一次性任务）时标记为完成，否则保持原状态。

---

## 六、API 方法速查表

| 方法 | 返回值 | 用途 | 项目示例 |
|------|--------|------|----------|
| `db.exec(sql)` | 无 | 批量执行 DDL/DML | Schema 创建 db.ts:18 |
| `stmt.run(...params)` | `{ changes, lastInsertRowid }` | 写操作 | 插入/更新/删除 |
| `stmt.get(...params)` | `object \| undefined` | 查单行 | 按 ID 查询 db.ts:431 |
| `stmt.all(...params)` | `object[]` | 查多行 | 列表查询 db.ts:257 |
| `db.close()` | 无 | 关闭连接 | 测试清理 db.ts:181 |

---

## 七、项目中的设计模式总结

1. **模块级单例**：`let db` 在模块顶层声明，`initDatabase()` 只调用一次
2. **Prepare 每次创建**：没有缓存 prepared statement（better-sqlite3 内部有缓存机制，性能无忧）
3. **类型断言**：用 `as Type` 将返回行映射为 TypeScript 类型
4. **布尔转整数**：SQLite 没有 BOOLEAN，用 `1/0` 存储，应用层转换
5. **JSON 存储复杂类型**：`container_config TEXT` 存 JSON 字符串，读取时 `JSON.parse()`
6. **防御性查询**：外键关联的删除先清子表再清主表（db.ts:501-503）

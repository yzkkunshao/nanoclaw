/**
 * Feishu (Lark) Channel for NanoClaw
 * 使用飞书开放平台 SDK 的 WebSocket 长连接模式接收和发送消息
 */
import * as lark from '@larksuiteoapi/node-sdk';
import { registerChannel } from './registry.js';
import type { ChannelOpts } from './registry.js';
import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import type { Channel, NewMessage } from '../types.js';

// 从 .env 读取飞书凭证
const envConfig = readEnvFile([
  'FEISHU_APP_ID',
  'FEISHU_APP_SECRET',
  'FEISHU_ENCRYPT_KEY',
  'FEISHU_VERIFICATION_TOKEN',
]);

const FEISHU_APP_ID =
  process.env.FEISHU_APP_ID || envConfig.FEISHU_APP_ID || '';
const FEISHU_APP_SECRET =
  process.env.FEISHU_APP_SECRET || envConfig.FEISHU_APP_SECRET || '';

// JID 格式前缀
const JID_PREFIX = 'fs:';

class FeishuChannel implements Channel {
  name = 'feishu';
  private client: lark.Client | null = null;
  private wsClient: lark.WSClient | null = null;
  private connected = false;
  private onMessage: ChannelOpts['onMessage'] | null = null;
  private onChatMetadata: ChannelOpts['onChatMetadata'] | null = null;
  private getRegisteredGroups: ChannelOpts['registeredGroups'] | null = null;

  async connect(): Promise<void> {
    if (this.connected) return;
    if (!FEISHU_APP_ID || !FEISHU_APP_SECRET) {
      logger.warn(
        '[Feishu] Missing FEISHU_APP_ID or FEISHU_APP_SECRET, skipping',
      );
      return;
    }

    // 创建飞书 API 客户端（用于发送消息和查询聊天信息）
    this.client = new lark.Client({
      appId: FEISHU_APP_ID,
      appSecret: FEISHU_APP_SECRET,
    });

    // 启动 WebSocket 长连接
    try {
      const eventDispatcher = new lark.EventDispatcher({
        encryptKey:
          process.env.FEISHU_ENCRYPT_KEY || envConfig.FEISHU_ENCRYPT_KEY || '',
        verificationToken:
          process.env.FEISHU_VERIFICATION_TOKEN ||
          envConfig.FEISHU_VERIFICATION_TOKEN ||
          '',
      });

      // 注册消息接收事件
      eventDispatcher.register({
        'im.message.receive_v1': async (data) => {
          await this.handleMessageReceive(data);
        },
      });

      this.wsClient = new lark.WSClient({
        appId: FEISHU_APP_ID,
        appSecret: FEISHU_APP_SECRET,
      });

      await this.wsClient.start({ eventDispatcher });
      this.connected = true;
      logger.info('[Feishu] Connected via WebSocket long connection');
    } catch (err) {
      logger.error({ err }, '[Feishu] WebSocket connection failed');
    }
  }

  private async handleMessageReceive(data: {
    sender: {
      sender_id?: { open_id?: string };
      sender_type: string;
    };
    message: {
      message_id: string;
      chat_id: string;
      message_type: string;
      content: string;
      create_time: string;
    };
  }): Promise<void> {
    if (!this.onMessage) return;

    const { sender, message } = data;
    const openId = sender.sender_id?.open_id || '';

    // 过滤 bot 自己发送的消息
    if (sender.sender_type === 'app') return;

    // 解析消息内容
    let content = '';
    if (message.message_type === 'text') {
      try {
        const parsed = JSON.parse(message.content);
        content = parsed.text || '';
      } catch {
        content = message.content || '';
      }
    } else {
      content = `[${message.message_type} message]`;
    }

    const jid = `${JID_PREFIX}${message.chat_id}`;

    const msg: NewMessage = {
      id: message.message_id,
      chat_jid: jid,
      sender: openId,
      sender_name: 'User',
      content,
      timestamp: new Date(parseInt(message.create_time) * 1000).toISOString(),
      is_bot_message: false,
    };

    this.onMessage(jid, msg);

    // 同步聊天元数据
    if (this.onChatMetadata) {
      const chatInfo = await this.getChatInfo(message.chat_id);
      this.onChatMetadata(
        jid,
        msg.timestamp,
        chatInfo?.name,
        'feishu',
        chatInfo?.isGroup,
      );
    }
  }

  private async getChatInfo(
    chatId: string,
  ): Promise<{ name: string; isGroup: boolean } | null> {
    if (!this.client) return null;
    try {
      const res = await this.client.im.chat.get({
        path: { chat_id: chatId },
      });
      if (res.code === 0 && res.data) {
        return {
          name: res.data.name || 'Unknown',
          isGroup: res.data.chat_type !== 'p2p',
        };
      }
    } catch (err) {
      logger.debug({ chatId, err }, '[Feishu] Failed to get chat info');
    }
    return null;
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    if (!this.connected || !this.client) {
      logger.warn('[Feishu] Cannot send message: not connected');
      return;
    }

    const chatId = jid.replace(new RegExp(`^${JID_PREFIX}`), '');

    try {
      const response = await this.client.im.message.create({
        data: {
          receive_id: chatId,
          msg_type: 'text',
          content: JSON.stringify({ text }),
        },
        params: {
          receive_id_type: 'chat_id',
        },
      });

      if (response.code !== 0) {
        logger.error(
          { chatId, code: response.code, msg: response.msg },
          '[Feishu] Failed to send message',
        );
      }
    } catch (err) {
      logger.error({ jid, err }, '[Feishu] Error sending message');
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith(JID_PREFIX);
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    try {
      this.wsClient?.close({ force: true });
    } catch {
      // 忽略关闭时的错误
    }
    this.wsClient = null;
    this.client = null;
    logger.info('[Feishu] Disconnected');
  }

  // 设置回调（由 NanoClaw core 在创建 channel 时调用）
  setupCallbacks(opts: ChannelOpts): void {
    this.onMessage = opts.onMessage;
    this.onChatMetadata = opts.onChatMetadata;
    this.getRegisteredGroups = opts.registeredGroups;
  }
}

// 注册飞书 channel（模块导入时自动执行）
registerChannel('feishu', (opts: ChannelOpts): Channel | null => {
  if (!FEISHU_APP_ID || !FEISHU_APP_SECRET) {
    return null;
  }

  const channel = new FeishuChannel();
  channel.setupCallbacks(opts);
  return channel;
});

logger.info('[Feishu] Channel registered');

import { EmbedlyErrors, formatLog, getErrorContext } from "@embedly/logging";
import { createClient } from "redis";

const MESSAGE_CACHE_TTL_SECONDS = Number(process.env.MESSAGE_CACHE_TTL_SECONDS ?? 60 * 60 * 24);
const CACHE_URL = process.env.CACHE_URL ?? "redis://localhost:6379";

const READ_MESSAGE = `
local raw = redis.call('GET', KEYS[1])
local entry = raw and cjson.decode(raw) or {botMessageIds = {}}
assert(type(entry) == 'table' and type(entry.botMessageIds) == 'table', 'Invalid source message cache entry')
for key, id in pairs(entry.botMessageIds) do
  assert(type(key) == 'number' and type(id) == 'string', 'Invalid bot message ID')
end
local indexes = entry.botMessageIndexes or {}
assert(type(indexes) == 'table', 'Invalid bot message indexes')
for _, index in pairs(indexes) do
  assert(type(index) == 'number' and index >= 0 and index == math.floor(index), 'Invalid bot message index')
end
`;

interface SourceMessageCache {
  botMessageIds: string[];
  botMessageIndexes?: Record<string, number | undefined>;
}

export class MessageCache {
  private constructor(private readonly client: ReturnType<typeof createClient>) {}

  public static async connect() {
    const client = createClient({ url: CACHE_URL });
    client.on("error", (error) => {
      console.error(
        formatLog("error", EmbedlyErrors.MessageCacheFailed, {
          ...getErrorContext(error),
        }),
      );
    });
    await client.connect();
    return new MessageCache(client);
  }

  public async save(
    sourceMessageId: string,
    botMessageId: string,
    authorId: string,
    requestIndex: number,
  ) {
    const messageKey = this.getSourceMessageKey(sourceMessageId);
    const authorKey = this.getBotMessageAuthorKey(botMessageId);
    const sourceKey = this.getBotMessageSourceKey(botMessageId);
    await this.client.eval(
      `${READ_MESSAGE}
      local found = false
      for _, id in ipairs(entry.botMessageIds) do
        if id == ARGV[1] then found = true end
      end
      if not found then table.insert(entry.botMessageIds, ARGV[1]) end
      indexes[ARGV[1]] = tonumber(ARGV[2])
      entry.botMessageIndexes = indexes
      redis.call('SET', KEYS[1], cjson.encode(entry), 'EX', ARGV[3])
      redis.call('SET', KEYS[2], ARGV[4], 'EX', ARGV[3])
      redis.call('SET', KEYS[3], ARGV[5], 'EX', ARGV[3])
      return 1
    `,
      {
        keys: [messageKey, authorKey, sourceKey],
        arguments: [
          botMessageId,
          String(requestIndex),
          String(MESSAGE_CACHE_TTL_SECONDS),
          authorId,
          sourceMessageId,
        ],
      },
    );
  }

  public async getOriginalAuthorId(botMessageId: string) {
    return await this.client.get(this.getBotMessageAuthorKey(botMessageId));
  }

  public async removeBotMessage(botMessageId: string) {
    const sourceMessageId = await this.client.get(this.getBotMessageSourceKey(botMessageId));
    const keys = [
      this.getBotMessageAuthorKey(botMessageId),
      this.getBotMessageSourceKey(botMessageId),
    ];

    if (!sourceMessageId) {
      await this.client.del(keys);
      return;
    }

    await this.client.eval(
      `${READ_MESSAGE}
      for i = #entry.botMessageIds, 1, -1 do
        if entry.botMessageIds[i] == ARGV[1] then table.remove(entry.botMessageIds, i) end
      end
      indexes[ARGV[1]] = nil
      entry.botMessageIndexes = indexes
      if #entry.botMessageIds == 0 then
        redis.call('DEL', KEYS[1])
      else
        redis.call('SET', KEYS[1], cjson.encode(entry), 'KEEPTTL')
      end
      redis.call('DEL', KEYS[2], KEYS[3])
      return 1
    `,
      {
        keys: [this.getSourceMessageKey(sourceMessageId), ...keys],
        arguments: [botMessageId],
      },
    );
  }

  public async getBotMessageIds(sourceMessageId: string) {
    const sourceMessage = await this.getSourceMessage(sourceMessageId);
    return sourceMessage?.botMessageIds ?? [];
  }

  public async getBotMessages(sourceMessageId: string) {
    const sourceMessage = await this.getSourceMessage(sourceMessageId);
    if (!sourceMessage) return [];

    return sourceMessage.botMessageIds.map((id) => ({
      id,
      requestIndex: sourceMessage.botMessageIndexes?.[id],
    }));
  }

  public async clearBotMessageIndexes(sourceMessageId: string) {
    await this.client.eval(
      `${READ_MESSAGE}
      if not raw then return 0 end
      entry.botMessageIndexes = nil
      redis.call('SET', KEYS[1], cjson.encode(entry), 'KEEPTTL')
      return 1
    `,
      { keys: [this.getSourceMessageKey(sourceMessageId)], arguments: [] },
    );
  }

  public async close() {
    await this.client.close();
  }

  private async getSourceMessage(sourceMessageId: string): Promise<SourceMessageCache | null> {
    const raw = await this.client.get(this.getSourceMessageKey(sourceMessageId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    /* oxlint-disable anti-slop/no-runtime-typeof -- External cache data needs runtime validation. */
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("botMessageIds" in parsed) ||
      !Array.isArray(parsed.botMessageIds) ||
      !parsed.botMessageIds.every((id) => typeof id === "string")
    ) {
      throw new Error("Invalid source message cache entry");
    }
    const botMessageIndexes: SourceMessageCache["botMessageIndexes"] = {};
    if ("botMessageIndexes" in parsed && parsed.botMessageIndexes !== undefined) {
      if (
        !parsed.botMessageIndexes ||
        typeof parsed.botMessageIndexes !== "object" ||
        Array.isArray(parsed.botMessageIndexes)
      ) {
        throw new Error("Invalid bot message indexes");
      }
      for (const [id, index] of Object.entries(parsed.botMessageIndexes)) {
        if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
          throw new Error("Invalid bot message index");
        }
        botMessageIndexes[id] = index;
      }
    }
    /* oxlint-enable anti-slop/no-runtime-typeof */
    return { botMessageIds: parsed.botMessageIds, botMessageIndexes };
  }

  private getSourceMessageKey(messageId: string) {
    return `embedly:message:${messageId}`;
  }

  private getBotMessageAuthorKey(messageId: string) {
    return `embedly:bot-author:${messageId}`;
  }

  private getBotMessageSourceKey(messageId: string) {
    return `embedly:bot-source:${messageId}`;
  }
}

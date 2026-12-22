import { EmbedlyErrors, formatLog, getErrorContext } from "@embedly/logging";
import { createClientPool, WatchError } from "redis";

const MESSAGE_CACHE_TTL_SECONDS = Number(process.env.MESSAGE_CACHE_TTL_SECONDS ?? 60 * 60 * 24);
const CACHE_URL = process.env.CACHE_URL ?? "redis://localhost:6379";

type CacheClient = Parameters<Parameters<ReturnType<typeof createClientPool>["execute"]>[0]>[0];

interface SourceMessageCache {
  botMessageIds: string[];
  botMessageIndexes?: Record<string, number | undefined>;
}

export class MessageCache {
  private constructor(private readonly client: ReturnType<typeof createClientPool>) {}

  public static async connect() {
    const client = createClientPool({ url: CACHE_URL });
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
    await this.updateSourceMessage(sourceMessageId, async (existing, client) => {
      const botMessageIds = existing?.botMessageIds ?? [];
      const botMessageIndexes = existing?.botMessageIndexes ?? {};
      if (!botMessageIds.includes(botMessageId)) botMessageIds.push(botMessageId);
      botMessageIndexes[botMessageId] = requestIndex;
      await client
        .multi()
        .set(messageKey, JSON.stringify({ botMessageIds, botMessageIndexes }), {
          EX: MESSAGE_CACHE_TTL_SECONDS,
        })
        .set(authorKey, authorId, { EX: MESSAGE_CACHE_TTL_SECONDS })
        .set(sourceKey, sourceMessageId, { EX: MESSAGE_CACHE_TTL_SECONDS })
        .exec();
    });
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

    await this.updateSourceMessage(sourceMessageId, async (sourceMessage, client) => {
      const botMessageIds = sourceMessage?.botMessageIds.filter((id) => id !== botMessageId) ?? [];
      const botMessageIndexes = sourceMessage?.botMessageIndexes ?? {};
      delete botMessageIndexes[botMessageId];
      const transaction = client.multi().del(keys);
      if (botMessageIds.length === 0) {
        transaction.del(this.getSourceMessageKey(sourceMessageId));
      } else {
        transaction.set(
          this.getSourceMessageKey(sourceMessageId),
          JSON.stringify({ botMessageIds, botMessageIndexes }),
          { KEEPTTL: true },
        );
      }
      await transaction.exec();
    });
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
    await this.updateSourceMessage(sourceMessageId, async (sourceMessage, client) => {
      if (!sourceMessage) return;
      await client
        .multi()
        .set(
          this.getSourceMessageKey(sourceMessageId),
          JSON.stringify({ botMessageIds: sourceMessage.botMessageIds }),
          { KEEPTTL: true, XX: true },
        )
        .exec();
    });
  }

  public async close() {
    await this.client.close();
  }

  private async getSourceMessage(sourceMessageId: string): Promise<SourceMessageCache | null> {
    const raw = await this.client.get(this.getSourceMessageKey(sourceMessageId));
    return this.parseSourceMessage(raw);
  }

  private async updateSourceMessage(
    sourceMessageId: string,
    update: (entry: SourceMessageCache | null, client: CacheClient) => Promise<void>,
  ) {
    await this.client.execute(async (client) => {
      while (true) {
        try {
          await client.watch(this.getSourceMessageKey(sourceMessageId));
          const raw = await client.get(this.getSourceMessageKey(sourceMessageId));
          await update(this.parseSourceMessage(raw), client);
          return;
        } catch (error) {
          // A concurrent mapping change invalidates WATCH; re-read before committing again.
          if (!(error instanceof WatchError)) throw error;
        } finally {
          await client.unwatch();
        }
      }
    });
  }

  private parseSourceMessage(raw: string | null): SourceMessageCache | null {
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

import { embedText, FormProblem, readEmbeds, type RichEmbed } from '../../messages/richEmbeds';
import type { ClientConnection } from '../connectionManager';
import { replyError } from './reply';

/** The embeds a bot sends with a message, or undefined. Those of members are ignored. False if the bot was told that they are wrong. */
export function readBotEmbeds(client: ClientConnection, value: unknown): RichEmbed[] | undefined | false {
  if (!client.isBot || value === undefined) return undefined;
  try {
    return readEmbeds(value);
  } catch (error) {
    if (!(error instanceof FormProblem)) throw error;
    replyError(client, error.message);
    return false;
  }
}

/** Everything a message says, for filters. */
export const withEmbedText = (content: string, embeds: readonly RichEmbed[] | undefined): string =>
  embeds?.length ? [content, embedText(embeds)].filter(Boolean).join('\n') : content;

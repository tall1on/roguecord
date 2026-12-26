/** Text that is about to be posted or changed. */
export type MessageDraft = {
  userId: string;
  channelId: string;
  content: string;
  fileNames: string[];
  /** Whether it replaces the text of a message. */
  isEdit: boolean;
};
type MessageFilter = (draft: MessageDraft) => Promise<string | null>;

const filters: MessageFilter[] = [];

/** Lets a feature refuse messages by what they say. It returns the reason, or null. */
export const addMessageFilter = (filter: MessageFilter): void => { filters.push(filter); };

/** Why a text may not be posted, or null. Every way to post or edit has to ask, after the rights and before slowmode. */
export const filterMessage = async (draft: MessageDraft): Promise<string | null> => {
  for (const filter of filters) {
    const problem = await filter(draft);
    if (problem) return problem;
  }
  return null;
};

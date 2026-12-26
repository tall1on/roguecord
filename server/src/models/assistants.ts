import { db } from '../db';

/** Whether AI assistants can read what a new member sees, without the token of a bot. */
export const isOpenToAssistants = async (): Promise<boolean> =>
  (await db.get<{ open_mcp: number }>('SELECT open_mcp FROM servers LIMIT 1'))?.open_mcp === 1;

export const setOpenToAssistants = async (open: boolean): Promise<void> => {
  await db.run('UPDATE servers SET open_mcp = ?', [Number(open)]);
};

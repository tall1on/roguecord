/** `others` lists servers that call this person something else than we first learned. */
export type Contact = { id: string; name: string; others: { name: string; server: string }[] };
export type Delivery = { state: string };
export type Copy = Delivery & { device: string; route?: string };
export type MessageRef = { sender: string; id: string };

/** Orders the changes of one person, whatever order they arrive in. */
export type Version = { rev: number; id: string };
export type Edited = Version & { time: number };
/** All emojis of one person on a message. */
export type Reaction = Version & { emojis: string[] };

export type SharedFile = {
  name: string;
  size: number;
  /** Fresh for every file. Never leaves the encrypted messages. */
  key: string;
  /** SHA-256 of the encrypted file. */
  hash: string;
  /** Where the encrypted file waits: the id of the server and the random name there. */
  places: { server: string; name: string }[];
  /** When the servers delete it. */
  expires: number;
  width?: number;
  height?: number;
};

export type CallInvite = {
  /** Random name of the room, which only the two people and the server know. */
  room: string;
  server: string;
  /** The caller's half of the secret for the media. */
  secret: string;
  video: boolean;
};
export type CallOutcome = 'ringing' | 'answered' | 'elsewhere' | 'declined' | 'busy' | 'missed' | 'cancelled' | 'failed' | 'ended';
export type CallEntry = CallInvite & { outcome: CallOutcome; started?: number; ended?: number };

/** What changes can do to a message. A change that is here before its message is kept in the same form. */
export type Changeable = {
  text: string; edited?: Edited; deleted?: boolean; reactions?: Record<string, Reaction>;
};

/** What was not delivered to everybody yet. */
export type Delivering = {
  delivery: Record<string, Delivery>;
  copies?: Record<string, Copy[]>;
  /** Sent while no server could tell us about the user's other devices. */
  unsynced?: boolean;
};

export type Letter = Changeable & Delivering & {
  image?: string;
  id: string; sender: string; members: string[]; names: Record<string, string>;
  time: number; read: boolean; receipt?: string;
  reply?: MessageRef;
  file?: SharedFile;
  call?: CallEntry;
  /** Devices that did not confirm yet that they keep the file, as `person:device`. */
  awaiting?: string[];
  /** From before the user changed their identity key. Others know it under the old one, so nothing about it can be changed. */
  imported?: boolean;
};

/** What the user decided about somebody, shared by their devices. */
export type Person = Version & { blocked: boolean; verified: boolean };

/** What the servers of a person can relay besides messages. */
export type RelayFeatures = { server: string; host: string; members: string[]; maxFileSize: number; fileDays: number; calls: boolean };

export const isId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
export const letterKey = ({ sender, id }: MessageRef) => `${sender}:${id}`;
export const threadKey = (members: string[]) => members.join(':');

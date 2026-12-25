/**
 * Small lists to start with. They are only written into the field, where everything can be removed again. There is no
 * list of slurs on purpose: a short one would only look safe, and which words are meant as one depends on the people.
 */
export type WordListName = 'Insults (English)' | 'Insults (German)' | 'Sexual words (English)' | 'Sexual words (German)'

export const WORD_LISTS: Record<WordListName, string[]> = {
  'Insults (English)': ['asshole*', 'bastard*', 'bitch*', 'dickhead*', 'dipshit*', 'douchebag*', 'dumbass*', 'fuck you', 'fuckface*', 'idiot*', 'jackass*', 'moron*', 'motherfucker*', 'piece of shit', 'prick', 'scumbag*', 'shithead*', 'son of a bitch', 'stfu', 'wanker*'],
  'Insults (German)': ['arschgeige*', 'arschloch*', 'arschlöcher*', 'depp', 'deppen', 'dreckskerl*', 'dreckssau*', 'drecksau*', 'dummkopf*', 'fick dich', 'fresse halten', 'halt die fresse', 'halts maul', 'hurensohn*', 'hurensöhne*', 'idiot*', 'miststück*', 'penner*', 'scheißkerl*', 'schlampe*', 'schwachkopf*', 'trottel*', 'vollidiot*', 'volltrottel*', 'vollpfosten*', 'wichser*'],
  'Sexual words (English)': ['blowjob*', 'boobs', 'cock', 'cocks', 'cum', 'cumshot*', 'cunt*', 'deepthroat*', 'dildo*', 'gangbang*', 'handjob*', 'hentai', 'horny', 'masturbat*', 'nudes', 'porn*', 'pussy', 'pussies', 'tits', 'titties', 'xxx'],
  'Sexual words (German)': ['blasen lassen', 'dildo*', 'ficken', 'fickt', 'fotze*', 'geil auf dich', 'möpse', 'muschi*', 'nacktbild*', 'nutte*', 'porno*', 'schwanz lutschen', 'sexbild*', 'titten*', 'wichsen', 'wichst']
}

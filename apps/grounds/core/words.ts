// The checks every text goes through.
/** A key or token of a service: never kept here. */
const SECRET = /\b(?:sk|ghp|gho|github_pat|tskey|npm|xox[abp]|logseq_pat)[-_][\w-]{8,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY/;
export const secret = (where: string, value: string): string[] => (SECRET.test(value) ? [`${where}: looks like a key or token; say it without`] : []);
export const longest = (where: string, value: string, most: number): string[] => (value.length > most ? [`${where}: ${value.length} characters, at most ${most}`] : []);
export const known = (where: string, given: object, keys: readonly string[]): string[] =>
	Object.keys(given).filter((key) => !keys.includes(key)).map((key) => `${where}: no field ${key}; there are ${keys.join(", ")}`);

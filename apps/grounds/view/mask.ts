// Amounts and account numbers never stand in a list, on the map or in search while the setting is on; an opened ask or
// report shows amounts, and at most the last four digits of an account. By pattern: a new wording may slip through.
const MONEY = "(?:人民币|块钱|日元|欧元|港元|港币|澳元|纽币|美元|英镑|元(?!素|数|组|认|旦|年|信)|dollars?|euros?|pounds?|AUD|BTC|CNY|ETH|EUR|GBP|HKD|JPY|NZD|SGD|USD)(?![A-Za-z])";
const SIGN = "(?:(?:A|HK|NZ|S|US)\\$|[$£¥€])";
const CODE = "\\b(?:AUD|CNY|EUR|GBP|HKD|JPY|NZD|SGD|USD)";
const COUNTED = "(?:[多余]?\\s?[条页份笔块字个步行次篇]|steps|pages|rows|messages|lines|words|characters|files|people)";

const LISTED: readonly [RegExp, string][] = [
	[new RegExp(`${SIGN}\\s?[\\d,.]*\\d\\s?(?:万|亿|[kKM]\\b)?`, "g"), "[amount]"],
	[new RegExp(`${CODE}\\s?\\d[\\d,.]*(?:\\s?[-–~至到]\\s?\\d[\\d,.]*)?\\s?(?:万|亿)?`, "g"), "[amount]"],
	[new RegExp(`\\d[\\d,]*(?:\\.\\d+)?\\s?(?:多|来|几)?\\s?(?:万|亿)?\\s?${MONEY}`, "g"), "[amount]"],
	[/[一二两三四五六七八九十百千几]+[万亿]?多?\s?(?:人民币|块钱|港元|港币|纽币|美元|元(?!素|数|组|认|旦|年|信))/g, "[amount]"],
	[/(尾号|ending in)\s?(?:是|为)?\s?\d+/g, "$1 [hidden]"],
	[/\b[A-Z]{1,2}\d{5,}\b/g, "[number]"],
	[/(?<![\w/.\-=])\d{9,}(?![\w/-])/g, "[number]"],
	[new RegExp(`(?<![\\d.])\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?(?!\\s?${COUNTED})`, "g"), "[amount]"],
];
const lastFour = (found: string) => `…${found.replace(/\D/g, "").slice(-4)}`;
const OPENED = [
	/(?<![\w.])\d{4}(?:[ -]\d{4}){2}[ -]\d{1,4}(?!\d)/g,
	/(?<![\w.])\d{3}-\d{5,7}-\d{1,3}(?!\d)/g,
	/\b[A-Z]{1,2}\d{7,}\b/g,
	/(?<![\w/.\-=])\d{9,}(?![\w/-])/g,
	/(?<=尾号|ending in)\s?\d{5,}/g,
];

/** An address is no amount. */
const apart = (text: string, change: (text: string) => string) =>
	text.split(/(https?:\/\/[^\s，。；）)]+)/).map((part, i) => (i % 2 === 1 ? part : change(part))).join("");

export const listed = (text: string) => apart(text, (part) => LISTED.reduce((now, [what, by]) => now.replace(what, by), part));
export const opened = (text: string) => apart(text, (part) => OPENED.reduce((now, what) => now.replace(what, lastFour), part));

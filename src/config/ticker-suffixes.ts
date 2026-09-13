/**
 * Ticker endings that make a compound ticker a thing of its own.
 *
 * A ticker is normally one word, and `image: reuse` searches gmgn.ai for that word: "DIDITAGAIN" from the name
 * "Did It Again" is searched as "again". A ticker that ends with one of these is kept whole instead, because the
 * ending is the joke: "GPUMAXXING" is searched as "gpumaxxing", "GPT6" as "gpt6", "ELONDOG" as "elondog".
 *
 * Add to these lists freely; matching is case-insensitive and only the ending matters.
 */

/** Literal endings. */
export const TICKER_SUFFIXES: readonly string[] = [
  "maxxing",
  "maxing",
  "pilled",
  "core",
  "gate",
  "inu",
  "wif",
  "fi",
  "ai",
];

/** Endings described by a pattern: anything that ends in a number ("GPT6", "WEB3", "SOL2"). */
export const TICKER_SUFFIX_PATTERNS: readonly RegExp[] = [/\d+$/];

/** Animal endings ("ELONDOG", "MOONCAT", "PEPEFROG"). */
export const ANIMAL_SUFFIXES: readonly string[] = [
  "dog",
  "doge",
  "pup",
  "puppy",
  "cat",
  "kitty",
  "frog",
  "pepe",
  "toad",
  "bear",
  "bull",
  "whale",
  "shark",
  "fish",
  "ape",
  "monkey",
  "gorilla",
  "duck",
  "goose",
  "goat",
  "bird",
  "eagle",
  "owl",
  "penguin",
  "wolf",
  "fox",
  "lion",
  "tiger",
  "rat",
  "mouse",
  "hamster",
  "pig",
  "hog",
  "cow",
  "horse",
  "pony",
  "dragon",
  "snake",
  "bee",
  "moth",
  "crab",
  "lobster",
  "squid",
  "octopus",
  "turtle",
  "rabbit",
  "bunny",
  "sloth",
  "capybara",
  "otter",
  "seal",
  "koala",
  "panda",
  "chimp",
  "moose",
  "deer",
  "elephant",
  "rhino",
  "hippo",
  "giraffe",
  "camel",
  "llama",
  "alpaca",
  "sheep",
  "lamb",
  "chicken",
  "hen",
  "rooster",
  "turkey",
  "parrot",
  "raven",
  "crow",
  "bat",
  "ant",
  "spider",
  "worm",
  "snail",
];

/** True when the whole ticker should be searched and matched as one term. */
export function keepsWholeTicker(ticker: string): boolean {
  const t = ticker.toLowerCase();
  if (TICKER_SUFFIX_PATTERNS.some((p) => p.test(t))) return true;
  return [...TICKER_SUFFIXES, ...ANIMAL_SUFFIXES].some((s) => t.length > s.length && t.endsWith(s));
}

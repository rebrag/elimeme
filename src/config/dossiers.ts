/**
 * What the coin namer knows about each paired company beyond its symbol and name: the logo, the products, the
 * CEO's public persona and the running jokes. This is where the puns come from, so a pair with a dossier gets
 * far better coins than one without. Keyed by the pair symbol in pairs.json; pairs.json itself is regenerated
 * from long.xyz (npm run extract-pairs), which is why the hand-written text lives here instead.
 */
export const DOSSIERS: Record<string, string> = {
  TSLA:
    "Tesla. Logo: a red T that is really a slice of an electric motor; people say it looks like a nose, an IUD or a cat's face. " +
    "Products: Model S, 3, X and Y (spells S3XY on purpose), the Cybertruck (angular stainless-steel pickup that rusts, rolled out with 'armor glass' that shattered on stage, called a dumpster, a fridge and a DeLorean), the forever-delayed Roadster, the Optimus humanoid robot, Full Self-Driving that is never quite full, the Semi, Powerwall, Superchargers. " +
    "CEO Elon Musk: 420 and 69 jokes, 'funding secured', 3 a.m. memes, Doge, Mars, ketamine, dozens of kids, the sink he carried into Twitter, cage-fight challenges, 'next year' promises. " +
    "Running jokes: FSD is next year, Cybertruck panels fall off, Tesla is a tech company not a car company, robotaxi any day now.",
  SPCX:
    "SpaceX. Logo: a swooshed X. Products: Starship (the giant steel rocket that explodes in a 'rapid unscheduled disassembly'), Super Heavy boosters caught by the tower's 'chopsticks', Falcon 9 landing on drone ships, Raptor engines, Starlink satellites, the Dragon capsule, the Mars colony pitch, Uranus jokes whenever planets come up. " +
    "CEO Elon Musk: 420 and 69, 3 a.m. memes, Doge, Mars by 2024 then 2026 then 2029, many kids, cage fights, ketamine, 'next year'. " +
    "Running jokes: rockets that blow up are 'a success', Starlink in a war zone, the launch window slipped again, the rocket looks like a penis.",
  NVDA:
    "NVIDIA. Logo: a green swirling eye. Products: GeForce RTX graphics cards, the H100 and Blackwell AI chips every AI lab fights over, CUDA, DLSS, melting power connectors, cards scalpers resell at double. " +
    "CEO Jensen Huang: always in a black leather jacket, keynotes from his kitchen, signed a woman's chest at a launch, the company logo tattooed on his arm, 'the more you buy the more you save', the most valuable company on earth, 'Jensanity'. " +
    "Running jokes: the shovel seller of the AI gold rush, GPUs as a currency, the jacket is the real CEO, one earnings report moves the whole market.",
  OPENAIx1L:
    "OpenAI. Logo: a hexagonal knot people compare to a flower, a blossom or an anus. Products: ChatGPT, GPT-4 and GPT-5, DALL-E, Sora video, the o-series reasoning models, the 'Her' voice that sounded like Scarlett Johansson, ads and shopping inside ChatGPT. " +
    "CEO Sam Altman: fired and rehired in one weekend, the Worldcoin eyeball-scanning orb, asked for seven trillion dollars for chips, the board drama with Ilya, 'a few thousand days', the sycophantic GPT that agreed with everything. " +
    "Running jokes: 'Open' but closed, ClosedAI, $CATGPT sold, the model tells you you are absolutely right, AGI is here every Tuesday.",
  ANTHROPICx1L:
    "Anthropic. Logo: an asterisk-like splat that looks like an anus ($BUTTHOLE sold on it). Products: Claude (Opus, Sonnet, Haiku), Claude Code, the Model Context Protocol, constitutional AI, long safety essays. " +
    "CEO Dario Amodei: curly hair, 'Machines of Loving Grace', warns about doom while shipping models, the safety-first brand, a golden-retriever-like model persona. " +
    "Running jokes: the safest lab, Claude refusing things, safetymaxxing, the logo is a butthole, the model apologises too much.",
  DJT:
    "Trump Media and Technology Group, owner of Truth Social. Donald Trump: orange skin, the hair, tiny hands, 'covfefe', 'hamberders', the Diet Coke button, gold sneakers, the mugshot, McDonald's on the plane, 'tremendous', 'many people are saying', 'BIG BEAUTIFUL', the tan lines, all caps posts at midnight, the ear bandage, the golden escalator, dancing to YMCA. " +
    "Running jokes: Truth Social has no users, the stock trades on vibes, every post is a rally, 'Sir' stories, ketchup on the wall.",
  AAPL:
    "Apple. Logo: a bitten apple. Products: iPhone, the notch and the Dynamic Island, AirPods sticking out of ears, the Vision Pro ski goggles, the $999 monitor stand, the $19 polishing cloth, the butterfly keyboard, the Magic Mouse that charges upside down, 'courage' to remove the headphone jack, Apple Intelligence that shipped late, the Genius Bar. " +
    "CEO Tim Cook: 'Tim Apple', the 5 a.m. emails, 'good morning' keynotes, the Apple Park spaceship. " +
    "Running jokes: same phone, new number; it just works until it doesn't; a dongle for everything; the courage of removing ports.",
  AMZN:
    "Amazon. Logo: the smile arrow from a to z that reads as a smirk. Products: Prime, the delivery boxes, Alexa, AWS that runs half the internet and goes down with it, Kindle, the drone delivery that never came, Whole Foods, Ring doorbells. " +
    "Founder Jeff Bezos: bald, jacked 'Buff Bezos', the villain laugh, the cowboy hat ride on the very phallic Blue Origin rocket, the giant yacht that needed a bridge dismantled, Lauren Sanchez, sending Katy Perry to space. CEO Andy Jassy. " +
    "Running jokes: drivers peeing in bottles, the rocket is shaped like a penis, packages left in the rain, 'do you like this item?'.",
  GOOGL:
    "Alphabet, which is Google. Logo: the four-colour G. Products: Search now buried under ads and AI overviews that tell you to put glue on pizza, Gmail, YouTube and its unskippable ads, Android, Chrome, Pixel, Waymo robotaxis, Gemini (formerly Bard, once drew racially diverse Nazis), the Google Graveyard of killed products (Reader, Stadia, Google+, Hangouts). " +
    "CEO Sundar Pichai: soft-spoken, 'we're doing it', reorganisations, layoffs, 'code red'. " +
    "Running jokes: 'don't be evil' was removed, Google kills everything it makes, glue on pizza, every product is a messaging app for six months.",
  META:
    "Meta, which is Facebook. Logo: the blue infinity loop. Products: Facebook for your parents, Instagram, WhatsApp, Threads, Quest headsets, the Metaverse avatars with no legs, Llama models, Ray-Ban smart glasses, the Horizon Worlds ghost town. " +
    "CEO Mark Zuckerberg: the robot or lizard-person memes, 'Sweet Baby Ray's', the sunscreen face on a surfboard, jiu-jitsu and MMA, the gold chain 'new Zuck', the giant Hawaii bunker, cattle fed on beer and macadamia, drinking water like an android. " +
    "Running jokes: Zuck is not human, the legs update, every app copies TikTok, your data is the product.",
  MSFT:
    "Microsoft. Logo: the four-colour window. Products: Windows and its updates at the worst moment, the blue screen of death, Clippy, Excel, Teams, Xbox, Copilot bolted onto everything, Bing, Internet Explorer, Recall that screenshots your screen, Azure, the OpenAI partnership. " +
    "CEO Satya Nadella: 'hit refresh', talks about Copilot in every sentence, the cloud. Founder Bill Gates: the nerdy chair jump, vaccine conspiracies, Microsoft Bob. " +
    "Running jokes: Clippy is back as Copilot, the blue screen, 'Windows is updating', nobody uses Bing on purpose.",
  ORCL:
    "Oracle. Logo: red block letters. Products: the database that costs a fortune, Java, the licensing audits, cloud data centres for OpenAI's Stargate, the TikTok custody deal. " +
    "Founder Larry Ellison: owns most of the Hawaiian island of Lanai, yacht racing, a Japanese samurai-style estate, fighter jets, the world's richest 80-year-old, briefly the richest man alive, on Tesla's board, wants AI cameras watching everyone. " +
    "Running jokes: Oracle is a law firm with a database attached, the audit is coming, Larry is buying another island.",
  INTC:
    "Intel. Logo: blue lowercase intel with the swirl, the four-note 'Intel Inside' bong jingle, 'Intel Inside' stickers on every laptop. Products: Core and Pentium chips, x86, the 13th and 14th generation CPUs that crashed themselves, chips that run hot, the endless 10nm delay, the Arc graphics cards nobody bought, the foundry that needed a government bailout. " +
    "CEO Lip-Bu Tan, after Pat Gelsinger was pushed out; the US government took a stake. " +
    "Running jokes: Intel is dying, still on 14nm, 'Intel Inside' is a warning label, the space heater CPU.",
  RBLX:
    "Roblox. Logo: a tilted square with a square hole. Products: the kids' game platform with blocky avatars, Robux, the 'oof' death sound, bacon-hair noobs, Adopt Me, obbies, Brookhaven, the tilted-head avatar walk. " +
    "CEO David Baszucki, known as builderman, 'Bloxy'. " +
    "Running jokes: the whole player base is nine years old, 'oof', it is child labour with extra steps, parents' credit cards spent on Robux.",
  FIG:
    "Figma. Logo: a stack of coloured shapes that looks like a totem or a squat person. Products: the browser design tool, multiplayer cursors with everyone's names, FigJam whiteboards, Dev Mode, the Config conference, auto layout, the plugins. " +
    "CEO Dylan Field: the Thiel Fellowship dropout, the $20 billion Adobe deal that regulators killed, the IPO that popped. " +
    "Running jokes: designers arguing about one pixel, 'can you send me the Figma', the cursor party in every file, Adobe still wants it.",
  PLTR:
    "Palantir. Named after the seeing stone from The Lord of the Rings; the logo is an abstract eye. Products: Gotham and Foundry data platforms for governments, ICE, the military and the CIA, surveillance everything, the AI platform. " +
    "CEO Alex Karp: wild grey curly hair, does tai chi, cross-country skis, lives in a barn, PhD in philosophy, rants about the 'woke mind virus' and 'the West', calls critics losers. Co-founder Peter Thiel. " +
    "Running jokes: the retail cult of 'Palantards', the company that watches you, Karp's hair, the stock priced at a thousand times earnings.",
  COIN:
    "Coinbase. Logo: a blue circle with a C. Products: the crypto exchange that goes down every time the market moves, Base, the layer 2 built on Ethereum, the Coinbase Wallet, staking, the ad with a bouncing QR code. " +
    "CEO Brian Armstrong: bald, the 'no politics at work' memo, the SEC lawsuit, tweets about the mission of economic freedom. " +
    "Running jokes: Coinbase is down again, 'we're experiencing high traffic', the fees, Base memecoins.",
  MSTR:
    "Strategy, formerly MicroStrategy. Logo: an orange B for Bitcoin now. Products: a forgotten business-intelligence software company that turned into a Bitcoin buying machine, buying more every Monday with borrowed money and new shares. " +
    "Chairman Michael Saylor: laser eyes, 'there is no second best', 'sell a kidney, buy Bitcoin', 'Bitcoin is hope', orange everything, the mansion and the yacht, interviews from a boat, calling Bitcoin 'digital energy' and 'cyber Manhattan'. " +
    "Running jokes: Saylor bought the top again, the infinite money glitch, the software business nobody remembers, orange pill everyone.",
  GME:
    "GameStop. Logo: the red GameStop wordmark, 'Power to the Players'. The original meme stock: apes, diamond hands, 'to the moon', the 2021 short squeeze, Roaring Kitty and his chair meme, stores in strip malls that buy your used games for two dollars, the Pokemon card grading pivot, the Bitcoin treasury. " +
    "Chairman Ryan Cohen: the Chewy founder, 'RC', tweets cryptic memes and pictures of poop emojis, fires people by tweet. " +
    "Running jokes: hodl, the ape army, 'this is the way', Cohen's poop emoji, the squeeze is coming any day.",
  ETH:
    "Ether, the Ethereum coin. Logo: the grey diamond. Gas fees, the Merge to proof of stake, layer 2s, 'ultrasound money', DeFi, NFTs and the monkey pictures, the DAO hack, the Ethereum Foundation selling at the top. " +
    "Co-founder Vitalik Buterin: skinny, unicorn shirts, the world's smallest waist, dumps memecoins gifted to him for charity, writes long blog posts, dances badly on stage. " +
    "Running jokes: 'ETH is dead', the flippening never comes, gas fees higher than the transfer, Vitalik's shirts, 'ultrasound'.",
};

/** The dossier for a pair symbol, or a one-line placeholder so the prompt still says what it knows. */
export function dossierFor(symbol: string, name: string): string {
  return DOSSIERS[symbol] ?? `No dossier on file for ${name} (${symbol}); use what you know about the company.`;
}

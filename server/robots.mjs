// Who asks for a page: a browser somebody uses, or a program. The /usage page counts them apart.
// Only a name of this list is ever kept, never the text the program sent.
const families=[
  ['OpenAI',/gptbot|oai-searchbot|chatgpt-user|openai/i],
  ['Anthropic',/claudebot|claude-user|claude-searchbot|claude-web|anthropic/i],
  ['Google',/googlebot|google-|googleother|adsbot|mediapartners|feedfetcher|apis-google/i],
  ['Microsoft Bing',/bingbot|bingpreview|adidxbot|msnbot/i],
  ['Meta',/meta-external|facebookexternalhit|facebookbot|facebookcatalog/i],
  ['Amazon',/amazonbot|amzn-/i],
  ['Apple',/applebot/i],
  ['ByteDance',/bytespider|bytedance(?!webview)|tiktokspider/i],
  ['Perplexity',/perplexitybot|perplexity-user/i],
  ['Mistral',/mistralai/i],
  ['DuckDuckGo',/duckduckbot|duckassistbot|duckduckgo-favicons/i],
  ['Yandex',/yandex(?!search)/i],
  ['Baidu',/baiduspider/i],
  ['Huawei Petal',/petalbot|aspiegel/i],
  ['Seznam',/seznam\w*bot/i],
  ['Qwant',/qwantbot|qwantify/i],
  ['Common Crawl',/ccbot/i],
  ['Internet Archive',/archive\.org|ia_archiver/i],
  ['Ahrefs',/ahrefs/i],
  ['Semrush',/semrush/i],
  ['Majestic',/mj12bot/i],
  ['Moz',/dotbot|rogerbot/i],
  ['Telegram',/telegrambot/i],
  ['X',/twitterbot/i],
  ['Discord',/discordbot/i],
  ['Slack',/slackbot|slack-img/i],
  ['WhatsApp',/whatsapp/i],
  ['LinkedIn',/linkedinbot/i],
];
// Cubot is a phone maker, and DuckDuckGo, Yandex, Qwant and TikTok also have browsers people use.
const declared=/(?<!cu)bot\b|crawl|spider|slurp|scrap|fetch|monitor|uptime|preview|headless|phantom|lighthouse|python|curl|wget|httpx|aiohttp|go-http|axios|undici|node\b|okhttp|java\/|libwww|ruby|php|perl\b|https?:\/\//i;
/** Every name this file can answer, for the page and its tests. */
export const robotNames=[...families.map(([name])=>name),'named','unnamed'];

// Safari, and every browser of an iPhone, sends the Sec-Fetch headers since 16.4; the others did years before.
const before164=match=>!!match&&(Number(match[1])<16||Number(match[1])===16&&Number(match[2]??0)<4);
const olderSafari=agent=>before164(/ OS (\d+)_(\d+)[\d_]* like Mac OS X/.exec(agent))||!/Chrom/.test(agent)&&before164(/Version\/(\d+)(?:\.(\d+))?[^)]*Safari\//.exec(agent));

/** The family of the program, "named" for another one that says what it is, "unnamed" when it does not, "" for a browser. */
export function robotName(headers={}) {
  const agent=String(headers['user-agent']??'').slice(0,400);
  for(const [name,pattern] of families) if(pattern.test(agent)) return name;
  if(declared.test(agent)) return 'named';
  if(!/^Mozilla\/5\.0 \(/.test(agent)) return 'unnamed';
  return headers['sec-fetch-mode']||olderSafari(agent)?'':'unnamed';
}

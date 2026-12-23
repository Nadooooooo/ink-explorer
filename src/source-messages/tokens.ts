// Messages of the "tokens" work on node-first pages, in the ten site languages.
// One object per language with the same keys; English is the source text.
import type { Locale } from "../i18n";

export const tokensSourceCopy: Record<Locale, Record<string, string>> = {
  en: {
    tokenNodePrice: "Price in the pool with the most liquidity on Ink. It appears only when that pool holds at least {amount} and was traded in the last 24 hours.",
    tokenNodeVolume: "Volume traded over 24 hours in the Ink pools that hold this token, as reported by the pool data source.",
    tokenNodeSupply: "Token supply on this network multiplied by the price. This is not the global circulating market cap.",
    tokenWindowEmpty: "No transfers in the last {count} blocks.",
    tokenNodeNoMatch: "No known token matches. Paste a contract address to find any token.",
  },
  zh: {
    tokenNodePrice: "Ink 上流动性最高的资金池中的价格。仅当该资金池流动性不低于 {amount} 且过去 24 小时内有交易时才显示。",
    tokenNodeVolume: "持有该代币的 Ink 资金池在 24 小时内的交易量，由资金池数据源提供。",
    tokenNodeSupply: "该网络上的代币供应量乘以价格。这不是全球流通市值。",
    tokenWindowEmpty: "最近 {count} 个区块内没有转账。",
    tokenNodeNoMatch: "没有匹配的已知代币。粘贴合约地址即可查找任意代币。",
  },
  hi: {
    tokenNodePrice: "Ink के सबसे ज़्यादा लिक्विडिटी वाले पूल में कीमत। यह तभी दिखती है जब उस पूल में कम से कम {amount} हों और पिछले 24 घंटों में ट्रेड हुआ हो।",
    tokenNodeVolume: "इस टोकन वाले Ink पूल में 24 घंटे का ट्रेड वॉल्यूम, पूल डेटा स्रोत के अनुसार।",
    tokenNodeSupply: "इस नेटवर्क पर टोकन की आपूर्ति गुणा कीमत। यह वैश्विक परिसंचारी मार्केट कैप नहीं है।",
    tokenWindowEmpty: "पिछले {count} ब्लॉक में कोई ट्रांसफ़र नहीं।",
    tokenNodeNoMatch: "कोई ज्ञात टोकन मेल नहीं खाता। कोई भी टोकन खोजने के लिए कॉन्ट्रैक्ट पता चिपकाएँ।",
  },
  es: {
    tokenNodePrice: "Precio en el pool con más liquidez de Ink. Solo aparece si ese pool tiene al menos {amount} y ha registrado operaciones en las últimas 24 horas.",
    tokenNodeVolume: "Volumen negociado en 24 horas en los pools de Ink que contienen este token, según la fuente de datos de los pools.",
    tokenNodeSupply: "Suministro del token en esta red multiplicado por el precio. No es la capitalización global en circulación.",
    tokenWindowEmpty: "No hay transferencias en los últimos {count} bloques.",
    tokenNodeNoMatch: "Ningún token conocido coincide. Pega la dirección de un contrato para encontrar cualquier token.",
  },
  fr: {
    tokenNodePrice: "Prix dans le pool le plus liquide d’Ink. Il n’apparaît que si ce pool contient au moins {amount} et a connu des échanges ces dernières 24 heures.",
    tokenNodeVolume: "Volume échangé en 24 heures dans les pools d’Ink qui contiennent ce jeton, tel que le communique la source des pools.",
    tokenNodeSupply: "Offre du jeton sur ce réseau, multipliée par le prix. Ce n’est pas la capitalisation mondiale en circulation.",
    tokenWindowEmpty: "Aucun transfert dans les {count} derniers blocs.",
    tokenNodeNoMatch: "Aucun jeton connu ne correspond. Collez une adresse de contrat pour trouver n’importe quel jeton.",
  },
  ar: {
    tokenNodePrice: "السعر في المجمع الأعلى سيولة على Ink. لا يظهر إلا إذا كان المجمع يحتوي على {amount} على الأقل وجرى التداول فيه خلال آخر 24 ساعة.",
    tokenNodeVolume: "حجم التداول خلال 24 ساعة في مجمعات Ink التي تضم هذا الرمز، وفق مصدر بيانات المجمعات.",
    tokenNodeSupply: "معروض الرمز على هذه الشبكة مضروبًا في السعر. هذه ليست القيمة السوقية المتداولة عالميًا.",
    tokenWindowEmpty: "لا توجد تحويلات في آخر الكتل ({count}).",
    tokenNodeNoMatch: "لا يوجد رمز معروف مطابق. ألصق عنوان عقد للعثور على أي رمز.",
  },
  bn: {
    tokenNodePrice: "Ink-এর সবচেয়ে বেশি লিকুইডিটির পুলের দাম। ওই পুলে অন্তত {amount} থাকলে এবং গত ২৪ ঘণ্টায় লেনদেন হলে তবেই এটি দেখানো হয়।",
    tokenNodeVolume: "এই টোকেন থাকা Ink পুলগুলোতে ২৪ ঘণ্টার লেনদেনের পরিমাণ, পুলের ডেটা উৎস অনুযায়ী।",
    tokenNodeSupply: "এই নেটওয়ার্কে টোকেনের সরবরাহকে দাম দিয়ে গুণ করা। এটি বৈশ্বিক প্রচলিত মার্কেট ক্যাপ নয়।",
    tokenWindowEmpty: "শেষ {count}টি ব্লকে কোনো স্থানান্তর নেই।",
    tokenNodeNoMatch: "পরিচিত কোনো টোকেন মেলেনি। যেকোনো টোকেন খুঁজতে কন্ট্র্যাক্টের ঠিকানা পেস্ট করুন।",
  },
  pt: {
    tokenNodePrice: "Preço no pool com mais liquidez da Ink. Só aparece quando esse pool tem pelo menos {amount} e teve negociações nas últimas 24 horas.",
    tokenNodeVolume: "Volume negociado em 24 horas nos pools da Ink que contêm este token, conforme a fonte de dados dos pools.",
    tokenNodeSupply: "Oferta do token nesta rede multiplicada pelo preço. Não é a capitalização global em circulação.",
    tokenWindowEmpty: "Nenhuma transferência nos últimos {count} blocos.",
    tokenNodeNoMatch: "Nenhum token conhecido corresponde. Cole o endereço de um contrato para encontrar qualquer token.",
  },
  ru: {
    tokenNodePrice: "Цена в самом ликвидном пуле Ink. Она показана, только если в этом пуле не менее {amount} и за последние 24 часа были сделки.",
    tokenNodeVolume: "Объём торгов за 24 часа в пулах Ink с этим токеном по данным источника пулов.",
    tokenNodeSupply: "Предложение токена в этой сети, умноженное на цену. Это не мировая капитализация в обращении.",
    tokenWindowEmpty: "В последних блоках ({count}) переводов нет.",
    tokenNodeNoMatch: "Среди известных токенов совпадений нет. Вставьте адрес контракта, чтобы найти любой токен.",
  },
  ja: {
    tokenNodePrice: "Ink で最も流動性の高いプールの価格です。そのプールに {amount} 以上の流動性があり、過去 24 時間に取引があった場合にのみ表示します。",
    tokenNodeVolume: "このトークンを含む Ink のプールでの 24 時間の取引高です。プールのデータ提供元の値です。",
    tokenNodeSupply: "このネットワーク上の供給量に価格を掛けた値です。世界全体の流通時価総額ではありません。",
    tokenWindowEmpty: "直近 {count} ブロックに転送はありません。",
    tokenNodeNoMatch: "一致する既知のトークンはありません。コントラクトアドレスを貼り付けると、どのトークンでも見つかります。",
  },
};

// Messages of the "chain" work on node-first pages, in the ten site languages.
// One object per language with the same keys; English is the source text.
import type { Locale } from "../i18n";

export const chainSourceCopy: Record<Locale, Record<string, string>> = {
  en: { blockFeesUnread: "The fees of this block come from its transaction receipts, which could not be read just now. Reload the page." },
  zh: { blockFeesUnread: "此区块的费用取自其交易收据，目前无法读取这些收据。请重新加载页面。" },
  hi: { blockFeesUnread: "इस ब्लॉक का शुल्क उसकी लेनदेन रसीदों से पता चलता है, जिन्हें अभी पढ़ा नहीं जा सका। पेज दोबारा लोड करें।" },
  es: { blockFeesUnread: "Las comisiones de este bloque se obtienen de los recibos de sus transacciones, que no se han podido leer ahora. Vuelve a cargar la página." },
  fr: { blockFeesUnread: "Les frais de ce bloc proviennent des reçus de ses transactions, qui n’ont pas pu être lus pour l’instant. Rechargez la page." },
  ar: { blockFeesUnread: "تُحسب رسوم هذه الكتلة من إيصالات معاملاتها، وقد تعذّرت قراءتها الآن. أعد تحميل الصفحة." },
  bn: { blockFeesUnread: "এই ব্লকের ফি তার লেনদেনের রসিদ থেকে জানা যায়, যা এই মুহূর্তে পড়া যায়নি। পৃষ্ঠাটি রিলোড করুন।" },
  pt: { blockFeesUnread: "As taxas deste bloco vêm dos recibos das transações, que não puderam ser lidos agora. Recarregue a página." },
  ru: { blockFeesUnread: "Комиссии этого блока берутся из квитанций его транзакций, которые сейчас не удалось прочитать. Обновите страницу." },
  ja: { blockFeesUnread: "このブロックの手数料はトランザクションのレシートから求めますが、現在レシートを読み取れません。ページを再読み込みしてください。" },
};

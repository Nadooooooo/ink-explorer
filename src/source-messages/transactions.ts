// Messages of the "transactions" work on node-first pages, in the ten site languages.
// One object per language with the same keys; English is the source text.
import type { Locale } from "../i18n";

export const transactionsSourceCopy: Record<Locale, Record<string, string>> = {
  en: {
    oldResultsUnavailable: "The results of these older transactions could not be read just now. Please try again shortly.",
    receiptUnavailable: "This transaction is confirmed, but its receipt could not be read just now: its result and fee are not known yet.",
    methodSelectorUnknown: "Function selector {selector}: the contract’s function name is not known",
  },
  zh: {
    oldResultsUnavailable: "暂时无法读取这些较早交易的结果，请稍后重试。",
    receiptUnavailable: "该交易已确认，但暂时无法读取其收据：执行结果和手续费尚不可知。",
    methodSelectorUnknown: "函数选择器 {selector}：合约的函数名称未知",
  },
  hi: {
    oldResultsUnavailable: "इन पुराने लेनदेन के परिणाम अभी पढ़े नहीं जा सके। कृपया थोड़ी देर में फिर कोशिश करें।",
    receiptUnavailable: "यह लेनदेन पुष्ट है, लेकिन इसकी रसीद अभी पढ़ी नहीं जा सकी: इसका परिणाम और शुल्क अभी ज्ञात नहीं है।",
    methodSelectorUnknown: "फ़ंक्शन सेलेक्टर {selector}: कॉन्ट्रैक्ट के फ़ंक्शन का नाम ज्ञात नहीं है",
  },
  es: {
    oldResultsUnavailable: "No se han podido leer ahora los resultados de estas transacciones antiguas. Inténtalo de nuevo en breve.",
    receiptUnavailable: "Esta transacción está confirmada, pero ahora no se puede leer su recibo: aún no se conocen su resultado ni su comisión.",
    methodSelectorUnknown: "Selector de función {selector}: no se conoce el nombre de la función del contrato",
  },
  fr: {
    oldResultsUnavailable: "Les résultats de ces anciennes transactions n’ont pas pu être lus pour le moment. Réessayez dans un instant.",
    receiptUnavailable: "Cette transaction est confirmée, mais son reçu n’a pas pu être lu pour le moment : son résultat et ses frais ne sont pas encore connus.",
    methodSelectorUnknown: "Sélecteur de fonction {selector} : le nom de la fonction du contrat n’est pas connu",
  },
  ar: {
    oldResultsUnavailable: "تعذّرت قراءة نتائج هذه المعاملات القديمة الآن. يُرجى المحاولة مرة أخرى بعد قليل.",
    receiptUnavailable: "هذه المعاملة مؤكدة، لكن تعذّرت قراءة إيصالها الآن: لم تُعرف نتيجتها ورسومها بعد.",
    methodSelectorUnknown: "محدد الدالة {selector}: اسم دالة العقد غير معروف",
  },
  bn: {
    oldResultsUnavailable: "এই পুরোনো লেনদেনগুলোর ফলাফল এখন পড়া যায়নি। একটু পরে আবার চেষ্টা করুন।",
    receiptUnavailable: "এই লেনদেনটি নিশ্চিত হয়েছে, কিন্তু এর রসিদ এখন পড়া যায়নি: এর ফলাফল ও ফি এখনও জানা যায়নি।",
    methodSelectorUnknown: "ফাংশন সিলেক্টর {selector}: কন্ট্র্যাক্টের ফাংশনের নাম জানা নেই",
  },
  pt: {
    oldResultsUnavailable: "Não foi possível ler agora os resultados destas transações antigas. Tente novamente em instantes.",
    receiptUnavailable: "Esta transação está confirmada, mas não foi possível ler seu recibo agora: o resultado e a taxa ainda não são conhecidos.",
    methodSelectorUnknown: "Seletor de função {selector}: o nome da função do contrato não é conhecido",
  },
  ru: {
    oldResultsUnavailable: "Сейчас не удалось прочитать результаты этих старых транзакций. Повторите попытку чуть позже.",
    receiptUnavailable: "Транзакция подтверждена, но её квитанцию сейчас не удалось прочитать: результат и комиссия пока неизвестны.",
    methodSelectorUnknown: "Селектор функции {selector}: имя функции контракта неизвестно",
  },
  ja: {
    oldResultsUnavailable: "これらの古いトランザクションの結果を現在読み取れません。しばらくしてからもう一度お試しください。",
    receiptUnavailable: "このトランザクションは承認済みですが、現在レシートを読み取れません。実行結果と手数料はまだ不明です。",
    methodSelectorUnknown: "関数セレクター {selector}：コントラクトの関数名は不明です",
  },
};

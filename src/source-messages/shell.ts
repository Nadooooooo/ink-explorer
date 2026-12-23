// Messages of the "shell" polish work, in the ten site languages.
// One object per language with the same keys; English is the source text.
import type { Locale } from "../i18n";

export const shellSourceCopy: Record<Locale, Record<string, string>> = {
  en: {
    searchPrompt: "Type an address, a transaction hash, a block number or a token name in the search box.",
    apiSources: "Blocks, transactions, receipts and balances come from the local node. Address history, token holders and bridge lists come from the Ink Blockscout index, and charts from its statistics service. Check X-Ink-Data-Status and X-Ink-Data-Fetched-At when present; retained data is not a fresh observation.",
  },
  zh: {
    searchPrompt: "请在搜索框中输入地址、交易哈希、区块号或代币名称。",
    apiSources: "区块、交易、收据和余额来自本地节点。地址历史、代币持有人和跨链列表来自 Ink Blockscout 索引，图表来自其统计服务。如有 X-Ink-Data-Status 和 X-Ink-Data-Fetched-At，请予以检查；保留的数据不是最新观测值。",
  },
  hi: {
    searchPrompt: "खोज बॉक्स में कोई पता, लेनदेन हैश, ब्लॉक नंबर या टोकन का नाम लिखें।",
    apiSources: "ब्लॉक, लेनदेन, रसीदें और बैलेंस स्थानीय नोड से आते हैं। पतों का इतिहास, टोकन धारक और ब्रिज सूचियाँ Ink Blockscout इंडेक्स से, और चार्ट उसकी सांख्यिकी सेवा से आते हैं। X-Ink-Data-Status और X-Ink-Data-Fetched-At मौजूद हों तो उन्हें जाँचें; सहेजा गया डेटा नया अवलोकन नहीं है।",
  },
  es: {
    searchPrompt: "Escribe una dirección, un hash de transacción, un número de bloque o el nombre de un token en el buscador.",
    apiSources: "Los bloques, las transacciones, los recibos y los saldos proceden del nodo local. El historial de direcciones, los titulares de tokens y las listas del puente proceden del índice Blockscout de Ink, y los gráficos de su servicio de estadísticas. Consulta X-Ink-Data-Status y X-Ink-Data-Fetched-At cuando estén presentes; los datos conservados no son una observación nueva.",
  },
  fr: {
    searchPrompt: "Saisissez une adresse, un hash de transaction, un numéro de bloc ou un nom de jeton dans le champ de recherche.",
    apiSources: "Les blocs, les transactions, les reçus et les soldes viennent du nœud local. L’historique des adresses, les détenteurs de jetons et les listes du pont viennent de l’index Blockscout d’Ink, et les graphiques de son service de statistiques. Vérifiez X-Ink-Data-Status et X-Ink-Data-Fetched-At lorsqu’ils sont présents ; des données conservées ne sont pas une observation récente.",
  },
  ar: {
    searchPrompt: "اكتب عنوانًا أو تجزئة معاملة أو رقم كتلة أو اسم رمز في مربع البحث.",
    apiSources: "تأتي الكتل والمعاملات والإيصالات والأرصدة من العقدة المحلية. ويأتي سجل العناوين ومالكو الرموز وقوائم الجسر من فهرس Blockscout الخاص بـ Ink، والرسوم البيانية من خدمة الإحصاءات التابعة له. تحقق من X-Ink-Data-Status وX-Ink-Data-Fetched-At عند وجودهما؛ فالبيانات المحفوظة ليست رصدًا جديدًا.",
  },
  bn: {
    searchPrompt: "অনুসন্ধান বাক্সে একটি ঠিকানা, লেনদেনের হ্যাশ, ব্লক নম্বর বা টোকেনের নাম লিখুন।",
    apiSources: "ব্লক, লেনদেন, রসিদ ও ব্যালেন্স স্থানীয় নোড থেকে আসে। ঠিকানার ইতিহাস, টোকেনধারী ও ব্রিজের তালিকা Ink Blockscout ইনডেক্স থেকে এবং চার্ট তার পরিসংখ্যান পরিষেবা থেকে আসে। X-Ink-Data-Status ও X-Ink-Data-Fetched-At থাকলে দেখুন; সংরক্ষিত তথ্য নতুন পর্যবেক্ষণ নয়।",
  },
  pt: {
    searchPrompt: "Digite um endereço, o hash de uma transação, um número de bloco ou o nome de um token na caixa de pesquisa.",
    apiSources: "Os blocos, as transações, os recibos e os saldos vêm do nó local. O histórico de endereços, os detentores de tokens e as listas da ponte vêm do índice Blockscout da Ink, e os gráficos vêm do serviço de estatísticas desse índice. Verifique X-Ink-Data-Status e X-Ink-Data-Fetched-At quando presentes; dados salvos não são uma observação recente.",
  },
  ru: {
    searchPrompt: "Введите в строку поиска адрес, хеш транзакции, номер блока или название токена.",
    apiSources: "Блоки, транзакции, квитанции и балансы поступают с локального узла. История адресов, держатели токенов и списки моста — из индекса Blockscout сети Ink, графики — из его службы статистики. Проверяйте X-Ink-Data-Status и X-Ink-Data-Fetched-At, если они есть; сохранённые данные не являются свежим наблюдением.",
  },
  ja: {
    searchPrompt: "検索欄にアドレス、トランザクションハッシュ、ブロック番号、またはトークン名を入力してください。",
    apiSources: "ブロック、トランザクション、レシート、残高はローカルノードから取得します。アドレスの履歴、トークン保有者、ブリッジの一覧は Ink の Blockscout インデックスから、チャートはその統計サービスから取得します。X-Ink-Data-Status と X-Ink-Data-Fetched-At がある場合は確認してください。保存済みのデータは最新の観測値ではありません。",
  },
};

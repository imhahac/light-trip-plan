/**
 * travelPhraseCards.js
 * ⭐6.2 旅遊指指通大字卡語料庫（日／韓／泰／英 4 語 × 6 大分類 × 68 句）
 * - 完整支援 App 三語介面（zh-TW / en / ja）母語標題自動切換
 * - 內建羅馬拼音發音提示、泰文男／女敬語同步轉換、4 層目的地自動選語推導
 */

export const PHRASE_LANGUAGES = [
    { id: 'ja', label: '🇯🇵 日本語' },
    { id: 'ko', label: '🇰🇷 한국어' },
    { id: 'th', label: '🇹🇭 ภาษาไทย' },
    { id: 'en', label: '🇺🇸 English' },
];

export const PHRASE_CATEGORIES = [
    { id: 'greeting', icon: '👋', label: '打招呼', labelKey: 'taxiCard.catGreeting' },
    { id: 'dining', icon: '🍽️', label: '餐廳', labelKey: 'taxiCard.catDining' },
    { id: 'hotel', icon: '🏨', label: '住宿', labelKey: 'taxiCard.catHotel' },
    { id: 'transport', icon: '🚆', label: '交通', labelKey: 'taxiCard.catTransport' },
    { id: 'shopping', icon: '🛍️', label: '購物免稅', labelKey: 'taxiCard.catShopping' },
    { id: 'emergency', icon: '🆘', label: '緊急求助', labelKey: 'taxiCard.catEmergency' },
];

/**
 * 依目前 App 語系（zh-TW / en / ja）取得字卡的母語說明標題
 */
export function getPhraseTitle(card, uiLocale = 'zh-TW') {
    if (!card) return '';
    const loc = String(uiLocale || 'zh-TW');
    if (card.titles) {
        if (card.titles[loc]) return card.titles[loc];
        if (loc.startsWith('en') && card.titles.en) return card.titles.en;
        if (loc.startsWith('ja') && card.titles.ja) return card.titles.ja;
        if (card.titles['zh-TW']) return card.titles['zh-TW'];
    }
    return card.zhTitle || '';
}

/**
 * 將泰文敬語雙寫（ครับ/ค่ะ、นะครับ/คะ、ไหมครับ/คะ）依使用者性別轉換
 */
export function formatThaiPoliteText(text, gender = 'male') {
    const raw = String(text || '');
    if (!raw) return '';
    const isFemale = gender === 'female';
    return raw
        .replace(/ไหมครับ\/คะ/g, isFemale ? 'ไหมคะ' : 'ไหมครับ')
        .replace(/นะครับ\/คะ/g, isFemale ? 'นะคะ' : 'นะครับ')
        .replace(/ครับ\/ค่ะ/g, isFemale ? 'ค่ะ' : 'ครับ')
        .replace(/ครับ\/คะ/g, isFemale ? 'คะ' : 'ครับ');
}

/**
 * 同步轉換泰文羅馬拼音中的男／女敬語（khrap/kha、na khrap/kha、mai khrap/kha）
 */
export function formatThaiRomaji(romaji, gender = 'male') {
    const raw = String(romaji || '');
    if (!raw) return '';
    const isFemale = gender === 'female';
    return raw
        .replace(/mai khrap\/kha/gi, isFemale ? 'mai kha' : 'mai khrap')
        .replace(/na khrap\/kha/gi, isFemale ? 'na kha' : 'na khrap')
        .replace(/khrap\/kha/gi, isFemale ? 'kha' : 'khrap');
}

/**
 * 統一產出大字卡顯示／複製／發音的目標語句與羅馬拼音
 */
export function getPhraseDisplayPayload(card, { langId = 'ja', thaiGender = 'male' } = {}) {
    if (!card) return { text: '', romaji: '' };
    const rawText = String(card[langId] || card.en || card.ja || '');
    const text = langId === 'th' ? formatThaiPoliteText(rawText, thaiGender) : rawText;

    if (langId === 'en') {
        return { text, romaji: '' };
    }
    const rawRomaji = String(card.romaji?.[langId] || '');
    const romaji = langId === 'th' ? formatThaiRomaji(rawRomaji, thaiGender) : rawRomaji;
    return { text, romaji };
}

const JA_KEYWORDS = /日本|東京|大阪|京都|北海道|札幌|沖繩|那霸|福岡|名古屋|神戶|奈良|橫濱|箱根|河口湖|越後湯澤|輕井澤|金澤|廣島|仙台|熊本|鹿兒島|japan|tokyo|osaka|kyoto|hokkaido|sapporo|okinawa|fukuoka|nagoya|kobe|nara|yokohama|hakone|yuzawa|karuizawa|kanazawa|hiroshima|sendai/i;
const KO_KEYWORDS = /韓國|南韓|首爾|釜山|濟州|大邱|仁川|慶州|全州|水原|明洞|弘大|江南|korea|seoul|busan|jeju|daegu|incheon|gyeongju|myeongdong|hongdae/i;
const TH_KEYWORDS = /泰國|曼谷|清邁|普吉|芭達雅|芭堤雅|華欣|蘇美|喀比|清萊|大城|thailand|bangkok|chiang\s?mai|phuket|pattaya|hua\s?hin|samui|krabi|ayutthaya/i;
const EN_REGION_KEYWORDS = /美國|英國|加拿大|澳洲|紐西蘭|新加坡|香港|澳門|法國|德國|義大利|西班牙|瑞士|荷蘭|歐洲|倫敦|巴黎|紐約|洛杉磯|舊金山|雪梨|墨爾本|溫哥華|多倫多|usa|united states|uk|london|paris|new york|los angeles|san francisco|singapore|hong kong|australia|sydney|melbourne|canada|europe|switzerland|italy|spain|germany/i;

function matchKeywordsToLang(text) {
    if (!text) return '';
    if (JA_KEYWORDS.test(text)) return 'ja';
    if (KO_KEYWORDS.test(text)) return 'ko';
    if (TH_KEYWORDS.test(text)) return 'th';
    if (EN_REGION_KEYWORDS.test(text)) return 'en';
    return '';
}

/**
 * 4 層目的地自動選語推導：
 * ① 當前地點／地址之明確當地文字（日文假名→ja、韓文諺文→ko、泰文→th）
 * ② 旅程主檔 trip.title / destination / syncChannel 關鍵字（避免東京行程點桃園機場誤判為 en）
 * ③ 當前地址／地點名稱中的國家與城市關鍵字
 * ④ 預設回退（避開與母語介面重疊：若 uiLocale 為 ja 則預設 en，其餘預設 ja）
 */
export function detectPhraseLangFromContext({ trip = null, address = '', title = '', uiLocale = 'zh-TW' } = {}) {
    const placeText = `${title || ''} ${address || ''}`.trim();

    // ① 明確當地文字腳本（優先度最高：即使雙國行程也能精準辨識）
    if (/[\u3040-\u30ff]/.test(placeText)) return 'ja';
    if (/[\uac00-\ud7af\u1100-\u11ff]/.test(placeText)) return 'ko';
    if (/[\u0e00-\u0e7f]/.test(placeText)) return 'th';

    // ② 旅程主檔關鍵字
    const tripText = `${trip?.title || ''} ${trip?.destination || ''} ${trip?.syncChannel || ''}`.trim();
    const fromTrip = matchKeywordsToLang(tripText);
    if (fromTrip) return fromTrip;

    // ③ 當前地點／地址關鍵字
    const fromPlace = matchKeywordsToLang(placeText);
    if (fromPlace) return fromPlace;

    // ④ 預設回退（避免與 App UI 語系重疊）
    if (String(uiLocale || '').startsWith('ja')) return 'en';
    return 'ja';
}

export function buildTravelPhraseCards({ adults = 2, children = 0 } = {}) {
    const a = Math.max(1, Number(adults) || 1);
    const c = Math.max(0, Number(children) || 0);

    const adultLabelEn = a === 1 ? '1 adult' : `${a} adults`;
    const childLabelEn = c === 1 ? '1 child' : `${c} children`;

    return [
        // ── 👋 打招呼與日常溝通 (12) ─────────────────────────────────────
        {
            id: 'greet_hello',
            category: 'greeting',
            icon: '👋',
            zhTitle: '您好／打擾了',
            titles: { 'zh-TW': '您好／打擾了', en: 'Hello / Excuse me', ja: 'こんにちは／すみません' },
            ja: 'こんにちは。\nすみません、少しよろしいでしょうか？',
            ko: '안녕하세요.\n실례지만 잠시만 여쭤봐도 될까요?',
            th: 'สวัสดีครับ/ค่ะ\nขอรบกวนสอบถามหน่อยได้ไหมครับ/คะ?',
            en: 'Hello.\nExcuse me, may I ask you a quick question?',
            romaji: {
                ja: 'Konnichiwa. Sumimasen, sukoshi yoroshii deshou ka?',
                ko: 'Annyeonghaseyo. Sillyejiman jamsiman yeojjwobwado doelkkayo?',
                th: 'Sawatdee khrap/kha. Kho ropkuan soptham noi dai mai khrap/kha?',
            },
        },
        {
            id: 'greet_thank_you',
            category: 'greeting',
            icon: '🙏',
            zhTitle: '非常感謝您的幫忙',
            titles: { 'zh-TW': '非常感謝您的幫忙', en: 'Thank you very much', ja: 'ありがとうございます' },
            ja: 'ありがとうございます。\nとても助かりました！',
            ko: '정말 감사합니다.\n큰 도움이 되었어요!',
            th: 'ขอบคุณมากครับ/ค่ะ\nช่วยได้เยอะเลยครับ/ค่ะ!',
            en: 'Thank you so much.\nThat was really helpful!',
            romaji: {
                ja: 'Arigatou gozaimasu. Totemo tasukarimashita!',
                ko: 'Jeongmal gamsahamnida. Keun doumi doeeosseoyo!',
                th: 'Khopkhun mak khrap/kha. Chuai dai yoe loei khrap/kha!',
            },
        },
        {
            id: 'greet_excuse_me',
            category: 'greeting',
            icon: '🙋',
            zhTitle: '不好意思／借過一下',
            titles: { 'zh-TW': '不好意思／借過一下', en: 'Excuse me (passing through)', ja: 'すみません、通してください' },
            ja: 'すみません、\n少し通してください。',
            ko: '실례합니다,\n잠시 지나갈게요.',
            th: 'ขอโทษนะครับ/คะ\nขอทางหน่อยครับ/ค่ะ',
            en: 'Excuse me,\nmay I get through please?',
            romaji: {
                ja: 'Sumimasen, sukoshi tooshite kudasai.',
                ko: 'Sillyehamnida, jamsi jinagalgeyo.',
                th: 'Kho thot na khrap/kha, kho thang noi khrap/kha.',
            },
        },
        {
            id: 'greet_sorry',
            category: 'greeting',
            icon: '🙇',
            zhTitle: '不好意思，非常抱歉',
            titles: { 'zh-TW': '不好意思，非常抱歉', en: 'I am very sorry', ja: '申し訳ありません' },
            ja: '申し訳ありません。\nすみませんでした。',
            ko: '죄송합니다.\n정말 미안합니다.',
            th: 'ขอโทษจริง ๆ ครับ/ค่ะ\nขออภัยด้วยนะครับ/คะ',
            en: 'I am so sorry.\nPlease excuse me.',
            romaji: {
                ja: 'Moushiwake arimasen. Sumimasen deshita.',
                ko: 'Joesonghamnida. Jeongmal mianhamnida.',
                th: 'Kho thot ching ching khrap/kha. Kho aphai duai na khrap/kha.',
            },
        },
        {
            id: 'greet_speak_slowly',
            category: 'greeting',
            icon: '🐢',
            zhTitle: '我不太會說當地語言，請說慢一點',
            titles: { 'zh-TW': '我不太會說當地語言，請說慢一點', en: 'Please speak more slowly', ja: 'ゆっくり話していただけますか？' },
            ja: '日本語があまり話せません。\nもう少しゆっくり話していただけますか？',
            ko: '한국어를 잘 못합니다.\n조금만 천천히 말씀해 주시겠어요?',
            th: 'พูดภาษาไทยไม่ค่อยได้ครับ/ค่ะ\nช่วยพูดช้า ๆ หน่อยได้ไหมครับ/คะ?',
            en: 'English is not my first language.\nCould you please speak a little slower?',
            romaji: {
                ja: 'Nihongo ga amari hanasemasen. Mou sukoshi yukkuri hanashite itadakemasu ka?',
                ko: 'Hangugeoreul jal mothamnida. Jogeumman cheoncheonhi malsseumhae jusigesseoyo?',
                th: 'Phut phasa Thai mai khoi dai khrap/kha. Chuai phut cha cha noi dai mai khrap/kha?',
            },
        },
        {
            id: 'greet_english',
            category: 'greeting',
            icon: '🌐',
            zhTitle: '請問可以說英文嗎？',
            titles: { 'zh-TW': '請問可以說英文嗎？', en: 'Do you speak English?', ja: '英語は話せますか？' },
            ja: '英語は話せますか？',
            ko: '영어로 말씀해 주실 수 있나요?',
            th: 'พูดภาษาอังกฤษได้ไหมครับ/คะ?',
            en: 'Do you speak English?',
            romaji: {
                ja: 'Eigo wa hanasemasu ka?',
                ko: 'Yeongeoro malsseumhae jusil su innayo?',
                th: 'Phut phasa Angkrit dai mai khrap/kha?',
            },
        },
        {
            id: 'greet_take_photo',
            category: 'greeting',
            icon: '📷',
            zhTitle: '請問可以幫我們拍張照嗎？',
            titles: { 'zh-TW': '請問可以幫我們拍張照嗎？', en: 'Could you take a photo for us?', ja: '写真を撮っていただけますか？' },
            ja: 'すみません、\n写真を撮っていただけますか？',
            ko: '죄송하지만\n사진 좀 찍어 주실 수 있나요?',
            th: 'รบกวนช่วยถ่ายรูปให้หน่อยได้ไหมครับ/คะ?',
            en: 'Excuse me,\ncould you please take a photo for us?',
            romaji: {
                ja: 'Sumimasen, shashin wo totte itadakemasu ka?',
                ko: 'Joesonghajiman sajin jom jjigeo jusil su innayo?',
                th: 'Ropkuan chuai thai rup hai noi dai mai khrap/kha?',
            },
        },
        {
            id: 'greet_how_much',
            category: 'greeting',
            icon: '💴',
            zhTitle: '請問這個多少錢？',
            titles: { 'zh-TW': '請問這個多少錢？', en: 'How much is this?', ja: 'これはいくらですか？' },
            ja: 'これはいくらですか？',
            ko: '이거 얼마예요?',
            th: 'อันนี้ราคาเท่าไหร่ครับ/คะ?',
            en: 'How much is this?',
            romaji: {
                ja: 'Kore wa ikura desu ka?',
                ko: 'Igeo eolmayeyo?',
                th: 'An ni rakha thao rai khrap/kha?',
            },
        },
        {
            id: 'greet_no_thanks',
            category: 'greeting',
            icon: '👌',
            zhTitle: '不用了，沒關係，謝謝',
            titles: { 'zh-TW': '不用了，沒關係，謝謝', en: 'No thank you, I am fine', ja: '大丈夫です、ありがとう' },
            ja: '大丈夫です。\nありがとうございます。',
            ko: '괜찮습니다.\n감사합니다.',
            th: 'ไม่เป็นไรครับ/ค่ะ\nขอบคุณมากครับ/ค่ะ',
            en: 'No thank you, I am good.\nThank you!',
            romaji: {
                ja: 'Daijoubu desu. Arigatou gozaimasu.',
                ko: 'Gwaenchanseumnida. Gamsahamnida.',
                th: 'Mai pen rai khrap/kha. Khopkhun mak khrap/kha.',
            },
        },
        {
            id: 'greet_repeat',
            category: 'greeting',
            icon: '🔁',
            zhTitle: '可以麻煩再說一次嗎？',
            titles: { 'zh-TW': '可以麻煩再說一次嗎？', en: 'Could you repeat that?', ja: 'もう一度お願いします' },
            ja: 'すみません、\nもう一度言っていただけますか？',
            ko: '죄송하지만\n다시 한 번 말씀해 주시겠어요?',
            th: 'ขอโทษครับ/ค่ะ\nช่วยพูดอีกครั้งได้ไหมครับ/คะ?',
            en: 'Excuse me,\ncould you please say that again?',
            romaji: {
                ja: 'Sumimasen, mou ichido itte itadakemasu ka?',
                ko: 'Joesonghajiman dasi han beon malsseumhae jusigesseoyo?',
                th: 'Kho thot khrap/kha. Chuai phut ik khrang dai mai khrap/kha?',
            },
        },
        {
            id: 'greet_write_down',
            category: 'greeting',
            icon: '✍️',
            zhTitle: '可以請您寫下來（或指給我看）嗎？',
            titles: { 'zh-TW': '可以請您寫下來（或指給我看）嗎？', en: 'Could you write it down or point?', ja: '書いて（指さして）いただけますか？' },
            ja: 'ここに書いていただけますか？\n（または指さしていただけますか？）',
            ko: '여기에 적어 주실 수 있나요?\n(또는 가리켜 주시겠어요?)',
            th: 'ช่วยเขียนให้หน่อยได้ไหมครับ/คะ?\n(หรือชี้ให้ดูก็ได้ครับ/ค่ะ)',
            en: 'Could you please write it down here?\n(Or point to it for me?)',
            romaji: {
                ja: 'Koko ni kaite itadakemasu ka? (Matawa yubisashite itadakemasu ka?)',
                ko: 'Yeogie jeogeo jusil su innayo? (Ttoneun garikyeo jusigesseoyo?)',
                th: 'Chuai khian hai noi dai mai khrap/kha? (Rue chi hai du ko dai khrap/kha.)',
            },
        },
        {
            id: 'greet_goodbye',
            category: 'greeting',
            icon: '😊',
            zhTitle: '辛苦了／謝謝，再見',
            titles: { 'zh-TW': '辛苦了／謝謝，再見', en: 'Thank you, goodbye!', ja: 'ありがとうございました、また来ます' },
            ja: 'ありがとうございました。\nまた来ます！',
            ko: '감사했습니다.\n안녕히 계세요!',
            th: 'ขอบคุณมากครับ/ค่ะ\nลาก่อนนะครับ/คะ!',
            en: 'Thank you very much.\nHave a great day, goodbye!',
            romaji: {
                ja: 'Arigatou gozaimashita. Mata kimasu!',
                ko: 'Gamsahaesseumnida. Annyeonghi gyeseyo!',
                th: 'Khopkhun mak khrap/kha. La kon na khrap/kha!',
            },
        },

        // ── 🍽️ 餐廳與點餐 (12) ──────────────────────────────────────────
        {
            id: 'dining_wait',
            category: 'dining',
            icon: '🍽️',
            zhTitle: `餐廳候位（大人 ${a} 位${c > 0 ? `、小孩 ${c} 位` : ''}）`,
            titles: {
                'zh-TW': `餐廳候位（大人 ${a} 位${c > 0 ? `、小孩 ${c} 位` : ''}）`,
                en: `Table for ${adultLabelEn}${c > 0 ? ` & ${childLabelEn}` : ''}`,
                ja: `順番待ち（大人 ${a}名${c > 0 ? `・子供 ${c}名` : ''}）`,
            },
            dynamicPeople: true,
            ja: c > 0
                ? `大人 ${a}名、子供 ${c}名です。\nどのくらい待ちますか？`
                : `${a}名です。\nどのくらい待ちますか？`,
            ko: c > 0
                ? `어른 ${a}명, 아이 ${c}명입니다.\n얼마나 기다려야 하나요?`
                : `${a}명입니다.\n얼마나 기다려야 하나요?`,
            th: c > 0
                ? `ผู้ใหญ่ ${a} คน เด็ก ${c} คนครับ/ค่ะ\nต้องรอนานไหมครับ/คะ?`
                : `${a} คนครับ/ค่ะ\nต้องรอนานไหมครับ/คะ?`,
            en: c > 0
                ? `Table for ${adultLabelEn} and ${childLabelEn}, please.\nHow long is the wait?`
                : `Table for ${a}, please.\nHow long is the wait?`,
            romaji: {
                ja: c > 0
                    ? `Otona ${a}-mei, kodomo ${c}-mei desu. Dono kurai machimasu ka?`
                    : `${a}-mei desu. Dono kurai machimasu ka?`,
                ko: c > 0
                    ? `Eoreun ${a}-myeong, ai ${c}-myeong-imnida. Eolmana gidaryeoya hanayo?`
                    : `${a}-myeong-imnida. Eolmana gidaryeoya hanayo?`,
                th: c > 0
                    ? `Phu yai ${a} khon, dek ${c} khon khrap/kha. Tong ro nan mai khrap/kha?`
                    : `${a} khon khrap/kha. Tong ro nan mai khrap/kha?`,
            },
        },
        {
            id: 'dining_reservation',
            category: 'dining',
            icon: '📅',
            zhTitle: '我有預約訂位',
            titles: { 'zh-TW': '我有預約訂位', en: 'I have a reservation', ja: '予約しています' },
            ja: '予約しています。\n名前はこちらです。',
            ko: '예약했습니다.\n예약자 이름은 여기 있습니다.',
            th: 'จองโต๊ะไว้แล้วครับ/ค่ะ\nชื่อที่จองตามนี้ครับ/ค่ะ',
            en: 'I have a reservation.\nHere is the name on the booking.',
            romaji: {
                ja: 'Yoyaku shite imasu. Namae wa kochira desu.',
                ko: 'Yeyakhaesseumnida. Yeyakja ireumeun yeogi isseumnida.',
                th: 'Chong to wai laeo khrap/kha. Chue thi chong tam ni khrap/kha.',
            },
        },
        {
            id: 'dining_menu',
            category: 'dining',
            icon: '📖',
            zhTitle: '請給我中文／英文（或圖片）菜單',
            titles: { 'zh-TW': '請給我中文／英文（或圖片）菜單', en: 'English / picture menu, please', ja: '英語・中国語・写真付きメニュー' },
            ja: '英語か中国語、または写真付きの\nメニューはありますか？',
            ko: '영어, 중국어 또는 사진이 있는\n메뉴판이 있나요?',
            th: 'มีเมนูภาษาอังกฤษ ภาษาจีน\nหรือแบบมีรูปภาพไหมครับ/คะ?',
            en: 'Do you have an English, Chinese,\nor picture menu?',
            romaji: {
                ja: 'Eigo ka Chuugokugo, matawa shashin-tsuki no menyuu wa arimasu ka?',
                ko: 'Yeongeo, Junggugeo ttoneun sajini inneun menyupani innayo?',
                th: 'Mi menu phasa Angkrit, phasa Chin, rue baep mi rupphap mai khrap/kha?',
            },
        },
        {
            id: 'dining_recommend',
            category: 'dining',
            icon: '⭐',
            zhTitle: '請問有什麼招牌推薦菜嗎？',
            titles: { 'zh-TW': '請問有什麼招牌推薦菜嗎？', en: 'What do you recommend?', ja: 'おすすめの人気メニューは？' },
            ja: 'おすすめの人気メニューは\nどれですか？',
            ko: '여기에서 제일 잘 나가는\n추천 메뉴가 뭐예요?',
            th: 'เมนูแนะนำยอดนิยมของร้าน\nคืออะไรครับ/คะ?',
            en: 'What are your most popular\nor recommended dishes?',
            romaji: {
                ja: 'Osusume no ninki menyuu wa dore desu ka?',
                ko: 'Yeogieseo jeil jal naganeun chucheon menyuga mwoyeyo?',
                th: 'Menu naenam yot niyom khong ran khue arai khrap/kha?',
            },
        },
        {
            id: 'no_raw_food',
            category: 'dining',
            icon: '🚫',
            zhTitle: '不吃生食／請幫我煮熟',
            titles: { 'zh-TW': '不吃生食／請幫我煮熟', en: 'No raw food / well cooked please', ja: '生もの不可／よく火を通して' },
            ja: '生ものが食べられません。\nよく火を通していただけますか？',
            ko: '날음식을 못 먹습니다.\n완전히 익혀 주실 수 있나요?',
            th: 'ทานอาหารดิบไม่ได้ครับ/ค่ะ\nช่วยทำให้สุกหน่อยได้ไหมครับ/คะ?',
            en: 'I cannot eat raw food.\nCould you please cook it thoroughly?',
            romaji: {
                ja: 'Namamono ga taberaremasen. Yoku hi wo tooshite itadakemasu ka?',
                ko: 'Nareumsigeul mot meokseumnida. Wanjeonhi ikhyeo jusil su innayo?',
                th: 'Than ahan dip mai dai khrap/kha. Chuai tham hai suk noi dai mai khrap/kha?',
            },
        },
        {
            id: 'allergy_no_beef',
            category: 'dining',
            icon: '⚠️',
            zhTitle: '過敏提醒：不吃牛肉／甲殼類',
            titles: { 'zh-TW': '過敏提醒：不吃牛肉／甲殼類', en: 'Allergy: No beef / shellfish', ja: 'アレルギー：牛肉・甲殻類抜き' },
            ja: 'アレルギーがあります。\n牛肉・エビ・カニを抜いてください。',
            ko: '알레르기가 있습니다.\n소고기, 새우, 게는 빼주세요.',
            th: 'แพ้อาหารครับ/ค่ะ\nไม่ใส่เนื้อวัว กุ้ง และปูนะครับ/คะ',
            en: 'I have a food allergy.\nPlease no beef, shrimp, or crab.',
            romaji: {
                ja: 'Arerugii ga arimasu. Gyuuniku, ebi, kani wo nuite kudasai.',
                ko: 'Allereugiga isseumnida. Sogogi, saeu, geneun ppaejuseyo.',
                th: 'Phae ahan khrap/kha. Mai sai nuea wua, kung, lae pu na khrap/kha.',
            },
        },
        {
            id: 'dining_no_spicy',
            category: 'dining',
            icon: '🌶️',
            zhTitle: '請不要加辣（或微辣即可）',
            titles: { 'zh-TW': '請不要加辣（或微辣即可）', en: 'No spicy / mild please', ja: '辛さなし／控えめでお願いします' },
            ja: '辛いのが苦手です。\n辛くないように（または控えめに）できますか？',
            ko: '매운 걸 잘 못 먹어요.\n안 맵게 (또는 덜 맵게) 해주세요.',
            th: 'ทานเผ็ดไม่ค่อยได้ครับ/ค่ะ\nไม่ใส่พริก (หรือเผ็ดน้อย) นะครับ/คะ',
            en: 'I cannot handle spicy food.\nPlease make it non-spicy (or mild).',
            romaji: {
                ja: 'Karai no ga nigate desu. Karakunai you ni (matawa hikaeme ni) dekimasu ka?',
                ko: 'Maeun geol jal mot meogeoyo. An maepge (ttoneun deol maepge) haejuseyo.',
                th: 'Than phet mai khoi dai khrap/kha. Mai sai phrik (rue phet noi) na khrap/kha.',
            },
        },
        {
            id: 'dining_no_coriander',
            category: 'dining',
            icon: '🌿',
            zhTitle: '請不要加香菜／蔥／蒜',
            titles: { 'zh-TW': '請不要加香菜／蔥／蒜', en: 'No cilantro / green onion / garlic', ja: 'パクチー・ネギ・ニンニク抜き' },
            ja: 'パクチー・ネギ・ニンニクを\n抜いていただけますか？',
            ko: '고수, 파, 마늘은\n빼 주실 수 있나요?',
            th: 'ไม่ใส่ผักชี ต้นหอม และกระเทียม\nได้ไหมครับ/คะ?',
            en: 'Could you please leave out\ncilantro, green onions, and garlic?',
            romaji: {
                ja: 'Pakuchii, negi, ninniku wo nuite itadakemasu ka?',
                ko: 'Gosu, pa, maneureun ppae jusil su innayo?',
                th: 'Mai sai phakchi, tonhom, lae krathiam dai mai khrap/kha?',
            },
        },
        {
            id: 'dining_water_no_ice',
            category: 'dining',
            icon: '💧',
            zhTitle: '請給我水／飲料去冰',
            titles: { 'zh-TW': '請給我水／飲料去冰', en: 'Water / No ice please', ja: 'お水ください／氷なしで' },
            ja: 'お水をいただけますか？\n（飲み物は氷なしでお願いします）',
            ko: '물 좀 주실 수 있나요?\n(음료는 얼음 빼주세요)',
            th: 'ขอน้ำเปล่าหน่อยครับ/ค่ะ\n(เครื่องดื่มไม่ใส่น้ำแข็งนะครับ/คะ)',
            en: 'Could I have some water, please?\n(No ice in the drink, please.)',
            romaji: {
                ja: 'Omizu wo itadakemasu ka? (Nomimono wa koori nashi de onegaishimasu.)',
                ko: 'Mul jom jusil su innayo? (Eumnyoneun eoreum ppaejuseyo.)',
                th: 'Kho nam plao noi khrap/kha. (Khrueangduem mai sai namkhaeng na khrap/kha.)',
            },
        },
        {
            id: 'dining_takeaway',
            category: 'dining',
            icon: '🥡',
            zhTitle: '請問可以打包外帶嗎？',
            titles: { 'zh-TW': '請問可以打包外帶嗎？', en: 'Can I get this to go?', ja: '持ち帰りできますか？' },
            ja: 'テイクアウト（持ち帰り）は\nできますか？',
            ko: '남은 음식 포장(테이크아웃)\n가능한가요?',
            th: 'ขอห่อกลับบ้าน\nได้ไหมครับ/คะ?',
            en: 'Could we pack this to go\n(takeaway), please?',
            romaji: {
                ja: 'Teikuauto (mochikaeri) wa dekimasu ka?',
                ko: 'Nameun eumsik pojang (teikeuaut) ganeunghangayo?',
                th: 'Kho ho klap ban dai mai khrap/kha?',
            },
        },
        {
            id: 'dining_check_please',
            category: 'dining',
            icon: '🧾',
            zhTitle: '不好意思，麻煩結帳',
            titles: { 'zh-TW': '不好意思，麻煩結帳', en: 'Check, please', ja: 'お会計をお願いします' },
            ja: 'すみません、\nお会計をお願いします。',
            ko: '저기요,\n계산 부탁드립니다.',
            th: 'ขอโทษครับ/ค่ะ\nเก็บเงินด้วยครับ/ค่ะ',
            en: 'Excuse me,\ncould we have the check, please?',
            romaji: {
                ja: 'Sumimasen, okaikei wo onegaishimasu.',
                ko: 'Jeogiyo, gyesan butakdeurimnida.',
                th: 'Kho thot khrap/kha, kep ngoen duai khrap/kha.',
            },
        },
        {
            id: 'dining_split_bill',
            category: 'dining',
            icon: '💳',
            zhTitle: '請問可以分開結帳嗎？',
            titles: { 'zh-TW': '請問可以分開結帳嗎？', en: 'Can we split the bill?', ja: '別々で会計できますか？' },
            ja: 'お会計は別々で\nお願いできますか？',
            ko: '계산은 따로따로\n할 수 있을까요?',
            th: 'ขอแยกบิลจ่าย\nได้ไหมครับ/คะ?',
            en: 'Could we please\npay separately (split the bill)?',
            romaji: {
                ja: 'Okaikei wa betsubetsu de onegai dekimasu ka?',
                ko: 'Gyesaneun ttarottaro hal su isseulkkayo?',
                th: 'Kho yaek bin chai dai mai khrap/kha?',
            },
        },

        // ── 🏨 住宿與飯店 (12) ──────────────────────────────────────────
        {
            id: 'hotel_checkin',
            category: 'hotel',
            icon: '🛎️',
            zhTitle: '我要辦理入住（Check-in）',
            titles: { 'zh-TW': '我要辦理入住（Check-in）', en: 'I would like to check in', ja: 'チェックインをお願いします' },
            ja: 'チェックインをお願いします。\n予約確認書はこちらです。',
            ko: '체크인 부탁드립니다.\n예약 확인서는 여기 있습니다.',
            th: 'ขอเช็คอินครับ/ค่ะ\nใบยืนยันการจองตามนี้ครับ/ค่ะ',
            en: 'I would like to check in, please.\nHere is my booking confirmation.',
            romaji: {
                ja: 'Chekku-in wo onegaishimasu. Yoyaku kakuninsho wa kochira desu.',
                ko: 'Chekeuin butakdeurimnida. Yeyak hwaginseoneun yeogi isseumnida.',
                th: 'Kho chek-in khrap/kha. Bai yuenyan kan chong tam ni khrap/kha.',
            },
        },
        {
            id: 'luggage_store',
            category: 'hotel',
            icon: '🧳',
            zhTitle: '寄放行李（入住前／退房後）',
            titles: { 'zh-TW': '寄放行李（入住前／退房後）', en: 'Store luggage (before/after stay)', ja: '荷物を預けられますか？' },
            ja: 'チェックイン前／チェックアウト後に\n荷物を預かっていただけますか？',
            ko: '체크인 전 / 체크아웃 후에\n짐을 맡길 수 있을까요?',
            th: 'ขอฝากกระเป๋าก่อนเช็คอิน / หลังเช็คเอาท์\nได้ไหมครับ/คะ?',
            en: 'Could you please store our luggage\nbefore check-in / after check-out?',
            romaji: {
                ja: 'Chekku-in mae / chekku-auto go ni nimotsu wo azukatte itadakemasu ka?',
                ko: 'Chekeuin jeon / chekeuaut hue jimeul matgil su isseulkkayo?',
                th: 'Kho fak krapao kon chek-in / lang chek-ao dai mai khrap/kha?',
            },
        },
        {
            id: 'hotel_wifi',
            category: 'hotel',
            icon: '📶',
            zhTitle: '請問 Wi-Fi 密碼是多少？',
            titles: { 'zh-TW': '請問 Wi-Fi 密碼是多少？', en: 'What is the Wi-Fi password?', ja: 'Wi-Fiのパスワードは？' },
            ja: 'Wi-Fiのパスワードを\n教えていただけますか？',
            ko: '와이파이 비밀번호가\n어떻게 되나요?',
            th: 'รหัสผ่าน Wi-Fi คืออะไรครับ/คะ?',
            en: 'Could you tell me\nthe Wi-Fi password, please?',
            romaji: {
                ja: 'Waifai no pasuwaado wo oshiete itadakemasu ka?',
                ko: 'Waipai bimilbeonhoga eotteoke doenayo?',
                th: 'Rahat phan Wi-Fi khue arai khrap/kha?',
            },
        },
        {
            id: 'hotel_breakfast',
            category: 'hotel',
            icon: '🥐',
            zhTitle: '請問早餐時間與地點在哪裡？',
            titles: { 'zh-TW': '請問早餐時間與地點在哪裡？', en: 'Breakfast hours & location', ja: '朝食の時間と場所は？' },
            ja: '朝食は何時から何時まで、\nどこで食べられますか？',
            ko: '조식 시간과 장소가\n어떻게 되나요?',
            th: 'อาหารเช้าทานได้กี่โมง\nและอยู่ที่ชั้นไหนครับ/คะ?',
            en: 'What time is breakfast served,\nand where is the dining area?',
            romaji: {
                ja: 'Choushoku wa nanji kara nanji made, doko de taberaremasu ka?',
                ko: 'Josik sigangwa jangsoga eotteoke doenayo?',
                th: 'Ahan chao than dai ki mong lae yu thi chan nai khrap/kha?',
            },
        },
        {
            id: 'hotel_late_checkout',
            category: 'hotel',
            icon: '⏰',
            zhTitle: '請問可以延遲退房嗎？',
            titles: { 'zh-TW': '請問可以延遲退房嗎？', en: 'Is late check-out possible?', ja: 'レイトチェックアウトできますか？' },
            ja: 'レイトチェックアウトはできますか？\n追加料金はいくらですか？',
            ko: '레이트 체크아웃이 가능한가요?\n추가 요금은 얼마인가요?',
            th: 'ขอเช็คเอาท์ช้ากว่าปกติได้ไหมครับ/คะ?\nมีค่าใช้จ่ายเพิ่มเท่าไหร่ครับ/คะ?',
            en: 'Is late check-out available?\nHow much is the extra fee?',
            romaji: {
                ja: 'Reito chekku-auto wa dekimasu ka? Tsuika ryoukin wa ikura desu ka?',
                ko: 'Reiteu chekeuausi ganeunghangayo? Chuga yogeumeun eolmaingayo?',
                th: 'Kho chek-ao cha kwa pokkati dai mai khrap/kha? Mi kha chai chai phoem thao rai khrap/kha?',
            },
        },
        {
            id: 'hotel_call_taxi',
            category: 'hotel',
            icon: '🚕',
            zhTitle: '可以幫我叫一輛計程車嗎？',
            titles: { 'zh-TW': '可以幫我叫一輛計程車嗎？', en: 'Could you call a taxi?', ja: 'タクシーを呼んでいただけますか？' },
            ja: 'タクシーを1台\n呼んでいただけますか？',
            ko: '택시 한 대만\n불러 주실 수 있나요?',
            th: 'ช่วยเรียกแท็กซี่ให้หนึ่งคัน\nได้ไหมครับ/คะ?',
            en: 'Could you please\ncall a taxi for us?',
            romaji: {
                ja: 'Takushii wo ichi-dai yonde itadakemasu ka?',
                ko: 'Taeksi han daeman bulleo jusil su innayo?',
                th: 'Chuai riak thaeksi hai nueng khan dai mai khrap/kha?',
            },
        },
        {
            id: 'hotel_locked_out',
            category: 'hotel',
            icon: '🔑',
            zhTitle: '房卡不小心鎖在房間裡了',
            titles: { 'zh-TW': '房卡不小心鎖在房間裡了', en: 'Locked my key inside the room', ja: 'ルームキーを部屋に忘れました' },
            ja: 'ルームキーを部屋の中に\n置いたまま閉めてしまいました。',
            ko: '방 안에 카드키를 두고\n문을 잠가 버렸어요.',
            th: 'ลืมคีย์การ์ดไว้ในห้อง\nแล้วประตูล็อกครับ/ค่ะ',
            en: 'I accidentally left my room key\ninside and got locked out.',
            romaji: {
                ja: 'Ruumu kii wo heya no naka ni oita mama shimete shimaimashita.',
                ko: 'Bang ane kadeukireul dugo muneul jamga beoryeosseoyo.',
                th: 'Luem khi-kat wai nai hong laeo pratu lok khrap/kha.',
            },
        },
        {
            id: 'hotel_extra_towel',
            category: 'hotel',
            icon: '🛁',
            zhTitle: '請幫我多給一條毛巾／枕頭',
            titles: { 'zh-TW': '請幫我多給一條毛巾／枕頭', en: 'Extra towel / pillow please', ja: 'タオル・枕を追加できますか？' },
            ja: 'タオル（または枕）をもう1つ\nいただけますか？',
            ko: '수건(또는 베개) 하나만\n더 주실 수 있나요?',
            th: 'ขอผ้าเช็ดตัวเพิ่มอีก 1 ผืน (หรือหมอน 1 ใบ)\nได้ไหมครับ/คะ?',
            en: 'Could I have one extra towel\n(or pillow), please?',
            romaji: {
                ja: 'Taoru (matawa makura) wo mou hitotsu itadakemasu ka?',
                ko: 'Sugeon (ttoneun begae) hanaman deo jusil su innayo?',
                th: 'Kho pha chet tua phoem ik nueng phuen (rue mon nueng bai) dai mai khrap/kha?',
            },
        },
        {
            id: 'hotel_room_issue',
            category: 'hotel',
            icon: '🔧',
            zhTitle: '房間的冷氣／熱水／Wi-Fi 好像有問題',
            titles: { 'zh-TW': '房間的冷氣／熱水／Wi-Fi 好像有問題', en: 'AC / hot water / Wi-Fi issue', ja: 'エアコン・お湯・Wi-Fiの不具合' },
            ja: '部屋のエアコン／お湯／Wi-Fiの\n調子が悪いようです。見ていただけますか？',
            ko: '방 에어컨 / 온수 / 와이파이가\n잘 안 돼요. 확인해 주실 수 있나요?',
            th: 'แอร์ / น้ำอุ่น / Wi-Fi ในห้อง\nมีปัญหาครับ/ค่ะ ช่วยดูให้หน่อยได้ไหมครับ/คะ?',
            en: 'The AC / hot water / Wi-Fi in my room\nis not working properly. Could someone check?',
            romaji: {
                ja: 'Heya no eakon / oyu / Waifai no choushi ga warui you desu. Mite itadakemasu ka?',
                ko: 'Bang eeokeon / onsu / waipaiga jal an dwaeyo. Hwaginhae jusil su innayo?',
                th: 'Ae / nam un / Wi-Fi nai hong mi panha khrap/kha. Chuai du hai noi dai mai khrap/kha?',
            },
        },
        {
            id: 'hotel_no_cleaning',
            category: 'hotel',
            icon: '🚪',
            zhTitle: '今天不需打掃，只要更換毛巾即可',
            titles: { 'zh-TW': '今天不需打掃，只要更換毛巾即可', en: 'No housekeeping, just fresh towels', ja: '掃除不要、タオル交換のみ' },
            ja: '今日は掃除不要です。\n新しいタオルだけいただけますか？',
            ko: '오늘은 청소는 괜찮고\n새 수건만 부탁드립니다.',
            th: 'วันนี้ไม่ต้องทำความสะอาดห้องครับ/ค่ะ\nขอเปลี่ยนแค่ผ้าเช็ดตัวก็พอครับ/ค่ะ',
            en: 'No room cleaning needed today.\nCould we just get fresh towels, please?',
            romaji: {
                ja: 'Kyou wa souji fuyou desu. Atarashii taoru dake itadakemasu ka?',
                ko: 'Oneureun cheongsoneun gwaenchanko sae sugeonman butakdeurimnida.',
                th: 'Wan ni mai tong tham khwam sa-at hong khrap/kha. Kho plian khae pha chet tua ko pho khrap/kha.',
            },
        },
        {
            id: 'hotel_laundry_konbini',
            category: 'hotel',
            icon: '🏪',
            zhTitle: '請問附近有便利商店或投幣洗衣機嗎？',
            titles: { 'zh-TW': '請問附近有便利商店或投幣洗衣機嗎？', en: 'Nearby convenience store / laundry', ja: '近くのコンビニ・コインランドリー' },
            ja: '近くにコンビニや\nコインランドリーはありますか？',
            ko: '근처에 편의점이나\n코인 세탁소가 있나요?',
            th: 'แถวนี้มีร้านสะดวกซื้อ\nหรือเครื่องซักผ้าหยอดเหรียญไหมครับ/คะ?',
            en: 'Is there a convenience store\nor coin laundry nearby?',
            romaji: {
                ja: 'Chikaku ni konbini ya koin randorii wa arimasu ka?',
                ko: 'Geuncheoe pyeonuijeomina koin setaksoga innayo?',
                th: 'Thaeo ni mi ran saduak sue rue khrueang sak pha yot rian mai khrap/kha?',
            },
        },
        {
            id: 'hotel_checkout',
            category: 'hotel',
            icon: '✅',
            zhTitle: '我要辦理退房（Check-out）',
            titles: { 'zh-TW': '我要辦理退房（Check-out）', en: 'I would like to check out', ja: 'チェックアウトをお願いします' },
            ja: 'チェックアウトをお願いします。\nお世話になりました。',
            ko: '체크아웃 부탁드립니다.\n잘 머물다 갑니다.',
            th: 'ขอเช็คเอาท์ครับ/ค่ะ\nขอบคุณสำหรับการดูแลครับ/ค่ะ',
            en: 'I would like to check out, please.\nThank you for a wonderful stay!',
            romaji: {
                ja: 'Chekku-auto wo onegaishimasu. Osewa ni narimashita.',
                ko: 'Chekeuaut butakdeurimnida. Jal meomulda gamnida.',
                th: 'Kho chek-ao khrap/kha. Khopkhun samrap kan dulae khrap/kha.',
            },
        },

        // ── 🚆 交通與問路 (12) ──────────────────────────────────────────
        {
            id: 'trans_go_here',
            category: 'transport',
            icon: '📍',
            zhTitle: '請帶我去這個地址／地點',
            titles: { 'zh-TW': '請帶我去這個地址／地點', en: 'Please take me to this address', ja: 'こちらの住所までお願いします' },
            ja: 'こちらの住所（場所）まで\nお願いします。',
            ko: '이 주소(장소)로\n가 주세요.',
            th: 'ช่วยไปส่งที่อยู่นี้ (สถานที่นี้)\nหน่อยครับ/ค่ะ',
            en: 'Please take me\nto this address / place.',
            romaji: {
                ja: 'Kochira no juusho (basho) made onegaishimasu.',
                ko: 'I juso (jangso)-ro ga juseyo.',
                th: 'Chuai pai song thi yu ni (sathan thi ni) noi khrap/kha.',
            },
        },
        {
            id: 'trans_which_platform',
            category: 'transport',
            icon: '🚉',
            zhTitle: '請問往這個車站／月台怎麼走？',
            titles: { 'zh-TW': '請問往這個車站／月台怎麼走？', en: 'Which way to this station / platform?', ja: 'この駅・ホームへの行き方は？' },
            ja: 'この駅／ホームへは\nどちらに行けばいいですか？',
            ko: '이 역 / 승강장으로 가려면\n어느 쪽으로 가야 하나요?',
            th: 'ไปสถานีนี้ / ชานชาลานี้\nต้องเดินไปทางไหนครับ/คะ?',
            en: 'Which way should I go\nfor this station / platform?',
            romaji: {
                ja: 'Kono eki / hoomu e wa dochira ni ikeba ii desu ka?',
                ko: 'I yeok / seunggangjangeuro garyeomyeon eoneu jjogeuro gaya hanayo?',
                th: 'Pai sathani ni / chanchala ni tong doen pai thang nai khrap/kha?',
            },
        },
        {
            id: 'trans_does_train_stop',
            category: 'transport',
            icon: '🚆',
            zhTitle: '請問這班車有停靠這站嗎？',
            titles: { 'zh-TW': '請問這班車有停靠這站嗎？', en: 'Does this train/bus stop here?', ja: 'この電車はここに止まりますか？' },
            ja: 'この電車（バス）は\nこの駅に止まりますか？',
            ko: '이 열차(버스)는\n이 역에 정차하나요?',
            th: 'รถไฟขบวนนี้ (หรือรถบัสคันนี้)\nจอดที่สถานีนี้ไหมครับ/คะ?',
            en: 'Does this train (or bus)\nstop at this station?',
            romaji: {
                ja: 'Kono densha (basu) wa kono eki ni tomarimasu ka?',
                ko: 'I yeolcha (beoseu)-neun i yeoge jeongchahanayo?',
                th: 'Rotfai khabuan ni (rue rotbat khan ni) chot thi sathani ni mai khrap/kha?',
            },
        },
        {
            id: 'trans_buy_ticket',
            category: 'transport',
            icon: '🎫',
            zhTitle: `我要買車票（大人 ${a} 位${c > 0 ? `、小孩 ${c} 位` : ''}）`,
            titles: {
                'zh-TW': `我要買車票（大人 ${a} 位${c > 0 ? `、小孩 ${c} 位` : ''}）`,
                en: `Buy tickets (${adultLabelEn}${c > 0 ? `, ${childLabelEn}` : ''})`,
                ja: `切符購入（大人 ${a}枚${c > 0 ? `・子供 ${c}枚` : ''}）`,
            },
            dynamicPeople: true,
            ja: c > 0
                ? `ここまでの切符を大人 ${a}枚、子供 ${c}枚\nお願いします。`
                : `ここまでの切符を大人 ${a}枚\nお願いします。`,
            ko: c > 0
                ? `여기까지 표 어른 ${a}장, 어린이 ${c}장\n부탁드립니다.`
                : `여기까지 표 어른 ${a}장\n부탁드립니다.`,
            th: c > 0
                ? `ขอซื้อตั๋วไปที่นี่ ผู้ใหญ่ ${a} ใบ เด็ก ${c} ใบ\nครับ/ค่ะ`
                : `ขอซื้อตั๋วไปที่นี่ ผู้ใหญ่ ${a} ใบ\nครับ/ค่ะ`,
            en: c > 0
                ? `Tickets to here: ${adultLabelEn} and ${childLabelEn},\nplease.`
                : `Tickets to here: ${adultLabelEn},\nplease.`,
            romaji: {
                ja: c > 0
                    ? `Koko made no kippu wo otona ${a}-mai, kodomo ${c}-mai onegaishimasu.`
                    : `Koko made no kippu wo otona ${a}-mai onegaishimasu.`,
                ko: c > 0
                    ? `Yeogikkaji pyo eoreun ${a}-jang, eorini ${c}-jang butakdeurimnida.`
                    : `Yeogikkaji pyo eoreun ${a}-jang butakdeurimnida.`,
                th: c > 0
                    ? `Kho sue tua pai thi ni phu yai ${a} bai, dek ${c} bai khrap/kha.`
                    : `Kho sue tua pai thi ni phu yai ${a} bai khrap/kha.`,
            },
        },
        {
            id: 'trans_ic_card',
            category: 'transport',
            icon: '💳',
            zhTitle: '請問哪裡可以買／儲值交通卡？',
            titles: { 'zh-TW': '請問哪裡可以買／儲值交通卡？', en: 'Buy / top up transit IC card', ja: 'ICカードの購入・チャージ場所' },
            ja: '交通系ICカードの購入・チャージは\nどこでできますか？',
            ko: '교통카드 구매나 충전은\n어디서 할 수 있나요?',
            th: 'ซื้อหรือเติมเงินบัตรโดยสาร\nได้ที่ไหนครับ/คะ?',
            en: 'Where can I buy or top up\na transit IC card?',
            romaji: {
                ja: 'Koutsuu-kei IC kaado no kounyuu / chaaji wa doko de dekimasu ka?',
                ko: 'Gyotongkadeu gumaena chungjeoneun eodiseo hal su innayo?',
                th: 'Sue rue toem ngoen bat doi san dai thi nai khrap/kha?',
            },
        },
        {
            id: 'trans_last_train',
            category: 'transport',
            icon: '🌙',
            zhTitle: '請問末班車是幾點？',
            titles: { 'zh-TW': '請問末班車是幾點？', en: 'When is the last train / bus?', ja: '終電・最終バスは何時ですか？' },
            ja: '終電（最終バス）は\n何時ですか？',
            ko: '막차는 몇 시인가요?',
            th: 'รถเที่ยวสุดท้ายหมดกี่โมงครับ/คะ?',
            en: 'What time is the last\ntrain (or bus)?',
            romaji: {
                ja: 'Shuuden (saishuu basu) wa nanji desu ka?',
                ko: 'Makchaneun myeot siingayo?',
                th: 'Rot thiao sutthai mot ki mong khrap/kha?',
            },
        },
        {
            id: 'trans_drop_here',
            category: 'transport',
            icon: '🛑',
            zhTitle: '請在前面路口／這裡讓我下車即可',
            titles: { 'zh-TW': '請在前面路口／這裡讓我下車即可', en: 'Drop me off right here please', ja: 'このあたりで降ろしてください' },
            ja: 'このあたり（次の角）で\n降ろしていただけますか？',
            ko: '여기(앞 사거리)에서\n내려 주세요.',
            th: 'จอดส่งตรงนี้ (หน้าปากซอยข้างหน้า)\nได้เลยครับ/ค่ะ',
            en: 'You can drop me off right here\n(or at the next corner), please.',
            romaji: {
                ja: 'Kono atari (tsugi no kado) de oroshite itadakemasu ka?',
                ko: 'Yeogi (ap sageori)-eseo naeryeo juseyo.',
                th: 'Chot song trong ni (na pak soi khang na) dai loei khrap/kha.',
            },
        },
        {
            id: 'trans_open_trunk',
            category: 'transport',
            icon: '🧳',
            zhTitle: '請幫我開後車廂放行李',
            titles: { 'zh-TW': '請幫我開後車廂放行李', en: 'Please open the trunk', ja: 'トランクを開けていただけますか？' },
            ja: 'トランクを開けていただけますか？',
            ko: '트렁크 좀 열어 주시겠어요?',
            th: 'ช่วยเปิดกระโปรงท้ายรถหน่อยครับ/ค่ะ',
            en: 'Could you please\nopen the trunk for our luggage?',
            romaji: {
                ja: 'Toranku wo akete itadakemasu ka?',
                ko: 'Teureongkeu jom yeoreo jusigesseoyo?',
                th: 'Chuai poet kraprong thai rot noi khrap/kha.',
            },
        },
        {
            id: 'trans_card_ok',
            category: 'transport',
            icon: '📱',
            zhTitle: '請問可以刷信用卡／交通卡嗎？',
            titles: { 'zh-TW': '請問可以刷信用卡／交通卡嗎？', en: 'Can I pay by credit / IC card?', ja: 'カード・IC決済は使えますか？' },
            ja: 'クレジットカードやICカードは\n使えますか？',
            ko: '신용카드나 교통카드\n결제 가능한가요?',
            th: 'จ่ายด้วยบัตรเครดิต บัตรโดยสาร\nหรือสแกนจ่ายได้ไหมครับ/คะ?',
            en: 'Can I pay by credit card\nor contactless / transit card?',
            romaji: {
                ja: 'Kurejitto kaado ya IC kaado wa tsukaemasu ka?',
                ko: 'Sinyongkadeuna gyotongkadeu gyeolje ganeunghangayo?',
                th: 'Chai duai bat khredit, bat doi san, rue sakaen chai dai mai khrap/kha?',
            },
        },
        {
            id: 'trans_how_long',
            category: 'transport',
            icon: '⏱️',
            zhTitle: '請問到這裡大概需要多久？',
            titles: { 'zh-TW': '請問到這裡大概需要多久？', en: 'How long does it take to get there?', ja: 'どのくらい時間がかかりますか？' },
            ja: 'ここまで大体どのくらい\n時間がかかりますか？',
            ko: '여기까지 대략 얼마나\n걸릴까요?',
            th: 'ไปถึงที่นี่ใช้เวลาประมาณ\nกี่นาทีครับ/คะ?',
            en: 'About how long will it take\nto get there?',
            romaji: {
                ja: 'Koko made daitai dono kurai jikan ga kakarimasu ka?',
                ko: 'Yeogikkaji daeryak eolmana geollilkkayo?',
                th: 'Pai thueng thi ni chai wela praman ki nathi khrap/kha?',
            },
        },
        {
            id: 'trans_wrong_train',
            category: 'transport',
            icon: '🔄',
            zhTitle: '我好像搭錯車了，請問怎麼回去？',
            titles: { 'zh-TW': '我好像搭錯車了，請問怎麼回去？', en: 'I took the wrong train/bus', ja: '乗り間違えました、戻り方は？' },
            ja: '乗り間違えてしまいました。\nこの駅へ戻るにはどうすればいいですか？',
            ko: '차를 잘못 탔어요.\n이 역으로 돌아가려면 어떻게 가야 하나요?',
            th: 'เหมือนจะขึ้นรถผิดครับ/ค่ะ\nถ้าจะกลับไปสถานีนี้ต้องไปยังไงครับ/คะ?',
            en: 'I think I took the wrong train/bus.\nHow do I get back to this station?',
            romaji: {
                ja: 'Norimachigaete shimaimashita. Kono eki e modoru ni wa dou sureba ii desu ka?',
                ko: 'Chareul jalmot tasseoyo. I yeogeuro doragaryeomyeon eotteoke gaya hanayo?',
                th: 'Muean cha khuen rot phit khrap/kha. Tha cha klap pai sathani ni tong pai yangngai khrap/kha?',
            },
        },
        {
            id: 'trans_airport_bus',
            category: 'transport',
            icon: '✈️',
            zhTitle: '請問機場巴士／計程車乘車處在哪裡？',
            titles: { 'zh-TW': '請問機場巴士／計程車乘車處在哪裡？', en: 'Airport bus / taxi stand location', ja: '空港バス・タクシー乗り場はどこ？' },
            ja: '空港バス／タクシー乗り場は\nどこですか？',
            ko: '공항버스 / 택시 승강장이\n어디에 있나요?',
            th: 'จุดขึ้นรถบัสไปสนามบิน / จุดขึ้นแท็กซี่\nอยู่ที่ไหนครับ/คะ?',
            en: 'Where is the airport bus stop\nor taxi stand?',
            romaji: {
                ja: 'Kuukou basu / takushii noriba wa doko desu ka?',
                ko: 'Gonghangbeoseu / taeksi seunggangjangi eodie innayo?',
                th: 'Chut khuen rotbat pai sanambin / chut khuen thaeksi yu thi nai khrap/kha?',
            },
        },

        // ── 🛍️ 購物與免稅 (10) ──────────────────────────────────────────
        {
            id: 'split_and_taxfree',
            category: 'shopping',
            icon: '💳',
            zhTitle: '分開結帳 ＋ 辦理免稅（Tax-Free）',
            titles: { 'zh-TW': '分開結帳 ＋ 辦理免稅（Tax-Free）', en: 'Split bill + Tax-Free checkout', ja: '別々会計＋免税手続き' },
            ja: 'お会計は別々でお願いします。\n免税（Tax-Free）の手続きはできますか？',
            ko: '계산은 따로 해주세요.\n면세(Tax-Free) 처리가 가능한가요?',
            th: 'ขอแยกบิลนะครับ/คะ\nทำ Tax-Free ได้ไหมครับ/คะ?',
            en: 'Could we pay separately, please?\nAlso, is Tax-Free shopping available?',
            romaji: {
                ja: 'Okaikei wa betsubetsu de onegaishimasu. Menzei no tetsuzuki wa dekimasu ka?',
                ko: 'Gyesaneun ttaro haejuseyo. Myeonse cheoriga ganeunghangayo?',
                th: 'Kho yaek bin na khrap/kha. Tham Tax-Free dai mai khrap/kha?',
            },
        },
        {
            id: 'shop_other_size',
            category: 'shopping',
            icon: '👕',
            zhTitle: '請問這件有其他尺寸或顏色嗎？',
            titles: { 'zh-TW': '請問這件有其他尺寸或顏色嗎？', en: 'Other sizes or colors available?', ja: '他のサイズ・色はありますか？' },
            ja: 'これの別のサイズや色は\nありますか？',
            ko: '이거 다른 사이즈나\n색상이 있나요?',
            th: 'อันนี้มีไซส์อื่นหรือสีอื่นไหมครับ/คะ?',
            en: 'Do you have this in\nanother size or color?',
            romaji: {
                ja: 'Kore no betsu no saizu ya iro wa arimasu ka?',
                ko: 'Igeo dareun saijeuna saeksangi innayo?',
                th: 'An ni mi sai uen rue si uen mai khrap/kha?',
            },
        },
        {
            id: 'shop_try_on',
            category: 'shopping',
            icon: '🪞',
            zhTitle: '請問可以試穿嗎？',
            titles: { 'zh-TW': '請問可以試穿嗎？', en: 'May I try this on?', ja: '試着してもいいですか？' },
            ja: '試着してもいいですか？',
            ko: '입어 봐도 될까요?',
            th: 'ขอลองใส่ได้ไหมครับ/คะ?',
            en: 'May I try this on, please?',
            romaji: {
                ja: 'Shichaku shite mo ii desu ka?',
                ko: 'Ibeo bwado doelkkayo?',
                th: 'Kho long sai dai mai khrap/kha?',
            },
        },
        {
            id: 'shop_card_pay',
            category: 'shopping',
            icon: '📲',
            zhTitle: '請問可以刷卡或行動支付嗎？',
            titles: { 'zh-TW': '請問可以刷卡或行動支付嗎？', en: 'Credit card / Apple Pay accepted?', ja: 'カード・キャッシュレス決済可？' },
            ja: 'クレジットカードや\nApple Pay・QR決済は使えますか？',
            ko: '신용카드나 애플페이\n결제 가능한가요?',
            th: 'รับบัตรเครดิตหรือสแกนจ่ายไหมครับ/คะ?',
            en: 'Do you accept credit cards\nor Apple Pay / contactless?',
            romaji: {
                ja: 'Kurejitto kaado ya Appuru Pei / QR kessai wa tsukaemasu ka?',
                ko: 'Sinyongkadeuna aepeulpei gyeolje ganeunghangayo?',
                th: 'Rap bat khredit rue sakaen chai mai khrap/kha?',
            },
        },
        {
            id: 'shop_new_one',
            category: 'shopping',
            icon: '📦',
            zhTitle: '可以幫我拿一個全新未拆封的嗎？',
            titles: { 'zh-TW': '可以幫我拿一個全新未拆封的嗎？', en: 'Do you have a brand new sealed one?', ja: '新しい在庫（未開封）はありますか？' },
            ja: '新しい在庫（未開封のもの）は\nありますか？',
            ko: '새 상품(미개봉)으로\n주실 수 있나요?',
            th: 'ขออันใหม่ที่ยังไม่แกะได้ไหมครับ/คะ?',
            en: 'Do you have a brand new,\nunopened one in stock?',
            romaji: {
                ja: 'Atarashii zaiko (mikaifuu no mono) wa arimasu ka?',
                ko: 'Sae sangpum (migaebong)-euro jusil su innayo?',
                th: 'Kho an mai thi yang mai kae dai mai khrap/kha?',
            },
        },
        {
            id: 'shop_bag',
            category: 'shopping',
            icon: '🛍️',
            zhTitle: '請給我一個購物袋（免稅封裝）',
            titles: { 'zh-TW': '請給我一個購物袋（免稅封裝）', en: 'Shopping bag / Tax-Free seal', ja: '袋をお願いします（免税包装）' },
            ja: '袋を1枚お願いします。\n（免税用の袋に分けていただけますか？）',
            ko: '쇼핑백 하나 주세요.\n(면세 포장 부탁드립니다)',
            th: 'ขอถุงใส่ของหนึ่งใบครับ/ค่ะ\n(ช่วยแยกใส่ถุงสำหรับสินค้า Tax-Free ด้วยนะครับ/คะ)',
            en: 'Could I have a shopping bag, please?\n(And seal the tax-free items separately?)',
            romaji: {
                ja: 'Fukuro wo ichi-mai onegaishimasu. (Menzei-you no fukuro ni wakete itadakemasu ka?)',
                ko: 'Syopingbaek hana juseyo. (Myeonse pojang butakdeurimnida.)',
                th: 'Kho thung sai khong nueng bai khrap/kha. (Chuai yaek sai thung samrap sinkha Tax-Free duai na khrap/kha.)',
            },
        },
        {
            id: 'shop_carry_on',
            category: 'shopping',
            icon: '✈️',
            zhTitle: '這個可以帶上飛機嗎（手提／託運）？',
            titles: { 'zh-TW': '這個可以帶上飛機嗎（手提／託運）？', en: 'Carry-on or checked baggage?', ja: '機内持ち込み／預け入れ可？' },
            ja: 'これは機内持ち込み／預け入れ荷物に\n入れられますか？',
            ko: '이건 기내 반입 / 위탁 수하물로\n가져갈 수 있나요?',
            th: 'อันนี้เอาขึ้นเครื่อง หรือต้องโหลดใต้เครื่องครับ/คะ?',
            en: 'Can I bring this in carry-on,\nor does it need to be checked in?',
            romaji: {
                ja: 'Kore wa kinai mochikomi / azukeire nimotsu ni ireraremasu ka?',
                ko: 'Igeon ginae banip / witak suhamullo gajyeogal su innayo?',
                th: 'An ni ao khuen khrueang rue tong lot tai khrueang khrap/kha?',
            },
        },
        {
            id: 'shop_tax_counter',
            category: 'shopping',
            icon: '🏷️',
            zhTitle: '請問退稅櫃檯在哪裡？',
            titles: { 'zh-TW': '請問退稅櫃檯在哪裡？', en: 'Where is the Tax Refund counter?', ja: '免税カウンターはどこですか？' },
            ja: '免税カウンターは\nどこにありますか？',
            ko: '택스 리펀(면세) 카운터가\n어디에 있나요?',
            th: 'เคาน์เตอร์ทำ Tax Refund\nอยู่ที่ไหนครับ/คะ?',
            en: 'Where is the\nTax Refund counter?',
            romaji: {
                ja: 'Menzei kauntaa wa doko ni arimasu ka?',
                ko: 'Taekseu ripeon kaunteoga eodie innayo?',
                th: 'Khaontoe tham Tax Refund yu thi nai khrap/kha?',
            },
        },
        {
            id: 'shop_just_looking',
            category: 'shopping',
            icon: '👀',
            zhTitle: '我先看看就好，謝謝',
            titles: { 'zh-TW': '我先看看就好，謝謝', en: 'Just looking, thank you', ja: '見ているだけです、ありがとう' },
            ja: '見ているだけです。\nありがとうございます。',
            ko: '그냥 구경하고 있어요.\n감사합니다.',
            th: 'ขอดูก่อนนะครับ/คะ\nขอบคุณครับ/ค่ะ',
            en: 'I am just looking,\nthank you!',
            romaji: {
                ja: 'Mite iru dake desu. Arigatou gozaimasu.',
                ko: 'Geunyang gugyeonghago isseoyo. Gamsahamnida.',
                th: 'Kho du kon na khrap/kha. Khopkhun khrap/kha.',
            },
        },
        {
            id: 'shop_receipt',
            category: 'shopping',
            icon: '🧾',
            zhTitle: '請給我收據／明細',
            titles: { 'zh-TW': '請給我收據／明細', en: 'Receipt, please', ja: 'レシートをいただけますか？' },
            ja: 'レシート（領収書）を\nいただけますか？',
            ko: '영수증 좀 주세요.',
            th: 'ขอใบเสร็จด้วยนะครับ/คะ',
            en: 'Could I have\nthe receipt, please?',
            romaji: {
                ja: 'Reshiito (ryoushuusho) wo itadakemasu ka?',
                ko: 'Yeongsujeung jom juseyo.',
                th: 'Kho bai set duai na khrap/kha.',
            },
        },

        // ── 🆘 緊急與求助 (10) ──────────────────────────────────────────
        {
            id: 'emergency_help',
            category: 'emergency',
            icon: '🚻',
            zhTitle: '請問洗手間／寄物櫃在哪裡？',
            titles: { 'zh-TW': '請問洗手間／寄物櫃在哪裡？', en: 'Where is the restroom / locker?', ja: 'トイレ・コインロッカーはどこ？' },
            ja: 'すみません、トイレとコインロッカーは\nどこにありますか？',
            ko: '죄송하지만 화장실과 물품보관함이\n어디에 있나요?',
            th: 'ขอโทษครับ/ค่ะ ห้องน้ำและล็อกเกอร์ฝากของ\nอยู่ที่ไหนครับ/คะ?',
            en: 'Excuse me, where are the\nrestrooms and coin lockers?',
            romaji: {
                ja: 'Sumimasen, toire to koin rokkaa wa doko ni arimasu ka?',
                ko: 'Joesonghajiman hwajangsilgwa mulpumbogwanhami eodie innayo?',
                th: 'Kho thot khrap/kha. Hong nam lae lokkoe fak khong yu thi nai khrap/kha?',
            },
        },
        {
            id: 'emg_charge',
            category: 'emergency',
            icon: '🔋',
            zhTitle: '請問哪裡可以充電／租借行動電源？',
            titles: { 'zh-TW': '請問哪裡可以充電／租借行動電源？', en: 'Where to charge phone / power bank', ja: '充電スポット・モバイルバッテリー' },
            ja: 'スマホを充電できる場所や\nモバイルバッテリーのレンタルはありますか？',
            ko: '휴대폰 충전할 곳이나\n보조배터리 대여하는 곳이 있나요?',
            th: 'มีที่ชาร์จแบตมือถือ\nหรือที่เช่าพาวเวอร์แบงก์ไหมครับ/คะ?',
            en: 'Is there a place to charge my phone\nor rent a power bank?',
            romaji: {
                ja: 'Sumaho wo juuden dekiru basho ya mobairu batterii no rentaru wa arimasu ka?',
                ko: 'Hyudaepon chungjeonhal gosina bojobaeteori daeyeohaneun gosi innayo?',
                th: 'Mi thi chat baet muethue rue thi chao phaowoe baeng mai khrap/kha?',
            },
        },
        {
            id: 'emg_lost_way',
            category: 'emergency',
            icon: '🗺️',
            zhTitle: '我迷路了，請問現在在地圖的哪裡？',
            titles: { 'zh-TW': '我迷路了，請問現在在地圖的哪裡？', en: 'I am lost — where am I on this map?', ja: '道に迷いました、現在地は？' },
            ja: '道に迷ってしまいました。\n今、この地図のどこにいますか？',
            ko: '길을 잃었어요.\n지금 이 지도에서 어디에 있나요?',
            th: 'หลงทางครับ/ค่ะ\nตอนนี้เราอยู่ตรงไหนในแผนที่นี้ครับ/คะ?',
            en: 'I am lost.\nCould you show me where we are on this map?',
            romaji: {
                ja: 'Michi ni mayotte shimaimashita. Ima, kono chizu no doko ni imasu ka?',
                ko: 'Gireul ireosseoyo. Jigeum i jidoeseo eodie innayo?',
                th: 'Long thang khrap/kha. Ton ni rao yu trong nai nai phaenthi ni khrap/kha?',
            },
        },
        {
            id: 'emg_lost_item',
            category: 'emergency',
            icon: '🔎',
            zhTitle: '我東西遺失了（手機／錢包／護照）',
            titles: { 'zh-TW': '我東西遺失了（手機／錢包／護照）', en: 'I lost my phone / wallet / passport', ja: '落とし物をしました' },
            ja: '落とし物をしてしまいました。\n（スマホ／財布／パスポート）',
            ko: '물건을 잃어버렸어요.\n(휴대폰 / 지갑 / 여권)',
            th: 'ทำของหายครับ/ค่ะ\n(โทรศัพท์ / กระเป๋าสตางค์ / พาสปอร์ต)',
            en: 'I lost an important item.\n(Phone / Wallet / Passport)',
            romaji: {
                ja: 'Otoshimono wo shite shimaimashita. (Sumaho / saifu / pasupooto)',
                ko: 'Mulgeoneul ireobeoryeosseoyo. (Hyudaepon / jigap / yeogwon)',
                th: 'Tham khong hai khrap/kha. (Thorasap / krapao satang / phatsapot)',
            },
        },
        {
            id: 'emg_pharmacy',
            category: 'emergency',
            icon: '🏥',
            zhTitle: '我身體不太舒服，附近有藥局或診所嗎？',
            titles: { 'zh-TW': '我身體不太舒服，附近有藥局或診所嗎？', en: 'Not feeling well — pharmacy / clinic?', ja: '体調が悪い・近くの薬局か病院' },
            ja: '体調が悪いです。\n近くに薬局か病院はありますか？',
            ko: '몸이 좀 안 좋아요.\n근처에 약국이나 병원이 있나요?',
            th: 'รู้สึกไม่ค่อยสบายครับ/ค่ะ\nแถวนี้มีร้านขายยาหรือคลินิกไหมครับ/คะ?',
            en: 'I am not feeling well.\nIs there a pharmacy or clinic nearby?',
            romaji: {
                ja: 'Taichou ga warui desu. Chikaku ni yakkyoku ka byouin wa arimasu ka?',
                ko: 'Momi jom an joayo. Geuncheoe yakgugina byeongwoni innayo?',
                th: 'Rusuek mai khoi sabai khrap/kha. Thaeo ni mi ran khai ya rue khlinik mai khrap/kha?',
            },
        },
        {
            id: 'emg_medicine',
            category: 'emergency',
            icon: '💊',
            zhTitle: '我想買感冒藥／腸胃藥／止痛藥',
            titles: { 'zh-TW': '我想買感冒藥／腸胃藥／止痛藥', en: 'Need cold / stomach / pain medicine', ja: '風邪薬・胃薬・痛み止め' },
            ja: '風邪薬／胃薬／痛み止めを\n買いたいです。',
            ko: '감기약 / 위장약 / 진통제를\n사고 싶습니다.',
            th: 'ต้องการซื้อยาแก้หวัด / ยาแก้ปวดท้อง / ยาแก้ปวดครับ/ค่ะ',
            en: 'I need to buy cold medicine,\nstomach medicine, or painkillers.',
            romaji: {
                ja: 'Kazegusuri / igusuri / itamidome wo kaitai desu.',
                ko: 'Gamgiyak / wijangyak / jintongjereul sago sipseumnida.',
                th: 'Tongkan sue ya kae wat / ya kae puat thong / ya kae puat khrap/kha.',
            },
        },
        {
            id: 'emg_police_ambulance',
            category: 'emergency',
            icon: '🚑',
            zhTitle: '緊急狀況！請幫我叫救護車／報警',
            titles: { 'zh-TW': '緊急狀況！請幫我叫救護車／報警', en: 'Emergency! Call ambulance / police', ja: '緊急！救急車・警察を呼んで' },
            ja: '緊急です！\n救急車／警察を呼んでください！',
            ko: '응급 상황입니다!\n구급차 / 경찰을 불러 주세요!',
            th: 'ฉุกเฉินครับ/ค่ะ!\nช่วยเรียกรถพยาบาล / ตำรวจให้หน่อยครับ/ค่ะ!',
            en: 'Emergency!\nPlease call an ambulance / the police!',
            romaji: {
                ja: 'Kinkyuu desu! Kyuukyuusha / keisatsu wo yonde kudasai!',
                ko: 'Eunggeup sanghwangimnida! Gugeupcha / gyeongchareul bulleo juseyo!',
                th: 'Chukchoen khrap/kha! Chuai riak rot phayaban / tamruat hai noi khrap/kha!',
            },
        },
        {
            id: 'emg_atm_exchange',
            category: 'emergency',
            icon: '🏧',
            zhTitle: '請問附近有 ATM 或換匯處嗎？',
            titles: { 'zh-TW': '請問附近有 ATM 或換匯處嗎？', en: 'Nearby ATM or currency exchange?', ja: '近くのATM・両替所はどこ？' },
            ja: '近くに海外カードが使えるATMや\n両替所はありますか？',
            ko: '근처에 해외카드가 되는 ATM이나\n환전소가 있나요?',
            th: 'แถวนี้มีตู้ ATM หรือร้านแลกเงินไหมครับ/คะ?',
            en: 'Is there an international ATM\nor currency exchange nearby?',
            romaji: {
                ja: 'Chikaku ni kaigai kaado ga tsukaeru ATM ya ryougaejo wa arimasu ka?',
                ko: 'Geuncheoe haeoekadeuga doeneun ATM-ina hwanjeonsoga innayo?',
                th: 'Thaeo ni mi tu ATM rue ran laek ngoen mai khrap/kha?',
            },
        },
        {
            id: 'emg_need_wifi',
            category: 'emergency',
            icon: '📡',
            zhTitle: '手機沒有網路，請問可以借用 Wi-Fi 嗎？',
            titles: { 'zh-TW': '手機沒有網路，請問可以借用 Wi-Fi 嗎？', en: 'No mobile data — may I use Wi-Fi?', ja: 'ネット不可、Wi-Fiを借りられますか？' },
            ja: 'ネットが繋がりません。\n少しWi-Fiをお借りできますか？',
            ko: '인터넷이 안 돼요.\n잠시 와이파이 좀 쓸 수 있을까요?',
            th: 'อินเทอร์เน็ตใช้ไม่ได้ครับ/ค่ะ\nขอใช้ Wi-Fi ชั่วคราวหน่อยได้ไหมครับ/คะ?',
            en: 'I have no mobile connection.\nMay I borrow your Wi-Fi briefly?',
            romaji: {
                ja: 'Netto ga tsunagarimasen. Sukoshi Waifai wo okari dekimasu ka?',
                ko: 'Inteonesi an dwaeyo. Jamsi waipai jom sseul su isseulkkayo?',
                th: 'Inthoenoet chai mai dai khrap/kha. Kho chai Wi-Fi chuakhrao noi dai mai khrap/kha?',
            },
        },
        {
            id: 'emg_translator',
            category: 'emergency',
            icon: '🗣️',
            zhTitle: '請問有會說中文的服務人員嗎？',
            titles: { 'zh-TW': '請問有會說中文的服務人員嗎？', en: 'Is there Chinese-speaking staff?', ja: '中国語を話せるスタッフはいますか？' },
            ja: '中国語を話せるスタッフの方は\nいらっしゃいますか？',
            ko: '중국어 가능한 직원분이\n계실까요?',
            th: 'มีพนักงานที่พูดภาษาจีนได้ไหมครับ/คะ?',
            en: 'Is there a staff member\nwho speaks Chinese?',
            romaji: {
                ja: 'Chuugokugo wo hanaseru sutaffu no kata wa irasshaimasu ka?',
                ko: 'Junggugeo ganeunghan jigwonbuni gyesilkkayo?',
                th: 'Mi phanakngan thi phut phasa Chin dai mai khrap/kha?',
            },
        },
    ];
}

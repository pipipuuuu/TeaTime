package com.example.teatime.service.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.stereotype.Service;

/**
 * 負責組合 AI prompt 與 Gemini structured-output JSON schema。
 * 每個題型都有：
 *   1. 系統指令（教師角色 + 題型規則）
 *   2. 使用者指令（具體出題需求）
 *   3. responseSchema（Gemini JSON mode 強制輸出格式）
 */
@Service
public class PromptEngineeringService {

    private final ObjectMapper mapper = new ObjectMapper();

    // ── 各科專屬子題型：{ 顯示名稱, 出題指示 } ─────────────────────────────
    private static final java.util.Map<String, String[]> SUB_TYPES = java.util.Map.ofEntries(
        java.util.Map.entry("zh_annotation", new String[]{ "注釋題",
            "每題為國文「注釋」：從課文或文言文中取一句，以「」標出其中一個重要字詞，題幹格式如：「句子」中「字詞」的意思：___ 。"
            + "answers 為該字詞的正確解釋（簡潔白話）。\n" }),
        java.util.Map.entry("zh_correction", new String[]{ "改錯字題",
            "每題為國文「改錯字」：給一個恰含 1 個錯別字的句子，題幹格式為：「句子」錯字：___ 應改為：___ 。"
            + "answers 依序為錯字、正確字；錯字應為常見的同音或形近誤用。\n" }),
        java.util.Map.entry("zh_phonetic", new String[]{ "字音字形題",
            "每題為國文「字音字形」：給一個句子，句中一個字改以注音呈現（要求寫出國字），或以「」標出一個字（要求寫出注音），該處以 ___ 作答。"
            + "answers 為正確國字或注音（注音須含聲調）；優先選易混淆的字音字形。\n" }),
        java.util.Map.entry("zh_poem", new String[]{ "翻譯詩句題",
            "每題為國文「翻譯詩句」：提供一至兩句古典詩詞或文言文（註明出處），要求學生翻譯成通順白話文。"
            + "answer 為參考譯文，評分要點列出關鍵字詞的正確解釋。\n" }),
        java.util.Map.entry("zh_reading", new String[]{ "閱讀測驗題",
            "每題為國文「閱讀測驗」：題幹先附一段約 100–200 字的短文（文言或白話，註明出處或標示改寫），再提出一個理解問題（主旨、文意、寫作手法或推論）。\n" }),
        java.util.Map.entry("en_translate", new String[]{ "整句式翻譯題",
            "每題為英文「整句式翻譯」：題幹給一個中文句子，要求學生翻譯成完整、文法正確的英文句子，須用到主題相關的單字或句型。"
            + "answer 為參考英文譯句（可列可接受的替代說法），評分要點列出關鍵單字與文法結構。\n" }),
        java.util.Map.entry("en_grammar", new String[]{ "文法單選題",
            "每題為英文「文法單選」：題幹為一個以 ___ 標示空格的英文句子，四個選項為同一字詞的不同文法形式（時態、詞性、介係詞、子句等），考點聚焦文法；選項以英文呈現。\n" }),
        java.util.Map.entry("en_cloze", new String[]{ "克漏字題",
            "每題為英文「克漏字」：題幹先附一段約 60–100 字的英文短文，文中以 (1) 標示一個空格，再問該空格應填入何者；四個選項為英文單字或片語，須依上下文語意與文法判斷。\n" }),
        java.util.Map.entry("en_reading", new String[]{ "閱讀測驗題",
            "每題為英文「閱讀測驗」：題幹先附一段約 100–150 字的英文短文，再提出一個英文理解問題（主旨、細節、推論或字義），四個選項以英文呈現。\n" }),
        java.util.Map.entry("en_initial", new String[]{ "字首單字填空題",
            "每題為英文「字首提示單字填空」：題幹為一個英文句子，其中一個目標單字只給第一個字母，其餘以 ___ 表示（例如：She is very k___ to everyone.），可在句末括號附中文提示。"
            + "answers 為完整單字（含字首）。每題只有一個 ___ 。\n" }),
        java.util.Map.entry("en_guided", new String[]{ "依提示作答題",
            "每題為英文「依提示作答」，從以下四種中擇一出題，同一批題目請輪流使用不同種類：\n"
            + "  (1) 句子重組：給打散的字詞，以 / 分隔、句尾標點附在最後一個字詞上，例如：teacher. / I'm / a / not / junior high school，要求重組成正確句子；\n"
            + "  (2) 句型改寫：給一個英文句子，括號註明要改成的句型，例如（改為疑問句）、（改為否定句）、（改為過去式）；\n"
            + "  (3) 造原問句：給一個答句，例如：There're my grandma's pigs.（造原問句），要求寫出能得到此答句的問句；\n"
            + "  (4) 改正句子錯誤：給一個恰含 1–2 處文法錯誤的英文句子，要求寫出改正後的完整句子。\n"
            + "題幹開頭以【句子重組】【句型改寫】【造原問句】【改正錯誤】標示種類。answer 為完整正確英文句子（含標點與大小寫），"
            + "評分要點列出關鍵文法點（字序、助動詞、時態、主詞動詞一致等）。\n" })
    );

    // ── 題組類型：{ 顯示名稱, 題材與小題指示 } ─────────────────────────────
    private static final java.util.Map<String, String[]> GROUP_TYPES = java.util.Map.ofEntries(
        java.util.Map.entry("zh_reading_group", new String[]{ "閱讀題組",
            "context 放一段約 150–300 字、適合該年級的文言文或白話文（註明出處；若為自行改寫請標示「改寫」）。"
            + "小題考字詞意義、文意理解、寫作手法與主旨；簡答題可要求翻譯指定句子或說明文意。" }),
        java.util.Map.entry("zh_poem_group", new String[]{ "詩詞賞析題組",
            "context 放一首適合該年級的古典詩詞全文，並註明作者與篇名。"
            + "小題考字詞、意境、修辭與情感；簡答題請學生將指定詩句翻譯成白話文，model_answer 為參考譯文。" }),
        java.util.Map.entry("en_reading_group", new String[]{ "閱讀測驗",
            "context 放一篇約 120–200 字、符合該年級程度的英文短文（可加標題）。"
            + "小題以英文命題，分別考主旨、細節、推論、字義，選項以英文呈現，各小題考點不得重複。" }),
        java.util.Map.entry("en_cloze_group", new String[]{ "克漏字",
            "context 放一篇符合該年級程度的英文短文，文中依序以 (1)、(2)、(3)… 標示空格，空格數必須等於小題數。"
            + "第 n 小題對應空格 (n)，stem 寫「第 (n) 格應填入：」，選項為英文單字或片語，考字彙、文法與上下文語意。" }),
        java.util.Map.entry("en_guided_group", new String[]{ "依提示連續作答",
            "context 放本題組的原始材料，例如以 / 分隔的打散字詞（teacher. / I'm / a / not / junior high school）。"
            + "小題須連續：第 1 小題直接對材料作答（例如句子重組）；之後每一小題都以前一小題的正確答案為基礎繼續改寫"
            + "（例如：請將上題答案改為疑問句、改為否定句、改為過去式、依上題答句造原問句）。"
            + "每小題 stem 清楚寫出要求，model_answer 為完整英文句子（含標點與大小寫）。" }),
        java.util.Map.entry("math_scenario_group", new String[]{ "情境題組",
            "context 撰寫一個貼近生活的情境，包含解題所需的全部數據。"
            + "小題由淺入深，後面的小題可以使用前面小題的結果；計算題 solution_steps 須完整列式。" }),
        java.util.Map.entry("sci_experiment_group", new String[]{ "實驗／數據題組",
            "context 描述一個實驗（目的、器材、步驟、結果），或以文字表格呈現一組觀察數據（例如「時間(分)｜溫度(°C)」），不要使用圖片。"
            + "小題考實驗設計、操縱與控制變因、數據判讀與推論。" }),
        java.util.Map.entry("soc_source_group", new String[]{ "資料判讀題組",
            "context 提供一段史料、以文字表格呈現的統計資料，或地圖情境的文字描述，註明出處或標示為改寫，不要使用圖片。"
            + "小題考資料判讀、因果推論與相關概念。" })
    );

    public String groupLabel(String groupType) {
        String[] g = groupType != null ? GROUP_TYPES.get(groupType) : null;
        return g != null ? g[0] : "題組";
    }

    public String buildGroupSystemPrompt(String subject, String grade) {
        return String.format(
            "你是一位台灣%s%s的資深命題教師，擅長仿照歷屆會考、學測風格設計題組。\n"
            + "題組由一段共用題材（context）與數個小題（questions）組成，所有小題都必須依據題材作答，彼此考點不重複。\n"
            + "只輸出符合指定 JSON 格式的內容，不要附加任何說明文字。", grade, subject);
    }

    public String buildGroupUserPrompt(String subject, String grade, String topic, String groupType,
                                       java.util.List<String> itemTypes, String documentContext,
                                       String bloomTarget) {
        return buildGroupUserPrompt(subject, grade, topic, groupType, null, null,
                itemTypes, documentContext, bloomTarget);
    }

    /** 題組名稱：有專屬題組寫法用其名稱，否則用大題名稱加「題組」 */
    public String groupLabel(String groupType, String title) {
        if (groupType != null && GROUP_TYPES.containsKey(groupType)) return groupLabel(groupType);
        return (title != null && !title.isBlank()) ? title + "題組" : "題組";
    }

    /**
     * 任何題型都可以出成題組：
     *   有專屬題組寫法（groupType）→ 使用專屬題材指示；
     *   沒有 → 通用題材（短文／對話／情境／資料），並套用該題型（subType）原本的出題規則。
     */
    public String buildGroupUserPrompt(String subject, String grade, String topic, String groupType,
                                       String subType, String title,
                                       java.util.List<String> itemTypes, String documentContext,
                                       String bloomTarget) {
        String[] g = groupType != null ? GROUP_TYPES.get(groupType) : null;
        StringBuilder sb = new StringBuilder();
        sb.append(String.format("請為%s%s學生出一個「%s」，主題為「%s」。\n",
                grade, subject, groupLabel(groupType, title), topic));
        if (g != null) {
            sb.append(g[1]).append("\n");
        } else {
            sb.append("context 撰寫一段與主題相關、適合該年級程度的共用題材（短文、對話、生活情境或資料，依題型選擇最合適的形式），"
                    + "所有小題都必須依據此題材作答，彼此考點不重複。\n");
            String rule = subTypeInstruction(subType);
            if (!rule.isBlank()) {
                sb.append("每個小題沿用以下出題規則，但題材改由 context 提供（小題中不要再另附短文）：\n")
                  .append(rule);
            }
        }
        if (bloomTarget != null && !bloomTarget.isBlank())
            sb.append("目標認知層次：").append(bloomTarget).append("\n");

        sb.append(String.format("\n先把共用題材寫在 context，再依序出以下 %d 個小題放進 questions 陣列（數量與順序必須完全一致）：\n",
                itemTypes.size()));
        for (int i = 0; i < itemTypes.size(); i++) {
            sb.append(String.format("  第 %d 小題：%s（type 填 \"%s\"）\n",
                    i + 1, typeLabel(itemTypes.get(i)), itemTypes.get(i)));
        }
        sb.append("\n各題型欄位規則：\n")
          .append("‧ single：options 為 4 個字串，依序以 A. / B. / C. / D. 開頭；answer 填單一字母\n")
          .append("‧ multiple：options 為 4–5 個選項；answers 為 2–4 個正確選項字母\n")
          .append("‧ fill：stem 以 ___ 標示每個填空；answers 陣列依序對應每個 ___\n")
          .append("‧ calculation：solution_steps 逐步列式計算；answer 為最終答案（含單位）\n")
          .append("‧ short：model_answer 為完整參考答案；scoring_points 為評分要點陣列\n")
          .append("‧ 每個小題都要有 explanation，說明答案依據（引用題材中的內容）\n")
          .append("‧ 小題的 stem 不要重複貼上題材全文，直接針對題材發問（可引用段落、句子或數據）\n");

        if (documentContext != null && !documentContext.isBlank()) {
            String trimmed = documentContext.length() > 3000
                    ? documentContext.substring(0, 3000) + "…（節錄）"
                    : documentContext;
            sb.append("\n【講義內容節錄，請依此設計題材與題目】\n").append(trimmed).append("\n");
        }
        return sb.toString();
    }

    /** 題組 schema：{ context, questions: [ 各題型欄位的聯集 ] } */
    public ObjectNode getGroupResponseSchema() {
        ObjectNode item = obj();
        ObjectNode ip = item.putObject("properties");
        str(ip, "type");
        str(ip, "stem");
        strArray(ip, "options");
        str(ip, "answer");
        strArray(ip, "answers");
        str(ip, "solution_steps");
        str(ip, "model_answer");
        strArray(ip, "scoring_points");
        str(ip, "explanation");
        required(item, "type", "stem", "explanation");

        ObjectNode schema = obj();
        ObjectNode props = schema.putObject("properties");
        str(props, "context");
        ObjectNode arr = props.putObject("questions");
        arr.put("type", "array");
        arr.set("items", item);
        required(schema, "context", "questions");
        return schema;
    }

    private String resolveLabel(String questionType, String subType) {
        String[] st = subType != null ? SUB_TYPES.get(subType) : null;
        return st != null ? st[0] : typeLabel(questionType);
    }

    private String subTypeInstruction(String subType) {
        String[] st = subType != null ? SUB_TYPES.get(subType) : null;
        return st != null ? st[1] : "";
    }

    // ── 系統提示 ────────────────────────────────────────────────────────────

    public String buildSystemPrompt(String subject, String grade, String questionType) {
        String intro = String.format(
            "你是一位台灣%s%s的資深命題教師，擅長仿照歷屆學測、統測、會考風格出題。\n\n",
            grade, subject
        );
        String rules = switch (questionType) {
            case "multiple" -> """
                    【多選題命題規範】
                    ‧ 正確答案為 2–4 個選項，不得全對或全錯
                    ‧ 選項 A–E（至多 5 個），每個選項以對應字母開頭（如 A. 文字）
                    ‧ answers 欄填入正確字母清單，如 ["A","C"]
                    ‧ 干擾選項需與正確選項形成有效鑑別
                    ‧ explanation 請說明各正確選項的理由；若涉及計算或公式推導，請完整列出各步驟；並解釋錯誤選項常見迷思
                    """;
            case "fill" -> """
                    【填充題命題規範】
                    ‧ 題幹中每個填空以 ___ 標示（三條底線）
                    ‧ answers 陣列的順序對應題幹中從左到右的填空位置
                    ‧ 答案應精確，避免同義詞造成模糊評分
                    ‧ explanation 說明各填空答案的來源與邏輯，若有推算或推導過程請完整列出
                    """;
            case "calculation" -> """
                    【計算題命題規範】
                    ‧ 題幹清楚給出已知條件與求解目標
                    ‧ solution_steps 詳列每個解題步驟（可用 \\n 換行），包含公式代入與數值運算
                    ‧ answer 為最終答案（含適當單位）
                    ‧ explanation 請說明解題核心概念，列出完整計算過程示例（公式→代入→化簡→答案），並指出常見錯誤與迷思
                    """;
            case "short" -> """
                    【簡答題命題規範】
                    ‧ 題幹明確指出回答方向（說明、分析、比較……）
                    ‧ model_answer 為完整參考答案
                    ‧ scoring_points 為評分要點陣列（各要點各佔等分）
                    ‧ explanation 說明評分標準與關鍵概念，列出常見失分點；若有公式或推導請一併列明
                    """;
            default -> """
                    【單選題命題規範】
                    ‧ 正確答案唯一，只能是 A、B、C 或 D
                    ‧ options 陣列包含 4 個字串，各以 A. / B. / C. / D. 開頭
                    ‧ answer 欄填入單一字母（A/B/C/D）
                    ‧ 干擾選項需合理但明確錯誤，提供有效鑑別度
                    ‧ explanation 請說明正確答案的邏輯依據；若涉及計算或公式推導，請完整列出各步驟；並解釋其他選項錯誤的原因
                    """;
        };
        return intro + rules +
               "\n只輸出符合指定 JSON 格式的內容，不要附加任何說明文字。";
    }

    // ── 使用者提示 ──────────────────────────────────────────────────────────

    public String buildUserPrompt(String subject, String grade, String topic,
                                   int questionNumber, String documentContext,
                                   String questionType, int difficultyLevel, String bloomTarget) {
        return buildUserPrompt(subject, grade, topic, questionNumber, documentContext,
                questionType, difficultyLevel, bloomTarget, null);
    }

    public String buildUserPrompt(String subject, String grade, String topic,
                                   int questionNumber, String documentContext,
                                   String questionType, int difficultyLevel, String bloomTarget,
                                   String subType) {
        StringBuilder sb = new StringBuilder();
        sb.append(String.format("請為%s%s學生出第 %d 道%s，主題為「%s」。\n",
                grade, subject, questionNumber, resolveLabel(questionType, subType), topic));

        // 難度
        String diffDesc = switch (difficultyLevel) {
            case 1 -> "基礎（記憶與辨識）";
            case 2 -> "中等（理解與應用）";
            case 3 -> "中高（分析與比較）";
            case 4 -> "高（評鑑與推論）";
            case 5 -> "挑戰（綜合與創作）";
            default -> "中等（理解與應用）";
        };
        sb.append("難度：").append(diffDesc).append("\n");

        // Bloom 認知層次
        if (bloomTarget != null && !bloomTarget.isBlank()) {
            sb.append("目標認知層次：").append(bloomTarget).append("\n");
        }

        // 題型特定提示
        sb.append(switch (questionType) {
            case "multiple"    -> "此為多選題，請確保正確答案為 2–4 個。explanation 請說明各選項正誤理由，若有計算推導請完整列出。\n";
            case "fill"        -> "此為填充題，請在題幹中以 ___ 標示填空，並確保 answers 陣列順序對應。\n";
            case "calculation" -> "此為計算題，solution_steps 請逐步列出公式代入與數值計算過程；explanation 請另外說明解題思路、關鍵公式，並指出常見錯誤。answer 請含單位。\n";
            case "short"       -> "此為簡答題，請提供完整參考答案及可評分的要點清單。explanation 請說明評分重點與常見失分原因。\n";
            default            -> "此為單選題，請確保唯一正確答案且鑑別度高。explanation 請說明正確答案理由，若有計算推導請完整列出，並解釋干擾選項的錯誤所在。\n";
        });
        sb.append(subTypeInstruction(subType));

        // 文件脈絡（最多 3000 字元避免 token 過多）
        if (documentContext != null && !documentContext.isBlank()) {
            String trimmed = documentContext.length() > 3000
                    ? documentContext.substring(0, 3000) + "…（節錄）"
                    : documentContext;
            sb.append("\n【講義內容節錄，請依此設計題目與選項】\n")
              .append(trimmed).append("\n");
        }

        return sb.toString();
    }

    // ── Gemini structured output schema ────────────────────────────────────

    /**
     * 回傳對應題型的 Gemini responseSchema（JSON Schema 格式）。
     * 傳入 AIService 後設定於 generationConfig.responseSchema，
     * 搭配 responseMimeType: "application/json" 強制 Gemini 輸出合法 JSON。
     */
    public ObjectNode getResponseSchema(String questionType) {
        return switch (questionType) {
            case "multiple"    -> multipleSchema();
            case "fill"        -> fillSchema();
            case "calculation" -> calculationSchema();
            case "short"       -> shortSchema();
            default            -> singleSchema();
        };
    }

    // ── 批次出題（一次 API 呼叫回傳 N 道相同題型）──────────────────────────

    /**
     * 批次出題的使用者 prompt，要求一次回傳 count 道題目陣列。
     */
    public String buildBatchUserPrompt(String subject, String grade, String topic,
                                        int count, String documentContext,
                                        String questionType, int difficultyLevel, String bloomTarget) {
        return buildBatchUserPrompt(subject, grade, topic, count, documentContext,
                questionType, difficultyLevel, bloomTarget, null);
    }

    public String buildBatchUserPrompt(String subject, String grade, String topic,
                                        int count, String documentContext,
                                        String questionType, int difficultyLevel, String bloomTarget,
                                        String subType) {
        StringBuilder sb = new StringBuilder();
        sb.append(String.format("請為%s%s學生出 %d 道%s，主題為「%s」。\n",
                grade, subject, count, resolveLabel(questionType, subType), topic));
        sb.append(String.format("請回傳包含 %d 道題目的 JSON 陣列（questions 欄位），每道題目格式一致。\n", count));

        String diffDesc = switch (difficultyLevel) {
            case 1 -> "基礎（記憶與辨識）";
            case 2 -> "中等（理解與應用）";
            case 3 -> "中高（分析與比較）";
            case 4 -> "高（評鑑與推論）";
            case 5 -> "挑戰（綜合與創作）";
            default -> "中等（理解與應用）";
        };
        sb.append("難度：").append(diffDesc).append("\n");

        if (bloomTarget != null && !bloomTarget.isBlank())
            sb.append("目標認知層次：").append(bloomTarget).append("\n");

        sb.append(switch (questionType) {
            case "multiple"    -> "每道為多選題，正確答案為 2–4 個。explanation 請說明各選項正誤理由，若有計算推導請完整列出。\n";
            case "fill"        -> "每道為填充題，題幹用 ___ 標示填空，answers 陣列順序對應。\n";
            case "calculation" -> "每道為計算題，solution_steps 逐步列出公式代入與數值計算；explanation 另說明解題思路與關鍵公式，並指出常見錯誤。answer 含單位。\n";
            case "short"       -> "每道為簡答題，提供完整參考答案及評分要點清單。explanation 說明評分重點與常見失分原因。\n";
            default            -> "每道為單選題，唯一正確答案，鑑別度高。explanation 說明正確答案理由，若有計算推導請完整列出，並解釋干擾選項的錯誤所在。\n";
        });
        sb.append(subTypeInstruction(subType));

        sb.append("各題目之間題幹與選項須有明顯差異，避免重複。\n");

        if (documentContext != null && !documentContext.isBlank()) {
            String trimmed = documentContext.length() > 3000
                    ? documentContext.substring(0, 3000) + "…（節錄）"
                    : documentContext;
            sb.append("\n【講義內容節錄，請依此設計題目與選項】\n").append(trimmed).append("\n");
        }

        return sb.toString();
    }

    /**
     * 批次 responseSchema：在單題 schema 外包一層 { questions: [ ... ] }。
     */
    public ObjectNode getBatchResponseSchema(String questionType) {
        ObjectNode schema = mapper.createObjectNode();
        schema.put("type", "object");
        ObjectNode props = schema.putObject("properties");
        ObjectNode questionsArr = props.putObject("questions");
        questionsArr.put("type", "array");
        questionsArr.set("items", getResponseSchema(questionType));
        ArrayNode req = schema.putArray("required");
        req.add("questions");
        return schema;
    }

    // ── 向後相容（舊版 ExamService 呼叫） ────────────────────────────────

    public String buildSystemPrompt(String subject, String grade) {
        return buildSystemPrompt(subject, grade, "single");
    }

    public String buildUserPrompt(String subject, String grade, String topic,
                                   int questionNumber, String documentContext) {
        return buildUserPrompt(subject, grade, topic, questionNumber,
                documentContext, "single", 2, "");
    }

    // ── 工具方法 ────────────────────────────────────────────────────────────

    public String typeLabel(String type) {
        return switch (type) {
            case "multiple"    -> "多選題";
            case "fill"        -> "填充題";
            case "calculation" -> "計算題";
            case "short"       -> "簡答題";
            default            -> "單選題";
        };
    }

    // ── JSON Schema builders ────────────────────────────────────────────────

    private ObjectNode singleSchema() {
        ObjectNode schema = obj();
        ObjectNode props = schema.putObject("properties");
        str(props, "type");
        str(props, "stem");
        strArray(props, "options");
        str(props, "answer");
        str(props, "explanation");
        required(schema, "type", "stem", "options", "answer", "explanation");
        return schema;
    }

    private ObjectNode multipleSchema() {
        ObjectNode schema = obj();
        ObjectNode props = schema.putObject("properties");
        str(props, "type");
        str(props, "stem");
        strArray(props, "options");
        strArray(props, "answers");
        str(props, "explanation");
        required(schema, "type", "stem", "options", "answers", "explanation");
        return schema;
    }

    private ObjectNode fillSchema() {
        ObjectNode schema = obj();
        ObjectNode props = schema.putObject("properties");
        str(props, "type");
        str(props, "stem");
        strArray(props, "answers");
        str(props, "explanation");
        required(schema, "type", "stem", "answers", "explanation");
        return schema;
    }

    private ObjectNode calculationSchema() {
        ObjectNode schema = obj();
        ObjectNode props = schema.putObject("properties");
        str(props, "type");
        str(props, "stem");
        str(props, "solution_steps");
        str(props, "answer");
        str(props, "explanation");
        required(schema, "type", "stem", "solution_steps", "answer", "explanation");
        return schema;
    }

    private ObjectNode shortSchema() {
        ObjectNode schema = obj();
        ObjectNode props = schema.putObject("properties");
        str(props, "type");
        str(props, "stem");
        str(props, "model_answer");
        strArray(props, "scoring_points");
        str(props, "explanation");
        required(schema, "type", "stem", "model_answer", "scoring_points", "explanation");
        return schema;
    }

    // ── Schema helper methods ────────────────────────────────────────────────

    private ObjectNode obj() {
        ObjectNode n = mapper.createObjectNode();
        n.put("type", "object");
        return n;
    }

    private void str(ObjectNode parent, String field) {
        parent.putObject(field).put("type", "string");
    }

    private void strArray(ObjectNode parent, String field) {
        ObjectNode arr = parent.putObject(field);
        arr.put("type", "array");
        arr.putObject("items").put("type", "string");
    }

    private void required(ObjectNode schema, String... fields) {
        ArrayNode req = schema.putArray("required");
        for (String f : fields) req.add(f);
    }
}

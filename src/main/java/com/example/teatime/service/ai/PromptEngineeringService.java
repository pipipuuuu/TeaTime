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
        StringBuilder sb = new StringBuilder();
        sb.append(String.format("請為%s%s學生出第 %d 道%s，主題為「%s」。\n",
                grade, subject, questionNumber, typeLabel(questionType), topic));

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
        StringBuilder sb = new StringBuilder();
        sb.append(String.format("請為%s%s學生出 %d 道%s，主題為「%s」。\n",
                grade, subject, count, typeLabel(questionType), topic));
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

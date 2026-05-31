package com.example.teatime.service.ai;

import com.example.teatime.model.dto.ValidationResult;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Set;

/**
 * 對 AI 回傳的 JSON 進行結構與邏輯驗證。
 * 依題型（single / multiple / fill / calculation / short）分別執行對應的驗證規則。
 */
@Service
public class ValidationPipelineService {

    private static final Set<String> VALID_SINGLE_ANSWERS = Set.of("A", "B", "C", "D");
    private static final Set<String> VALID_OPTION_LETTERS = Set.of("A", "B", "C", "D", "E");
    private final ObjectMapper mapper = new ObjectMapper();

    // ── 主入口（依題型路由）──────────────────────────────────────────────────

    public ValidationResult runPipeline(String generatedQuestion, String questionType) {
        if (generatedQuestion == null || generatedQuestion.isBlank())
            return fail("AI 未回傳任何內容");

        JsonNode node;
        try {
            node = mapper.readTree(extractJson(generatedQuestion));
        } catch (Exception e) {
            return fail("AI 回傳內容無法解析為 JSON：" + e.getMessage());
        }

        if (!node.hasNonNull("stem") || node.get("stem").asText().isBlank())
            return fail("缺少題幹（stem）欄位");

        return switch (questionType) {
            case "multiple"    -> validateMultiple(node);
            case "fill"        -> validateFill(node);
            case "calculation" -> validateCalculation(node);
            case "short"       -> validateShort(node);
            default            -> validateSingle(node);
        };
    }

    // ── 向後相容（單一入口，不再有同簽名的重複方法） ──────────────────────────
    // 如需傳入 subject 而非 questionType，請直接呼叫 runPipeline(text, "single")

    // ── 各題型驗證 ──────────────────────────────────────────────────────────

    private ValidationResult validateSingle(JsonNode node) {
        // 驗證選項
        JsonNode options = node.get("options");
        if (options == null || !options.isArray() || options.size() != 4)
            return fail("單選題 options 須為恰好 4 個元素的陣列");
        for (JsonNode opt : options)
            if (opt.asText().isBlank()) return fail("選項內容不能為空");

        // 驗證答案
        String answer = node.hasNonNull("answer")
                ? node.get("answer").asText().trim().toUpperCase() : "";
        if (!VALID_SINGLE_ANSWERS.contains(answer))
            return fail("單選題 answer 必須是 A/B/C/D，目前值：" + answer);

        return okOrWarning(node, "題目結構完整，單選邏輯一致。");
    }

    private ValidationResult validateMultiple(JsonNode node) {
        // 驗證選項（4–5 個）
        JsonNode options = node.get("options");
        if (options == null || !options.isArray() || options.size() < 4 || options.size() > 5)
            return fail("多選題 options 須為 4 或 5 個元素的陣列");
        for (JsonNode opt : options)
            if (opt.asText().isBlank()) return fail("選項內容不能為空");

        // 驗證答案陣列
        JsonNode answers = node.get("answers");
        if (answers == null || !answers.isArray() || answers.size() < 2 || answers.size() > 4)
            return fail("多選題 answers 須為 2–4 個字母的陣列");
        for (JsonNode ans : answers) {
            String a = ans.asText().trim().toUpperCase();
            if (!VALID_OPTION_LETTERS.contains(a))
                return fail("多選題答案字母無效：" + a);
        }

        return okOrWarning(node, "題目結構完整，多選邏輯一致。");
    }

    private ValidationResult validateFill(JsonNode node) {
        // 題幹中必須包含至少一個 ___
        String stem = node.get("stem").asText();
        long blankCount = countBlanks(stem);
        if (blankCount == 0)
            return fail("填充題 stem 中未找到 ___ 填空符號");

        // 答案陣列長度應與填空數一致
        JsonNode answers = node.get("answers");
        if (answers == null || !answers.isArray() || answers.size() == 0)
            return fail("填充題 answers 不能為空");
        if (answers.size() != blankCount)
            return fail(String.format("填充題 answers 數量（%d）與 stem 中填空數（%d）不符",
                    answers.size(), blankCount));

        return okOrWarning(node, "填充題結構完整。");
    }

    private ValidationResult validateCalculation(JsonNode node) {
        if (!node.hasNonNull("solution_steps") || node.get("solution_steps").asText().isBlank())
            return fail("計算題缺少 solution_steps 欄位");
        if (!node.hasNonNull("answer") || node.get("answer").asText().isBlank())
            return fail("計算題缺少 answer 欄位");

        return okOrWarning(node, "計算題結構完整。");
    }

    private ValidationResult validateShort(JsonNode node) {
        if (!node.hasNonNull("model_answer") || node.get("model_answer").asText().isBlank())
            return fail("簡答題缺少 model_answer 欄位");

        JsonNode points = node.get("scoring_points");
        if (points == null || !points.isArray() || points.size() == 0)
            return fail("簡答題 scoring_points 不能為空");

        return okOrWarning(node, "簡答題結構完整。");
    }

    // ── 工具方法 ────────────────────────────────────────────────────────────

    private ValidationResult okOrWarning(JsonNode node, String successMsg) {
        boolean hasExplanation = node.hasNonNull("explanation")
                && !node.get("explanation").asText().isBlank();
        if (!hasExplanation) {
            return ValidationResult.builder()
                    .isValid(true)
                    .confidenceLevel("Needs Human Review")
                    .feedbackMessage("題目結構正確，但缺少解析說明，建議補充。")
                    .build();
        }
        return ValidationResult.builder()
                .isValid(true)
                .confidenceLevel("High Confidence")
                .feedbackMessage(successMsg)
                .build();
    }

    private ValidationResult fail(String message) {
        return ValidationResult.builder()
                .isValid(false)
                .confidenceLevel("Needs Human Review")
                .feedbackMessage(message)
                .build();
    }

    private long countBlanks(String text) {
        long count = 0;
        int idx = 0;
        while ((idx = text.indexOf("___", idx)) != -1) {
            count++;
            idx += 3;
        }
        return count;
    }

    private String extractJson(String text) {
        String clean = text.replaceAll("(?s)```(?:json)?\\s*", "").trim();
        int start = clean.indexOf('{');
        int end   = clean.lastIndexOf('}');
        if (start != -1 && end != -1 && end > start)
            return clean.substring(start, end + 1);
        return clean;
    }
}

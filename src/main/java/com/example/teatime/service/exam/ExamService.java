package com.example.teatime.service.exam;

import com.example.teatime.model.dto.ExamGenerateReq;
import com.example.teatime.model.dto.ExamUpdateReq;
import com.example.teatime.model.dto.QuestionTypeEntry;
import com.example.teatime.model.dto.ValidationResult;
import com.example.teatime.model.entity.ExamEntity;
import com.example.teatime.repository.ExamRepository;
import com.example.teatime.service.ai.AIService;
import com.example.teatime.service.ai.PromptEngineeringService;
import com.example.teatime.service.ai.ValidationPipelineService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.*;

@Service
@RequiredArgsConstructor
public class ExamService {

    private static final Logger log = LoggerFactory.getLogger(ExamService.class);
    private static final int MAX_RETRIES = 2;          // 單題驗證失敗時最多重試 2 次
    private static final int MAX_QUESTIONS = 30;       // 單次出題上限
    private static final int BATCH_SIZE = 10;          // 每次 API 呼叫最多出幾題（避免回應過長）

    private final ExamRepository examRepository;
    private final PromptEngineeringService promptService;
    private final ValidationPipelineService validationService;
    private final AIService aiService;
    private final ObjectMapper objectMapper;            // 注入 Spring Bean（已含 JavaTimeModule）

    @FunctionalInterface
    private interface ProgressCallback {
        void onProgress(int current, int total) throws IOException;
    }

    // ── 公開 API：一般呼叫 ───────────────────────────────────────────────────

    public List<ExamEntity> generateAndSaveExams(ExamGenerateReq req, UUID userId) {
        List<ExamEntity> results = new ArrayList<>();
        try {
            doGenerate(req, userId, results, (cur, tot) -> {});
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
        return results;
    }

    // ── 公開 API：SSE 即時進度 ───────────────────────────────────────────────

    public void generateWithProgress(ExamGenerateReq req, UUID userId, SseEmitter emitter) {
        List<ExamEntity> results = new ArrayList<>();
        try {
            doGenerate(req, userId, results, (cur, tot) ->
                    emitter.send(SseEmitter.event()
                            .name("progress")
                            .data("{\"current\":" + cur + ",\"total\":" + tot + "}")));

            // done event 只傳題數，不傳完整題目陣列（避免大型 JSON 造成前端卡住）
            emitter.send(SseEmitter.event()
                    .name("done")
                    .data("{\"saved\":" + results.size() + "}"));
            emitter.complete();
        } catch (Exception e) {
            try {
                emitter.send(SseEmitter.event()
                        .name("error")
                        .data("{\"message\":\"" + escapeJson(e.getMessage()) + "\"}"));
            } catch (IOException ignored) {}
            emitter.completeWithError(e);
        }
    }

    // ── 核心生成邏輯（批次模式：同題型合併為一次 API 呼叫）────────────────────

    private void doGenerate(ExamGenerateReq req, UUID userId,
                            List<ExamEntity> results, ProgressCallback callback) throws IOException {
        List<QuestionTypeEntry> types = resolveTypes(req);
        int rawTotal = types.stream().mapToInt(QuestionTypeEntry::getCount).sum();
        int total = Math.min(rawTotal, MAX_QUESTIONS);

        // 同一次出題共用一個 batchId，供前端分批次顯示
        UUID batchId = UUID.randomUUID();

        int globalIdx = 0;
        outer:
        for (QuestionTypeEntry typeEntry : types) {
            int remaining = typeEntry.getCount();
            if (remaining <= 0) continue;

            String type = typeEntry.getType() != null ? typeEntry.getType() : "single";
            int batchStart = 1;

            while (remaining > 0) {
                if (globalIdx >= MAX_QUESTIONS) break outer;
                int batchCount = Math.min(remaining, Math.min(BATCH_SIZE, MAX_QUESTIONS - globalIdx));

                List<String> batchResponses =
                        generateBatchWithRetry(req, type, batchStart, batchCount, globalIdx + 1);

                for (String aiResponse : batchResponses) {
                    globalIdx++;

                    // 偵測 mock/示範題：API key 已設定但 AI 仍回傳 mock，表示本題出題失敗，不儲存
                    if (isMockResponse(aiResponse)) {
                        log.warn("[ExamService] 第 {} 題為 mock 示範題，略過不儲存（可能為 API 呼叫失敗）", globalIdx);
                        callback.onProgress(globalIdx, total);
                        if (globalIdx >= MAX_QUESTIONS) break outer;
                        continue;
                    }

                    ValidationResult validation = validationService.runPipeline(aiResponse, type);
                    ExamEntity exam = buildExam(req, userId, aiResponse, validation,
                            type, typeEntry.getPoints(), globalIdx, total, batchId);
                    results.add(examRepository.save(exam));
                    callback.onProgress(globalIdx, total);
                    log.info("[ExamService] 已儲存第 {}/{} 題（題型：{}）", globalIdx, total, type);
                    if (globalIdx >= MAX_QUESTIONS) break outer;
                }

                remaining  -= batchCount;
                batchStart += batchCount;
            }
        }
    }

    // ── 批次出題（含重試）────────────────────────────────────────────────────

    private List<String> generateBatchWithRetry(ExamGenerateReq req, String type,
                                                 int batchStart, int count, int globalStartIdx) {
        String systemPrompt = promptService.buildSystemPrompt(req.getSubject(), req.getGrade(), type);
        ObjectNode batchSchema = promptService.getBatchResponseSchema(type);

        for (int attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            String userPrompt = promptService.buildBatchUserPrompt(
                    req.getSubject(), req.getGrade(), req.getTopic(),
                    count, req.getDocumentContext(),
                    type, req.getDifficultyLevel(), req.getBloomTarget());

            String batchResponse = aiService.generateBatch(
                    systemPrompt, userPrompt,
                    req.getSubject(), req.getTopic(), globalStartIdx, count, type, batchSchema);

            List<String> parsed = parseBatchResponse(batchResponse, type);
            if (!parsed.isEmpty()) {
                if (attempt > 0)
                    log.info("[ExamService] 批次（{}×{}）第 {} 次嘗試解析成功", type, count, attempt + 1);
                // 若回傳數量不足，用最後一題補位（極少發生）
                while (parsed.size() < count) parsed.add(parsed.get(parsed.size() - 1));
                return parsed.subList(0, count);
            }
            log.warn("[ExamService] 批次（{}×{}）第 {}/{} 次嘗試解析失敗，重試…",
                    type, count, attempt + 1, MAX_RETRIES + 1);
        }
        // 所有嘗試均失敗：回退到單題逐一生成（保底）
        log.warn("[ExamService] 批次解析全數失敗，改用逐題模式補救（{}×{}）", type, count);
        return fallbackSingleGenerate(req, type, batchStart, count, globalStartIdx);
    }

    /** 解析批次 JSON 回傳，取出 questions 陣列內每一道題的原始 JSON 字串 */
    private List<String> parseBatchResponse(String batchResponse, String type) {
        try {
            String clean = extractJson(batchResponse);
            JsonNode root = objectMapper.readTree(clean);
            JsonNode arr  = root.path("questions");
            if (!arr.isArray() || arr.isEmpty()) return List.of();
            List<String> results = new ArrayList<>();
            for (JsonNode q : arr) results.add(objectMapper.writeValueAsString(q));
            return results;
        } catch (Exception e) {
            log.warn("[ExamService] 批次 JSON 解析失敗：{}", e.getMessage());
            return List.of();
        }
    }

    /** 批次解析失敗時的保底：逐題呼叫（原有邏輯） */
    private List<String> fallbackSingleGenerate(ExamGenerateReq req, String type,
                                                  int batchStart, int count, int globalStartIdx) {
        String systemPrompt = promptService.buildSystemPrompt(req.getSubject(), req.getGrade(), type);
        ObjectNode schema    = promptService.getResponseSchema(type);
        List<String> results = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            String userPrompt = promptService.buildUserPrompt(
                    req.getSubject(), req.getGrade(), req.getTopic(),
                    batchStart + i, req.getDocumentContext(),
                    type, req.getDifficultyLevel(), req.getBloomTarget());
            String response = aiService.generateQuestion(
                    systemPrompt, userPrompt,
                    req.getSubject(), req.getTopic(), globalStartIdx + i, type, schema);
            results.add(response);
        }
        return results;
    }

    // ── 建構 ExamEntity ──────────────────────────────────────────────────────

    private ExamEntity buildExam(ExamGenerateReq req, UUID userId,
                                  String aiResponse, ValidationResult validation,
                                  String type, int points, int batchOrder, int totalCount,
                                  UUID batchId) {
        ExamEntity exam = new ExamEntity();
        exam.setUserId(userId);
        exam.setSubject(req.getSubject());
        exam.setGrade(req.getGrade());
        exam.setTopic(req.getTopic());
        exam.setQuestionCount(totalCount);
        exam.setBloomLevel(resolveBloom(req));
        exam.setDifficultyLevel(req.getDifficultyLevel() > 0 ? req.getDifficultyLevel() : 2);
        exam.setQuestionType(type);
        exam.setPoints(points > 0 ? points : 5);
        exam.setBatchOrder(batchOrder);
        exam.setBatchId(batchId);
        exam.setIsValid(validation.isValid());

        // 解析 AI JSON，設定正規化欄位 + 向後相容 content
        try {
            String json = extractJson(aiResponse);
            JsonNode node = objectMapper.readTree(json);
            Map<String, Object> contentMap = objectMapper.readValue(json, new TypeReference<>() {});

            // ── 正規化欄位 ──────────────────────────────────
            String stem = textOf(node, "stem");
            exam.setStemText(stem);
            exam.setExplanationText(textOf(node, "explanation"));

            switch (type) {
                case "multiple" -> {
                    exam.setOptionsData(nodeToStringList(node.get("options")));
                    exam.setAnswersData(nodeToStringList(node.get("answers")));
                    // answerText：逗號拼接方便顯示，如 "A,C"
                    if (exam.getAnswersData() != null)
                        exam.setAnswerText(String.join(",", exam.getAnswersData()));
                }
                case "fill" -> {
                    exam.setAnswersData(nodeToStringList(node.get("answers")));
                    if (exam.getAnswersData() != null)
                        exam.setAnswerText(String.join("；", exam.getAnswersData()));
                }
                case "calculation" -> {
                    exam.setAnswerText(textOf(node, "answer"));
                    // solution_steps 也存入 content 供前端顯示
                }
                case "short" -> {
                    exam.setAnswerText(textOf(node, "model_answer"));
                    // scoring_points 也存入 content 供前端顯示
                }
                default -> { // single
                    exam.setOptionsData(nodeToStringList(node.get("options")));
                    exam.setAnswerText(textOf(node, "answer"));
                }
            }

            // ── 標題（語意化描述） ───────────────────────────
            exam.setTitle(buildTitle(req, type, batchOrder, stem));

            // ── 向後相容：保留完整 content JSONB ─────────────
            exam.setContent(contentMap);

        } catch (Exception e) {
            log.error("[ExamService] 解析 AI JSON 失敗（題號={}）：{}", batchOrder, e.getMessage());
            exam.setTitle(req.getTopic() + " - " + req.getSubject() +
                    " " + promptService.typeLabel(type) + " #" + batchOrder);
            Map<String, Object> raw = new HashMap<>();
            raw.put("rawContent", aiResponse);
            exam.setContent(raw);
        }

        // ── feedback log ─────────────────────────────────────
        Map<String, Object> logEntry = new HashMap<>();
        logEntry.put("isValid", validation.isValid());
        logEntry.put("confidenceLevel", validation.getConfidenceLevel());
        logEntry.put("feedbackMessage", validation.getFeedbackMessage());
        exam.setFeedbackLog(List.of(logEntry));

        return exam;
    }

    // ── CRUD ──────────────────────────────────────────────────────────────

    public List<ExamEntity> getExamsByUser(UUID userId) {
        return examRepository.findByUserIdOrderByCreatedAtDesc(userId);
    }

    public ExamEntity getExamById(UUID id, UUID userId) {
        return examRepository.findByIdAndUserId(id, userId)
                .orElseThrow(() -> new IllegalArgumentException("題目不存在或無權限存取"));
    }

    public ExamEntity updateExam(UUID id, ExamUpdateReq req, UUID userId) {
        ExamEntity exam = getExamById(id, userId);
        if (req.getTitle()          != null) exam.setTitle(req.getTitle());
        if (req.getBloomLevel()     != null) exam.setBloomLevel(req.getBloomLevel());
        if (req.getDifficultyLevel()!= null) exam.setDifficultyLevel(req.getDifficultyLevel());
        if (req.getContent()        != null) exam.setContent(req.getContent());
        return examRepository.save(exam);
    }

    public void deleteExam(UUID id, UUID userId) {
        examRepository.delete(getExamById(id, userId));
    }

    // ── 工具方法 ───────────────────────────────────────────────────────────

    /**
     * 將 questionTypes 清單轉為有效清單；若為空則依 questionCount 產生預設單選題。
     */
    private List<QuestionTypeEntry> resolveTypes(ExamGenerateReq req) {
        if (req.getQuestionTypes() != null && !req.getQuestionTypes().isEmpty()) {
            return req.getQuestionTypes();
        }
        QuestionTypeEntry defaultEntry = new QuestionTypeEntry();
        defaultEntry.setType("single");
        defaultEntry.setCount(Math.max(1, Math.min(req.getQuestionCount(), MAX_QUESTIONS)));
        defaultEntry.setPoints(5);
        return List.of(defaultEntry);
    }

    private String resolveBloom(ExamGenerateReq req) {
        if (req.getBloomTarget() != null && !req.getBloomTarget().isBlank())
            return req.getBloomTarget();
        return inferBloomLevel(req.getTopic());
    }

    private String inferBloomLevel(String topic) {
        if (topic == null) return "應用";
        if (topic.contains("定義") || topic.contains("概念") || topic.contains("名詞")) return "記憶";
        if (topic.contains("理解") || topic.contains("說明") || topic.contains("解釋")) return "理解";
        if (topic.contains("分析") || topic.contains("比較") || topic.contains("對比")) return "分析";
        if (topic.contains("評估") || topic.contains("評鑑") || topic.contains("判斷")) return "評鑑";
        if (topic.contains("創作") || topic.contains("設計") || topic.contains("創造")) return "創作";
        return "應用";
    }

    private String buildTitle(ExamGenerateReq req, String type, int order, String stem) {
        String label = promptService.typeLabel(type);
        // 擷取題幹前 20 字作為標題
        String stemPreview = (stem != null && stem.length() > 20)
                ? stem.substring(0, 20) + "…"
                : (stem != null ? stem : "");
        if (!stemPreview.isBlank()) {
            return String.format("[%s] %s", label, stemPreview);
        }
        return String.format("%s %s %s #%d", req.getTopic(), req.getSubject(), label, order);
    }

    private String textOf(JsonNode node, String field) {
        if (node == null || !node.hasNonNull(field)) return null;
        String v = node.get(field).asText().trim();
        return v.isBlank() ? null : v;
    }

    private List<String> nodeToStringList(JsonNode arrNode) {
        if (arrNode == null || !arrNode.isArray()) return null;
        List<String> list = new ArrayList<>();
        for (JsonNode item : arrNode) list.add(item.asText());
        return list.isEmpty() ? null : list;
    }

    private String extractJson(String text) {
        if (text == null) return "{}";
        String clean = text.replaceAll("(?s)```(?:json)?\\s*", "").trim();
        int start = clean.indexOf('{');
        int end   = clean.lastIndexOf('}');
        if (start != -1 && end != -1 && end > start)
            return clean.substring(start, end + 1);
        return clean;
    }

    /** 判斷是否為 mock/示範題回應（AI API 失敗時的 fallback） */
    private boolean isMockResponse(String response) {
        if (response == null) return true;
        return response.contains("_isDemo") || response.contains("Mock 示範題");
    }

    private String escapeJson(String s) {
        if (s == null) return "未知錯誤";
        return s.replace("\"", "'").replace("\n", " ");
    }
}

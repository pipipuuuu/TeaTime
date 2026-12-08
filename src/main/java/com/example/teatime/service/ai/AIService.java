package com.example.teatime.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import jakarta.annotation.PostConstruct;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;

@Service
public class AIService {

    private static final Logger log = LoggerFactory.getLogger(AIService.class);

    @Value("${gemini.api-key:}")
    private String apiKey;

    @Value("${gemini.model:gemini-3.5-flash-lite}")
    private String model;

    // 每次 API 呼叫之間的最小間隔（ms）。由 application.properties 設定，預設 7000ms（2.5-flash 安全值）
    @Value("${gemini.throttle-ms:7000}")
    private long throttleMs;

    private String apiUrl;

    // 記錄上次呼叫時間，確保間隔不小於 throttleMs
    private final AtomicLong lastCallTime = new AtomicLong(0);

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(30))
            .build();

    private final ObjectMapper mapper = new ObjectMapper();

    @PostConstruct
    public void init() {
        apiUrl = "https://generativelanguage.googleapis.com/v1beta/models/"
                + model + ":generateContent?key=";
        log.info("[AIService] 使用模型：{}，節流間隔：{} ms", model, throttleMs);

        if (apiKey == null || apiKey.isBlank()) return;
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create("https://generativelanguage.googleapis.com/v1beta/models?key=" + apiKey))
                    .GET().timeout(Duration.ofSeconds(10)).build();
            HttpResponse<String> res = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
            JsonNode json = mapper.readTree(res.body());
            json.path("models").forEach(m ->
                    log.info("[AIService] 可用模型: {}", m.path("name").asText()));
        } catch (Exception e) {
            log.warn("[AIService] 無法查詢可用模型: {}", e.getMessage());
        }
    }

    // ── 主要出題方法（支援 structured output）──────────────────────────────

    public String generateQuestion(String systemPrompt, String userPrompt,
                                   String subject, String topic, int questionNumber,
                                   String questionType, ObjectNode responseSchema) {
        if (apiKey == null || apiKey.isBlank()) {
            log.warn("[AIService] GEMINI_API_KEY 未設定，使用示範題替代");
            return mockResponse(subject, topic, questionNumber, questionType);
        }

        throttle(questionNumber);

        log.info("[AIService] 呼叫 Gemini {}，題號={}，題型={}", model, questionNumber, questionType);
        try {
            ObjectNode body = mapper.createObjectNode();

            ObjectNode sysInstr = body.putObject("system_instruction");
            sysInstr.putArray("parts").addObject().put("text", systemPrompt);

            ArrayNode contents = body.putArray("contents");
            ObjectNode turn = contents.addObject();
            turn.put("role", "user");
            turn.putArray("parts").addObject().put("text", userPrompt);

            ObjectNode genConfig = body.putObject("generationConfig");
            genConfig.put("maxOutputTokens", 4096);
            genConfig.put("temperature", 0.7);
            genConfig.put("topP", 0.95);

            if (responseSchema != null) {
                genConfig.put("responseMimeType", "application/json");
                genConfig.set("responseSchema", responseSchema);
            }

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(apiUrl + apiKey))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                    .timeout(Duration.ofSeconds(120))
                    .build();

            HttpResponse<String> response =
                    httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            lastCallTime.set(System.currentTimeMillis());
            log.info("[AIService] Gemini 回應狀態碼={}", response.statusCode());

            if (response.statusCode() == 429) {
                log.warn("[AIService] 觸發 rate limit（429），等待 15 秒後重試…");
                Thread.sleep(15_000);
                return generateQuestion(systemPrompt, userPrompt,
                        subject, topic, questionNumber, questionType, responseSchema);
            }

            if (response.statusCode() != 200) {
                log.error("[AIService] Gemini API 錯誤，body={}", response.body());
                return mockResponse(subject, topic, questionNumber, questionType);
            }

            JsonNode json = mapper.readTree(response.body());
            JsonNode candidates = json.path("candidates");
            if (candidates.isEmpty()) {
                log.error("[AIService] Gemini 回應無 candidates，可能被安全過濾，body={}",
                        response.body());
                return mockResponse(subject, topic, questionNumber, questionType);
            }

            String text = candidates.get(0)
                    .path("content").path("parts").get(0)
                    .path("text").asText();
            log.info("[AIService] 題目產生成功，題號={}", questionNumber);
            return text;

        } catch (Exception e) {
            log.error("[AIService] 呼叫 Gemini 發生例外: {}", e.getMessage(), e);
            return mockResponse(subject, topic, questionNumber, questionType);
        }
    }

    /**
     * 批次出題：一次 API 呼叫請 Gemini 回傳 count 道題目的 JSON 陣列。
     * 回傳原始 JSON 字串（含 questions 陣列），由 ExamService 解析。
     */
    public String generateBatch(String systemPrompt, String userPrompt,
                                String subject, String topic, int batchStartNum, int count,
                                String questionType, ObjectNode batchSchema) {
        if (apiKey == null || apiKey.isBlank()) {
            log.warn("[AIService] GEMINI_API_KEY 未設定，批次使用 mock");
            return buildMockBatch(subject, topic, batchStartNum, count, questionType);
        }

        throttle(batchStartNum);

        log.info("[AIService] 批次呼叫 Gemini {}，起始題號={}，數量={}，題型={}",
                model, batchStartNum, count, questionType);
        try {
            ObjectNode body = mapper.createObjectNode();

            ObjectNode sysInstr = body.putObject("system_instruction");
            sysInstr.putArray("parts").addObject().put("text", systemPrompt);

            ArrayNode contents = body.putArray("contents");
            ObjectNode turn = contents.addObject();
            turn.put("role", "user");
            turn.putArray("parts").addObject().put("text", userPrompt);

            ObjectNode genConfig = body.putObject("generationConfig");
            genConfig.put("maxOutputTokens", 32768);
            genConfig.put("temperature", 0.75);
            genConfig.put("topP", 0.95);

            if (batchSchema != null) {
                genConfig.put("responseMimeType", "application/json");
                genConfig.set("responseSchema", batchSchema);
            }

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(apiUrl + apiKey))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                    .timeout(Duration.ofSeconds(180))
                    .build();

            HttpResponse<String> response =
                    httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            lastCallTime.set(System.currentTimeMillis());
            log.info("[AIService] 批次回應狀態碼={}", response.statusCode());

            if (response.statusCode() == 429) {
                log.warn("[AIService] 觸發 rate limit（429），等待 15 秒後重試…");
                Thread.sleep(15_000);
                return generateBatch(systemPrompt, userPrompt,
                        subject, topic, batchStartNum, count, questionType, batchSchema);
            }

            if (response.statusCode() != 200) {
                log.error("[AIService] Gemini API 批次錯誤，body={}", response.body());
                return buildMockBatch(subject, topic, batchStartNum, count, questionType);
            }

            JsonNode json = mapper.readTree(response.body());
            JsonNode candidates = json.path("candidates");
            if (candidates.isEmpty()) {
                log.error("[AIService] 批次回應無 candidates，body={}", response.body());
                return buildMockBatch(subject, topic, batchStartNum, count, questionType);
            }

            String text = candidates.get(0)
                    .path("content").path("parts").get(0)
                    .path("text").asText();
            log.info("[AIService] 批次產生成功，題型={}，數量={}", questionType, count);
            return text;

        } catch (Exception e) {
            log.error("[AIService] 批次呼叫 Gemini 發生例外: {}", e.getMessage(), e);
            return buildMockBatch(subject, topic, batchStartNum, count, questionType);
        }
    }

    private String buildMockBatch(String subject, String topic, int startNum, int count, String type) {
        StringBuilder sb = new StringBuilder("{\"questions\":[");
        for (int i = 0; i < count; i++) {
            if (i > 0) sb.append(",");
            sb.append(mockResponse(subject, topic, startNum + i, type));
        }
        sb.append("]}");
        return sb.toString();
    }

    // ── 向後相容 ────────────────────────────────────────────────────────────

    public String generateQuestionText(String systemPrompt, String userPrompt,
                                       String subject, String topic, int questionNumber) {
        return generateQuestion(systemPrompt, userPrompt,
                subject, topic, questionNumber, "single", null);
    }

    // ── 節流控制：確保呼叫間隔 ≥ throttleMs ───────────────────────────────

    private void throttle(int questionNumber) {
        if (throttleMs <= 0) return;
        long now  = System.currentTimeMillis();
        long last = lastCallTime.get();
        long wait = throttleMs - (now - last);
        if (wait > 0) {
            log.info("[AIService] 節流等待 {} ms（題號={}）", wait, questionNumber);
            try {
                Thread.sleep(wait);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        lastCallTime.set(System.currentTimeMillis());
    }

    // ── 圖片內容分析（#6 從圖片出題 / #7 舊試卷數位化）──────────────────────
    /**
     * 傳入圖片 bytes，呼叫 Gemini Vision 提取教材文字內容。
     * 回傳可用於命題的純文字摘要。
     */
    public String analyzeImageContent(byte[] imageBytes, String mimeType) {
        if (apiKey == null || apiKey.isBlank()) {
            return "（示範模式）圖片分析功能需要設定 GEMINI_API_KEY。請在 .env 中加入金鑰後重試。";
        }
        throttle(0);
        try {
            String base64 = Base64.getEncoder().encodeToString(imageBytes);

            ObjectNode body = mapper.createObjectNode();
            ArrayNode contents = body.putArray("contents");
            ObjectNode turn = contents.addObject();
            turn.put("role", "user");
            ArrayNode parts = turn.putArray("parts");

            // 文字指令
            parts.addObject().put("text",
                "你是一位教學助理。請仔細識別這張圖片中的所有文字內容（包含題目、圖表說明、公式、表格），"
                + "以繁體中文整理成結構化的教材摘要，供後續智能出題使用。"
                + "請保留所有關鍵概念、數據和知識點，若有數學公式請以文字描述。"
                + "直接輸出摘要內容，不需要前言或解釋。");

            // 圖片資料
            ObjectNode imgPart = parts.addObject();
            ObjectNode inlineData = imgPart.putObject("inline_data");
            inlineData.put("mime_type", mimeType);
            inlineData.put("data", base64);

            ObjectNode genConfig = body.putObject("generationConfig");
            genConfig.put("maxOutputTokens", 4096);
            genConfig.put("temperature", 0.2);

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(apiUrl + apiKey))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                    .timeout(Duration.ofSeconds(120))
                    .build();

            HttpResponse<String> response =
                    httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            lastCallTime.set(System.currentTimeMillis());

            if (response.statusCode() != 200) {
                log.error("[AIService] 圖片分析失敗，status={}, body={}", response.statusCode(), response.body());
                return "圖片分析失敗（API 回傳 " + response.statusCode() + "），請確認圖片格式是否支援。";
            }

            JsonNode json = mapper.readTree(response.body());
            return json.path("candidates").get(0)
                       .path("content").path("parts").get(0)
                       .path("text").asText("（圖片中未偵測到可識別的文字內容）");

        } catch (Exception e) {
            log.error("[AIService] 圖片分析發生例外: {}", e.getMessage(), e);
            return "圖片分析時發生錯誤：" + e.getMessage();
        }
    }

    // ── AI 修題建議（#8）────────────────────────────────────────────────────
    /**
     * 針對一道現有題目，請 Gemini 提供修改建議。
     */
    public String suggestImprovement(String type, String stem,
                                      List<String> options, String answer,
                                      String explanation) {
        if (apiKey == null || apiKey.isBlank()) {
            return "AI 修題功能需要設定 GEMINI_API_KEY。請在 .env 中加入金鑰後重試。";
        }
        throttle(0);
        try {
            String typeLabel = switch (type != null ? type : "single") {
                case "multiple"    -> "多選題";
                case "fill"        -> "填充題";
                case "calculation" -> "計算題";
                case "short"       -> "簡答題";
                default            -> "單選題";
            };
            StringBuilder prompt = new StringBuilder();
            prompt.append("你是一位資深教師兼命題委員，擅長依據台灣 108 課綱設計高品質的評量題目。\n\n");
            prompt.append("請針對以下【").append(typeLabel).append("】提供修改建議：\n\n");
            prompt.append("【題幹】").append(stem != null ? stem : "（無）").append("\n\n");
            if (options != null && !options.isEmpty()) {
                prompt.append("【選項】\n");
                options.forEach(o -> prompt.append("  - ").append(o).append("\n"));
                prompt.append("\n");
            }
            if (answer != null && !answer.isBlank())
                prompt.append("【答案】").append(answer).append("\n\n");
            if (explanation != null && !explanation.isBlank())
                prompt.append("【解析】").append(explanation).append("\n\n");
            prompt.append("請從以下角度逐項分析並給出具體改寫建議（繁體中文，400 字以內）：\n");
            prompt.append("1. 題幹表達是否清晰、無歧義\n");
            if (options != null && !options.isEmpty())
                prompt.append("2. 干擾選項設計是否合理（是否太明顯或太相似）\n");
            prompt.append("3. 難度是否適中、是否符合 Bloom 認知層次\n");
            prompt.append("4. 若有改寫空間，請直接提供改寫後的題幹或選項建議\n");

            ObjectNode body = mapper.createObjectNode();
            body.putArray("contents").addObject()
                .put("role", "user")
                .putArray("parts").addObject()
                .put("text", prompt.toString());
            ObjectNode genConfig = body.putObject("generationConfig");
            genConfig.put("maxOutputTokens", 1024);
            genConfig.put("temperature", 0.5);

            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(apiUrl + apiKey))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                    .timeout(Duration.ofSeconds(60))
                    .build();

            HttpResponse<String> response =
                    httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            lastCallTime.set(System.currentTimeMillis());

            if (response.statusCode() != 200) {
                log.error("[AIService] 修題建議失敗，status={}", response.statusCode());
                return "AI 修題建議暫時無法使用（" + response.statusCode() + "），請稍後再試。";
            }

            JsonNode json = mapper.readTree(response.body());
            return json.path("candidates").get(0)
                       .path("content").path("parts").get(0)
                       .path("text").asText("（未收到建議內容）");

        } catch (Exception e) {
            log.error("[AIService] 修題建議發生例外: {}", e.getMessage(), e);
            return "AI 修題建議時發生錯誤：" + e.getMessage();
        }
    }

    // ── Mock 回應 ───────────────────────────────────────────────────────────

    private String mockResponse(String subject, String topic, int num, String type) {
        return switch (type) {
            case "multiple" -> String.format("""
                    {"type":"multiple","stem":"根據%s「%s」，下列敘述哪些正確？（Mock 示範題 #%d）",
                     "options":["A. 選項甲","B. 選項乙","C. 選項丙","D. 選項丁","E. 選項戊"],
                     "answers":["A","C"],
                     "explanation":"此為未設定 API 金鑰時的多選示範題。"}
                    """, subject, topic, num);
            case "fill" -> String.format("""
                    {"type":"fill","stem":"___（1）是%s中「%s」的重要概念，其特性為___（2）。（Mock 示範題 #%d）",
                     "answers":["填空答案一","填空答案二"],
                     "explanation":"此為未設定 API 金鑰時的填充示範題。"}
                    """, subject, topic, num);
            case "calculation" -> String.format("""
                    {"type":"calculation","stem":"某%s題目涉及「%s」，請計算相關數值。（Mock 示範題 #%d）",
                     "solution_steps":"步驟一：列出已知條件\\n步驟二：套用公式\\n步驟三：計算結果",
                     "answer":"42（單位）",
                     "explanation":"此為未設定 API 金鑰時的計算示範題。"}
                    """, subject, topic, num);
            case "short" -> String.format("""
                    {"type":"short","stem":"請說明%s「%s」的核心概念及其應用。（Mock 示範題 #%d）",
                     "model_answer":"參考答案：概念定義 + 舉例說明 + 應用場景。",
                     "scoring_points":["正確說明核心概念（2分）","舉出適當例子（2分）","說明應用場景（1分）"],
                     "explanation":"此為未設定 API 金鑰時的簡答示範題。"}
                    """, subject, topic, num);
            default -> String.format("""
                    {"type":"single","stem":"根據108課綱素養導向，下列關於%s「%s」的敘述，何者正確？（Mock 示範題 #%d）",
                     "options":["A. 選項一（待 AI 產生）","B. 選項二（待 AI 產生）","C. 選項三（待 AI 產生）","D. 選項四（待 AI 產生）"],
                     "answer":"B",
                     "explanation":"此為未設定 API 金鑰時的單選示範題。",
                     "_isDemo":true}
                    """, subject, topic, num);
        };
    }
}

package com.example.teatime.controller;

import com.example.teatime.model.dto.ExamGenerateReq;
import com.example.teatime.model.dto.ExamUpdateReq;
import com.example.teatime.model.entity.ExamEntity;
import com.example.teatime.model.entity.UserEntity;
import com.example.teatime.service.ai.AIService;
import com.example.teatime.service.exam.ExamService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.concurrent.CompletableFuture;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/exams")
@RequiredArgsConstructor
public class ExamController {

    private final ExamService examService;
    private final AIService   aiService;

    @GetMapping
    public ResponseEntity<List<ExamEntity>> getAllExams(Authentication auth) {
        return ResponseEntity.ok(examService.getExamsByUser(getUserId(auth)));
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> getExam(@PathVariable UUID id, Authentication auth) {
        try {
            return ResponseEntity.ok(examService.getExamById(id, getUserId(auth)));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        }
    }

    @PostMapping("/generate")
    public ResponseEntity<List<ExamEntity>> generateExam(@RequestBody ExamGenerateReq req, Authentication auth) {
        return ResponseEntity.ok(examService.generateAndSaveExams(req, getUserId(auth)));
    }

    @PostMapping(value = "/generate-stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter generateExamStream(@RequestBody ExamGenerateReq req, Authentication auth) {
        UUID userId = getUserId(auth);
        SseEmitter emitter = new SseEmitter(300_000L); // 5 分鐘超時
        CompletableFuture.runAsync(() -> examService.generateWithProgress(req, userId, emitter));
        return emitter;
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> updateExam(@PathVariable UUID id,
                                        @RequestBody ExamUpdateReq req,
                                        Authentication auth) {
        try {
            return ResponseEntity.ok(examService.updateExam(id, req, getUserId(auth)));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage()));
        }
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> deleteExam(@PathVariable UUID id, Authentication auth) {
        try {
            examService.deleteExam(id, getUserId(auth));
            return ResponseEntity.noContent().build();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        }
    }

    // ── #8 AI 修題建議 ────────────────────────────────────────────────────
    @PostMapping("/{id}/improve")
    public ResponseEntity<Map<String, String>> improveExam(
            @PathVariable UUID id, Authentication auth) {
        try {
            ExamEntity exam = examService.getExamById(id, getUserId(auth));
            // 取出題幹、選項、答案、解析
            String stem        = exam.getStemText();
            java.util.List<String> options = exam.getOptionsData();
            String answer      = exam.getAnswerText();
            java.util.List<String> answers = exam.getAnswersData();
            String explanation = exam.getExplanationText();
            String type        = exam.getQuestionType() != null ? exam.getQuestionType() : "single";

            // 多選題答案合併
            String answerStr = ("multiple".equals(type) && answers != null && !answers.isEmpty())
                    ? String.join("、", answers) : answer;

            String suggestion = aiService.suggestImprovement(type, stem, options, answerStr, explanation);
            return ResponseEntity.ok(Map.of("suggestion", suggestion));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        } catch (Exception e) {
            return ResponseEntity.internalServerError()
                    .body(Map.of("error", "AI 修題建議失敗：" + e.getMessage()));
        }
    }

    private UUID getUserId(Authentication auth) {
        return ((UserEntity) auth.getPrincipal()).getId();
    }
}

package com.example.teatime.controller;

import com.example.teatime.model.dto.ExamGenerateReq;
import com.example.teatime.model.dto.ExamUpdateReq;
import com.example.teatime.model.entity.ExamEntity;
import com.example.teatime.service.ai.AIService;
import com.example.teatime.service.exam.ExamService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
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
    public ResponseEntity<List<ExamEntity>> getAllExams() {
        return ResponseEntity.ok(examService.getAllExams());
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> getExam(@PathVariable UUID id) {
        try {
            return ResponseEntity.ok(examService.getExamById(id));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        }
    }

    @PostMapping("/generate")
    public ResponseEntity<List<ExamEntity>> generateExam(@RequestBody ExamGenerateReq req) {
        return ResponseEntity.ok(examService.generateAndSaveExams(req));
    }

    @PostMapping(value = "/generate-stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter generateExamStream(@RequestBody ExamGenerateReq req) {
        SseEmitter emitter = new SseEmitter(300_000L);
        CompletableFuture.runAsync(() -> examService.generateWithProgress(req, emitter));
        return emitter;
    }

    @PutMapping("/{id}")
    public ResponseEntity<?> updateExam(@PathVariable UUID id,
                                        @RequestBody ExamUpdateReq req) {
        try {
            return ResponseEntity.ok(examService.updateExam(id, req));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage()));
        }
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> deleteExam(@PathVariable UUID id) {
        try {
            examService.deleteExam(id);
            return ResponseEntity.noContent().build();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.notFound().build();
        }
    }

    // ── #8 AI 修題建議 ────────────────────────────────────────────────────
    @PostMapping("/{id}/improve")
    public ResponseEntity<Map<String, String>> improveExam(@PathVariable UUID id) {
        try {
            ExamEntity exam = examService.getExamById(id);
            String stem        = exam.getStemText();
            java.util.List<String> options = exam.getOptionsData();
            String answer      = exam.getAnswerText();
            java.util.List<String> answers = exam.getAnswersData();
            String explanation = exam.getExplanationText();
            String type        = exam.getQuestionType() != null ? exam.getQuestionType() : "single";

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
}

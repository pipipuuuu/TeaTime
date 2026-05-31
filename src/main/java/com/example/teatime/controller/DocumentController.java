package com.example.teatime.controller;

import com.example.teatime.service.ai.AIService;
import com.example.teatime.service.document.ScanService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import java.io.IOException;

@RestController
@RequestMapping("/api/documents")
@RequiredArgsConstructor
public class DocumentController {

    private final ScanService scanService;
    private final AIService   aiService;

    // ── 原有：PDF / DOCX / TXT 上傳 ─────────────────────────────────────
    @PostMapping(value = "/upload", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<String> uploadMaterial(@RequestParam("file") MultipartFile file) {
        if (file == null || file.isEmpty()) {
            return ResponseEntity.badRequest().body("檔案不可為空");
        }
        try {
            String result = scanService.analyzeDocument(file);
            return ResponseEntity.ok(result);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(e.getMessage());
        } catch (IOException e) {
            return ResponseEntity.internalServerError().body("文件解析失敗：" + e.getMessage());
        }
    }

    // ── #6/#7 圖片上傳（截圖 / 舊試卷掃描）─────────────────────────────
    @PostMapping(value = "/upload-image", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<String> uploadImage(@RequestParam("file") MultipartFile file) {
        if (file == null || file.isEmpty()) {
            return ResponseEntity.badRequest().body("圖片不可為空");
        }
        String contentType = file.getContentType() != null ? file.getContentType() : "";
        if (!contentType.startsWith("image/")) {
            return ResponseEntity.badRequest().body("請上傳圖片格式（JPG / PNG / WEBP / GIF）");
        }
        // 限制 10MB
        if (file.getSize() > 10 * 1024 * 1024) {
            return ResponseEntity.badRequest().body("圖片大小請勿超過 10MB");
        }
        try {
            byte[] bytes = file.getBytes();
            String result = aiService.analyzeImageContent(bytes, contentType);
            return ResponseEntity.ok(result);
        } catch (IOException e) {
            return ResponseEntity.internalServerError().body("圖片讀取失敗：" + e.getMessage());
        }
    }
}
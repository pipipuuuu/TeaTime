package com.example.teatime.controller;

import com.example.teatime.model.dto.WordExportReq;
import com.example.teatime.service.document.WordExportService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/export")
@RequiredArgsConstructor
public class ExportController {

    private final WordExportService wordExportService;

    private static final String DOCX_MIME =
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    @PostMapping(value = "/docx", consumes = MediaType.APPLICATION_JSON_VALUE)
    public ResponseEntity<byte[]> exportDocx(@RequestBody WordExportReq req) {
        byte[] bytes = wordExportService.export(req);
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.parseMediaType(DOCX_MIME));
        headers.setContentDispositionFormData("attachment", "TeaTime_Exam.docx");
        return ResponseEntity.ok().headers(headers).body(bytes);
    }
}

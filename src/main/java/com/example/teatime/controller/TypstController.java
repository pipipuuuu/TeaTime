package com.example.teatime.controller;

import com.example.teatime.service.typst.TypstCompilerService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/typst")
@RequiredArgsConstructor
public class TypstController {

    private final TypstCompilerService typstCompilerService;

    @PostMapping(value = "/compile", consumes = MediaType.TEXT_PLAIN_VALUE, produces = MediaType.APPLICATION_PDF_VALUE)
    public ResponseEntity<byte[]> compilePdf(@RequestBody String typstCode) {
        byte[] pdfBytes = typstCompilerService.compileToPdf(typstCode);

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_PDF);
        headers.setContentDispositionFormData("attachment", "TeaTime_Exam.pdf");

        return ResponseEntity.ok()
                .headers(headers)
                .body(pdfBytes);
    }
}
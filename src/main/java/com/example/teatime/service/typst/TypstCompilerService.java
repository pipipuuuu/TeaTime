package com.example.teatime.service.typst;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

@Service
public class TypstCompilerService {

    @Value("${app.typst.command:typst}")
    private String typstCommand;

    @Value("${app.typst.timeout-seconds:60}")
    private long timeoutSeconds;

    /**
     * 利用 Java ProcessBuilder 調用本地端 Typst 編譯器
     */
    public byte[] compileToPdf(String typstCode) {
        if (typstCode == null || typstCode.isBlank()) {
            throw new IllegalArgumentException("typstCode 不能为空");
        }

        Path tempDir = null;
        try {
            tempDir = Files.createTempDirectory("typst-compile-");
            Path sourceFile = tempDir.resolve("main.typ");
            Path pdfFile = tempDir.resolve("output.pdf");

            Files.writeString(sourceFile, typstCode, StandardCharsets.UTF_8);

            Process process = new ProcessBuilder(typstCommand, "compile", sourceFile.toString(), pdfFile.toString())
                    .directory(tempDir.toFile())
                    .start();

            boolean finished = process.waitFor(timeoutSeconds, TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
                throw new IllegalStateException("Typst 編譯超時");
            }

            if (process.exitValue() != 0) {
                String stderr = new String(process.getErrorStream().readAllBytes(), StandardCharsets.UTF_8);
                throw new IllegalStateException("Typst 編譯失敗: " + stderr.trim());
            }

            if (!Files.exists(pdfFile)) {
                throw new IllegalStateException("Typst 編譯完成但未生成 PDF");
            }

            return Files.readAllBytes(pdfFile);
        } catch (IOException e) {
            throw new IllegalStateException("Typst 編譯過程發生 I/O 錯誤", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Typst 編譯被中斷", e);
        } finally {
            if (tempDir != null) {
                cleanupDirectory(tempDir);
            }
        }
    }

    private void cleanupDirectory(Path root) {
        try (Stream<Path> paths = Files.walk(root)) {
            paths.sorted(java.util.Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                }
            });
        } catch (IOException ignored) {
        }
    }
}
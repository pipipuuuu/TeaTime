package com.example.teatime.service.document;

import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * 文件掃描服務：從 PDF / DOCX / TXT 萃取純文字，並進行智能截取。
 *
 * 改善重點（相較舊版）：
 *  1. 最大脈絡由 1500 字元提升至 4000 字元
 *  2. 智能段落萃取：去除頁碼、頁首頁尾雜訊，優先保留資訊密度高的段落
 *  3. 回傳純文字（不含報告標頭），供 AI 直接使用
 *  4. DocumentController 負責組裝顯示用的報告格式
 */
@Service
public class ScanService {

    private static final Logger log = LoggerFactory.getLogger(ScanService.class);
    private static final int MAX_CONTEXT_CHARS = 4000;   // AI 上下文長度上限
    private static final int MIN_PARA_CHARS    = 8;      // 太短的段落直接略過
    private static final int MAX_PARA_CHARS    = 800;    // 單段超過此長度則直接截斷

    // ── 主入口 ──────────────────────────────────────────────────────────────

    /**
     * 分析文件並回傳最多 MAX_CONTEXT_CHARS 字元的純文字內容。
     * 回傳值：乾淨的文件文字，適合直接傳給 AI 作為脈絡。
     */
    public String analyzeDocument(MultipartFile file) throws IOException {
        if (file == null || file.isEmpty())
            throw new IllegalArgumentException("上傳檔案不可為空");

        String filename = Objects.requireNonNull(
                file.getOriginalFilename(), "檔名不可為空").toLowerCase();
        String rawText;

        if (filename.endsWith(".pdf")) {
            rawText = extractPdfText(file);
        } else if (filename.endsWith(".docx")) {
            rawText = extractDocxText(file);
        } else if (filename.endsWith(".txt") || filename.endsWith(".md")) {
            rawText = new String(file.getBytes(), StandardCharsets.UTF_8);
        } else {
            throw new IllegalArgumentException("不支援的格式，請上傳 PDF、DOCX、TXT 或 MD");
        }

        log.info("[ScanService] 檔案={}, 原始字數={}", filename, rawText.length());
        return smartExtract(rawText);
    }

    /**
     * 萃取文件的完整文字（不截斷），供教材庫儲存使用。
     */
    public String extractFullText(MultipartFile file) throws IOException {
        if (file == null || file.isEmpty())
            throw new IllegalArgumentException("上傳檔案不可為空");

        String filename = Objects.requireNonNull(
                file.getOriginalFilename(), "檔名不可為空").toLowerCase();

        if (filename.endsWith(".pdf")) {
            return extractPdfText(file);
        } else if (filename.endsWith(".docx")) {
            return extractDocxText(file);
        } else if (filename.endsWith(".txt") || filename.endsWith(".md")) {
            return new String(file.getBytes(), StandardCharsets.UTF_8);
        } else {
            throw new IllegalArgumentException("不支援的格式，請上傳 PDF、DOCX、TXT 或 MD");
        }
    }

    // ── 文字萃取 ─────────────────────────────────────────────────────────────

    private String extractPdfText(MultipartFile file) throws IOException {
        try (PDDocument doc = Loader.loadPDF(file.getBytes())) {
            PDFTextStripper stripper = new PDFTextStripper();
            String raw = stripper.getText(doc);
            return cleanChineseText(raw);
        }
    }

    private String extractDocxText(MultipartFile file) throws IOException {
        try (XWPFDocument doc = new XWPFDocument(file.getInputStream())) {
            StringBuilder sb = new StringBuilder();
            doc.getParagraphs().forEach(p -> {
                String text = p.getText().trim();
                if (!text.isEmpty()) sb.append(text).append("\n");
            });
            // 亦萃取表格內文字
            doc.getTables().forEach(table ->
                table.getRows().forEach(row ->
                    row.getTableCells().forEach(cell -> {
                        String text = cell.getText().trim();
                        if (!text.isEmpty()) sb.append(text).append("\n");
                    })
                )
            );
            return sb.toString();
        }
    }

    /**
     * 移除注音符號、過多空白、合併多行空白；
     * 不移除任何漢字、英文、標點，保留原始內容。
     */
    private String cleanChineseText(String text) {
        return text
                // 移除注音符號 & 聲調
                .replaceAll("[\\u02C7\\u02C9-\\u02CB\\u02D9\\u3105-\\u312F\\u31A0-\\u31BF]", "")
                // 半形空白正規化（不跨行）
                .replaceAll("[ \\t]+", " ")
                // 移除只含空白的行
                .replaceAll("(?m)^\\s+$", "")
                // 壓縮連續空行（最多保留一個）
                .replaceAll("\\n{3,}", "\n\n")
                .trim();
    }

    // ── 智能段落萃取 ──────────────────────────────────────────────────────────

    /**
     * 從原始文字中智能萃取最多 MAX_CONTEXT_CHARS 字元的高資訊密度段落。
     *
     * 策略：
     *  1. 按空行拆分段落
     *  2. 過濾純頁碼行、頁首標記、短碎片
     *  3. 依「資訊密度」（非空白字元比例 × 段落長度）排序，
     *     取前 N 段，再依原始順序重排（保留語義脈絡）
     *  4. 總長不超過 MAX_CONTEXT_CHARS
     *
     * 若文件本身短於 MAX_CONTEXT_CHARS，直接回傳全文。
     */
    private String smartExtract(String rawText) {
        // 文件已夠短，直接回傳
        String flat = rawText.replaceAll("\\s+", " ").trim();
        if (flat.length() <= MAX_CONTEXT_CHARS) return flat;

        // 按段落分割
        String[] lines = rawText.split("\\n");
        List<Paragraph> paras = new ArrayList<>();
        StringBuilder buf = new StringBuilder();

        for (String line : lines) {
            String trimmed = line.trim();
            if (trimmed.isEmpty()) {
                if (buf.length() > 0) {
                    paras.add(new Paragraph(buf.toString().trim()));
                    buf.setLength(0);
                }
            } else {
                buf.append(trimmed).append(" ");
            }
        }
        if (buf.length() > 0) paras.add(new Paragraph(buf.toString().trim()));

        // 過濾無效段落
        paras.removeIf(p ->
            p.text.length() < MIN_PARA_CHARS          // 太短
            || p.text.matches("^\\d+$")               // 純數字（頁碼）
            || p.text.matches("^[-–—=＝﹦*★]+$")      // 裝飾線
            || p.text.matches("^第\\s*\\d+\\s*頁.*")  // 頁碼標記
        );

        // 截斷過長的單段
        for (Paragraph p : paras) {
            if (p.text.length() > MAX_PARA_CHARS)
                p.text = p.text.substring(0, MAX_PARA_CHARS) + "…";
        }

        // 依資訊密度排序（密度高 = 非空白字元多、段落長）
        List<Paragraph> ranked = new ArrayList<>(paras);
        ranked.sort((a, b) -> Double.compare(b.density(), a.density()));

        // 依序貪心取段落，直到達到字元上限；用原始 index 保留順序
        List<Integer> selected = new ArrayList<>();
        int total = 0;
        for (int ri = 0; ri < ranked.size(); ri++) {
            Paragraph p = ranked.get(ri);
            if (total + p.text.length() + 1 > MAX_CONTEXT_CHARS) continue;
            // 找回在 paras 中的原始位置
            int origIdx = paras.indexOf(p);
            if (!selected.contains(origIdx)) {
                selected.add(origIdx);
                total += p.text.length() + 1;
            }
            if (total >= MAX_CONTEXT_CHARS) break;
        }
        selected.sort(Integer::compareTo); // 還原文件順序

        StringBuilder result = new StringBuilder();
        for (int idx : selected) {
            if (result.length() > 0) result.append(" ");
            result.append(paras.get(idx).text);
        }

        String out = result.toString().trim();
        log.info("[ScanService] 智能萃取完成，輸出 {} 字元（來自 {} 個段落中的 {} 個）",
                out.length(), paras.size(), selected.size());
        return out;
    }

    // ── 段落輔助類別 ────────────────────────────────────────────────────────

    private static class Paragraph {
        String text;
        Paragraph(String text) { this.text = text; }

        /** 資訊密度：有效字元數（去除空白後） */
        double density() {
            long nonSpace = text.chars().filter(c -> !Character.isWhitespace(c)).count();
            return (double) nonSpace;
        }
    }
}

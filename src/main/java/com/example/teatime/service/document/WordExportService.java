package com.example.teatime.service.document;

import com.example.teatime.model.dto.WordExportReq;
import com.example.teatime.model.dto.WordExportReq.Question;
import com.example.teatime.model.dto.WordExportReq.Settings;
import org.apache.poi.xwpf.usermodel.*;
import org.openxmlformats.schemas.wordprocessingml.x2006.main.*;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.List;

@Service
public class WordExportService {

    public byte[] export(WordExportReq req) {
        Settings s = req.getSettings() != null ? req.getSettings() : new Settings();
        List<Question> questions = req.getQuestions() != null ? req.getQuestions() : List.of();
        String cjkFont = mapCjkFont(s.getFont());
        double fontSize = parseFontSize(s.getFontSize());

        try (XWPFDocument doc = new XWPFDocument()) {
            setupPage(doc, s);
            addHeader(doc, s, cjkFont, fontSize);
            if (!s.isShowAnswerKey()) addStudentFields(doc, s, cjkFont);
            addQuestions(doc, s, questions, cjkFont, fontSize);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            doc.write(out);
            return out.toByteArray();
        } catch (IOException e) {
            throw new IllegalStateException("Word 文件生成失敗", e);
        }
    }

    // ── 頁面設定 ──────────────────────────────────────────────────────────
    private void setupPage(XWPFDocument doc, Settings s) {
        CTBody body = doc.getDocument().getBody();
        CTSectPr sectPr = body.isSetSectPr() ? body.getSectPr() : body.addNewSectPr();

        CTPageSz pgSz = sectPr.isSetPgSz() ? sectPr.getPgSz() : sectPr.addNewPgSz();
        int[] wh = paperTwips(s.getPaper());
        boolean landscape = "landscape".equals(s.getOrientation());
        pgSz.setW(BigInteger.valueOf(landscape ? wh[1] : wh[0]));
        pgSz.setH(BigInteger.valueOf(landscape ? wh[0] : wh[1]));
        if (landscape) pgSz.setOrient(STPageOrientation.LANDSCAPE);

        CTPageMar mar = sectPr.isSetPgMar() ? sectPr.getPgMar() : sectPr.addNewPgMar();
        mar.setTop(BigInteger.valueOf(mmToTwips(s.getMarginTop())));
        mar.setBottom(BigInteger.valueOf(mmToTwips(s.getMarginBottom())));
        mar.setLeft(BigInteger.valueOf(mmToTwips(s.getMarginLeft())));
        mar.setRight(BigInteger.valueOf(mmToTwips(s.getMarginRight())));
        mar.setHeader(BigInteger.valueOf(mmToTwips(10)));
        mar.setFooter(BigInteger.valueOf(mmToTwips(10)));
        mar.setGutter(BigInteger.ZERO);
    }

    // ── 頁首 ──────────────────────────────────────────────────────────────
    private void addHeader(XWPFDocument doc, Settings s, String cjkFont, double fontSize) {
        if (s.getSchoolName() != null && !s.getSchoolName().isBlank()) {
            XWPFParagraph p = doc.createParagraph();
            p.setAlignment(ParagraphAlignment.CENTER);
            p.setSpacingAfter(0);
            applyStyle(p.createRun(), cjkFont, 14, false).setText(s.getSchoolName());
        }

        XWPFParagraph titleP = doc.createParagraph();
        titleP.setAlignment(ParagraphAlignment.CENTER);
        titleP.setSpacingAfter(0);
        String title = (s.getExamTitle() != null && !s.getExamTitle().isBlank())
                ? s.getExamTitle() : "測驗題目卷";
        applyStyle(titleP.createRun(), cjkFont, 16, true).setText(title);

        List<String> meta = new ArrayList<>();
        if (s.getSubject() != null && !s.getSubject().isBlank()) meta.add("科目：" + s.getSubject());
        if (s.getGrade()   != null && !s.getGrade().isBlank())   meta.add("年級：" + s.getGrade());
        if (s.getDate()    != null && !s.getDate().isBlank())    meta.add("日期：" + s.getDate());
        if (!meta.isEmpty()) {
            XWPFParagraph metaP = doc.createParagraph();
            metaP.setAlignment(ParagraphAlignment.CENTER);
            metaP.setSpacingAfter(0);
            applyStyle(metaP.createRun(), cjkFont, 10, false)
                    .setText(String.join("        ", meta));
        }

        if (s.isHeaderLine()) addRule(doc);
    }

    // ── 作答欄位 ─────────────────────────────────────────────────────────
    private void addStudentFields(XWPFDocument doc, Settings s, String cjkFont) {
        List<String> fields = new ArrayList<>();
        if (s.isShowClassName())   fields.add("班級：＿＿＿＿");
        if (s.isShowSeatNo())      fields.add("座號：＿＿");
        if (s.isShowStudentName()) fields.add("姓名：＿＿＿＿＿＿");
        if (s.isShowTotalScore())  fields.add("總分：＿＿＿＿");

        if (!fields.isEmpty()) {
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingAfter(0);
            applyStyle(p.createRun(), cjkFont, 10, false)
                    .setText(String.join("　　", fields));
        }
        addRule(doc);
    }

    // ── 題型常數 ──────────────────────────────────────────────────────────
    private static final String[] TYPE_ORDER = { "single", "multiple", "fill", "calculation", "short" };
    private static final String[] TYPE_NAMES = { "單選題", "多選題", "填充題", "計算題", "簡答題" };
    private static final String[] CN_NUMS    = { "一", "二", "三", "四", "五" };

    // ── 題目 ─────────────────────────────────────────────────────────────
    private void addQuestions(XWPFDocument doc, Settings s, List<Question> questions,
                              String cjkFont, double fontSize) {
        XWPFParagraph spacer = doc.createParagraph();
        spacer.setSpacingBefore(60);
        spacer.setSpacingAfter(0);

        if (questions.isEmpty()) {
            applyStyle(doc.createParagraph().createRun(), cjkFont, fontSize, false)
                    .setText("（請從題庫選擇題目）");
            return;
        }

        int spacingTwips = s.getQuestionSpacingPt() * 20; // 1pt = 20 twips
        int displayNum   = Math.max(1, s.getQuestionStartNumber());

        if (!s.isAutoSections()) {
            // ── 單節模式（舊行為）──────────────────────────────────
            String secTitle = buildSectionTitle(s);
            XWPFParagraph sectionP = doc.createParagraph();
            sectionP.setSpacingAfter(120);
            applyStyle(sectionP.createRun(), cjkFont, fontSize, true).setText(secTitle);

            for (int i = 0; i < questions.size(); i++) {
                addQuestionItem(doc, s, questions.get(i), cjkFont, fontSize, displayNum++, i > 0, spacingTwips);
            }
        } else {
            // ── 自動依題型分節 ─────────────────────────────────────
            // 前端已依 TYPE_ORDER 排序，這裡直接依連續相同 type 分組
            List<List<Question>> groups   = new ArrayList<>();
            List<String>         gTypes   = new ArrayList<>();
            String prevType = null;
            for (Question q : questions) {
                String qt = q.getType() != null ? q.getType() : "single";
                if (!qt.equals(prevType)) {
                    groups.add(new ArrayList<>());
                    gTypes.add(qt);
                    prevType = qt;
                }
                groups.get(groups.size() - 1).add(q);
            }

            boolean firstItem = true;
            for (int g = 0; g < groups.size(); g++) {
                List<Question> grp   = groups.get(g);
                String         gType = gTypes.get(g);

                // 找題型順序 index 以決定中文節號
                int    typeIdx = java.util.Arrays.asList(TYPE_ORDER).indexOf(gType);
                String cn      = typeIdx >= 0 ? CN_NUMS[typeIdx]  : String.valueOf(g + 1);
                String name    = typeIdx >= 0 ? TYPE_NAMES[typeIdx] : gType;

                // 節標題段落
                XWPFParagraph sectionP = doc.createParagraph();
                sectionP.setSpacingBefore(g > 0 ? 240 : 0);
                sectionP.setSpacingAfter(120);
                String titleStr = cn + "、" + name;
                if (s.isShowPoints() && s.getPointsPerQuestion() > 0) {
                    titleStr += "（每題 " + s.getPointsPerQuestion() + " 分）";
                }
                applyStyle(sectionP.createRun(), cjkFont, fontSize, true).setText(titleStr);

                for (Question q : grp) {
                    addQuestionItem(doc, s, q, cjkFont, fontSize, displayNum++, !firstItem, spacingTwips);
                    firstItem = false;
                }
            }
        }
    }

    // ── 單道題目（題幹 + 選項 + 作答空間）────────────────────────────────
    private void addQuestionItem(XWPFDocument doc, Settings s, Question q,
                                  String cjkFont, double fontSize,
                                  int displayNum, boolean addSpacing, int spacingTwips) {
        String num = formatNumber(s.getNumberingStyle(), displayNum);

        // 題幹
        XWPFParagraph stemP = doc.createParagraph();
        stemP.setSpacingAfter(0);
        if (addSpacing) stemP.setSpacingBefore(spacingTwips);
        applyLineSpacing(stemP, s.getLineSpacing());
        applyStyle(stemP.createRun(), cjkFont, fontSize, false)
                .setText(num + " " + (q.getStem() != null ? q.getStem() : ""));

        // 選項（單選 / 多選）
        if (q.getOptions() != null && !q.getOptions().isEmpty()) {
            int cols = s.getOptionColumns() > 0 ? s.getOptionColumns() : 1;
            if (cols == 1) {
                addOptionsSingleCol(doc, q.getOptions(), s, cjkFont, fontSize);
            } else {
                addOptionsMultiCol(doc, q.getOptions(), s, cjkFont, fontSize, cols);
            }
        }

        // 作答空間（計算題 / 簡答題）— 教師版改為顯示解析，不留空格
        String qType   = q.getType() != null ? q.getType() : "single";
        if (s.isShowAnswerKey()) {
            addInlineAnswer(doc, q, s, cjkFont, fontSize);
        } else {
            int ansLines = s.getOpenQuestionLines() > 0 ? s.getOpenQuestionLines() : 4;
            if (("calculation".equals(qType) || "short".equals(qType)) && ansLines > 0) {
                addAnswerSpace(doc, s, cjkFont, fontSize * 0.9, ansLines);
            }
        }
    }

    // ── 教師版：題目下方內嵌答案與解析 ────────────────────────────────────
    private void addInlineAnswer(XWPFDocument doc, Question q, Settings s,
                                  String cjkFont, double fontSize) {
        String qType = q.getType() != null ? q.getType() : "single";

        // 組合答案行文字
        String ansLine = null;
        if ("multiple".equals(qType)) {
            if (q.getAnswers() != null && !q.getAnswers().isEmpty()) {
                ansLine = "答案：" + String.join("、", q.getAnswers());
            } else if (q.getAnswer() != null && !q.getAnswer().isBlank()) {
                ansLine = "答案：" + q.getAnswer();
            }
        } else if ("fill".equals(qType)) {
            if (q.getAnswers() != null && !q.getAnswers().isEmpty()) {
                ansLine = "答案：" + String.join("；", q.getAnswers());
            } else if (q.getAnswer() != null && !q.getAnswer().isBlank()) {
                ansLine = "答案：" + q.getAnswer();
            }
        } else if ("short".equals(qType)) {
            // short 用 model_answer，不做 ansLine
        } else {
            if (q.getAnswer() != null && !q.getAnswer().isBlank()) {
                ansLine = "答案：" + q.getAnswer();
            }
        }

        // 答案行
        if (ansLine != null) {
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingBefore(60);
            p.setSpacingAfter(0);
            applyLineSpacing(p, s.getLineSpacing());
            addLeftBorder(p, "9CB39E");
            XWPFRun run = applyStyle(p.createRun(), cjkFont, fontSize, true);
            run.setColor("2D6A4F");
            run.setText("    " + ansLine);
        }

        // 簡答題：參考答案
        if ("short".equals(qType) && q.getModelAnswer() != null && !q.getModelAnswer().isBlank()) {
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingBefore(ansLine != null ? 0 : 60);
            p.setSpacingAfter(0);
            applyLineSpacing(p, s.getLineSpacing());
            addLeftBorder(p, "9CB39E");
            XWPFRun run = applyStyle(p.createRun(), cjkFont, fontSize * 0.92, false);
            run.setColor("2D6A4F");
            run.setText("    參考答案：" + q.getModelAnswer());
        }

        // 簡答題：評分要點
        if ("short".equals(qType) && q.getScoringPoints() != null && !q.getScoringPoints().isEmpty()) {
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingBefore(0);
            p.setSpacingAfter(0);
            applyLineSpacing(p, s.getLineSpacing());
            addLeftBorder(p, "9CB39E");
            XWPFRun run = applyStyle(p.createRun(), cjkFont, fontSize * 0.88, false);
            run.setColor("555555");
            StringBuilder sb = new StringBuilder("    評分要點：");
            for (int i = 0; i < q.getScoringPoints().size(); i++) {
                if (i > 0) sb.append("　");
                sb.append(i + 1).append(". ").append(q.getScoringPoints().get(i));
            }
            run.setText(sb.toString());
        }

        // 計算題：解題步驟
        if ("calculation".equals(qType) && q.getSolutionSteps() != null && !q.getSolutionSteps().isBlank()) {
            String[] lines = q.getSolutionSteps().split("\n");
            XWPFParagraph labelP = doc.createParagraph();
            labelP.setSpacingBefore(60);
            labelP.setSpacingAfter(0);
            applyLineSpacing(labelP, s.getLineSpacing());
            addLeftBorder(labelP, "D4EDDA");
            XWPFRun labelRun = applyStyle(labelP.createRun(), cjkFont, fontSize * 0.88, true);
            labelRun.setColor("2D6A4F");
            labelRun.setText("    解題步驟：");
            for (String line : lines) {
                if (line.isBlank()) continue;
                XWPFParagraph p = doc.createParagraph();
                p.setSpacingBefore(0);
                p.setSpacingAfter(0);
                applyLineSpacing(p, s.getLineSpacing());
                addLeftBorder(p, "D4EDDA");
                XWPFRun run = applyStyle(p.createRun(), cjkFont, fontSize * 0.88, false);
                run.setColor("333333");
                run.setText("    " + line);
            }
        }

        // 解析
        if (q.getExplanation() != null && !q.getExplanation().isBlank()) {
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingBefore(60);
            p.setSpacingAfter(0);
            applyLineSpacing(p, s.getLineSpacing());
            addLeftBorder(p, "E8E8E8");
            XWPFRun run = applyStyle(p.createRun(), cjkFont, fontSize * 0.88, false);
            run.setColor("444444");
            run.setText("    解析：" + q.getExplanation());
        }
    }

    /** 為段落加上左側細框線（模擬 CSS border-left） */
    private void addLeftBorder(XWPFParagraph p, String hexColor) {
        CTPPr ppr = p.getCTP().isSetPPr() ? p.getCTP().getPPr() : p.getCTP().addNewPPr();
        CTPBdr pBdr = ppr.isSetPBdr() ? ppr.getPBdr() : ppr.addNewPBdr();
        CTBorder left = pBdr.isSetLeft() ? pBdr.getLeft() : pBdr.addNewLeft();
        left.setVal(STBorder.SINGLE);
        left.setSz(BigInteger.valueOf(12));   // 約 1.5pt
        left.setSpace(BigInteger.valueOf(4));
        left.setColor(hexColor);
    }

    // ── 計算/簡答作答空間（N 條底線段落）────────────────────────────────
    private void addAnswerSpace(XWPFDocument doc, Settings s, String cjkFont,
                                 double fontSize, int lines) {
        for (int i = 0; i < lines; i++) {
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingAfter(0);
            applyLineSpacing(p, "1.5");
            XWPFRun run = applyStyle(p.createRun(), cjkFont, fontSize, false);
            run.setText("　");  // 全形空白占位，讓行高撐開
            // 底部細線模擬書寫橫線
            CTPPr ppr = p.getCTP().isSetPPr() ? p.getCTP().getPPr() : p.getCTP().addNewPPr();
            CTPBdr pBdr = ppr.isSetPBdr() ? ppr.getPBdr() : ppr.addNewPBdr();
            CTBorder bottom = pBdr.isSetBottom() ? pBdr.getBottom() : pBdr.addNewBottom();
            bottom.setVal(STBorder.SINGLE);
            bottom.setSz(BigInteger.valueOf(4));
            bottom.setSpace(BigInteger.valueOf(1));
            bottom.setColor("CCCCCC");
        }
    }

    // ── 選項：單欄 ────────────────────────────────────────────────────────
    private void addOptionsSingleCol(XWPFDocument doc, List<String> options, Settings s,
                                      String cjkFont, double fontSize) {
        long indentTwips = mmToTwips(s.getOptionIndentMm() > 0 ? s.getOptionIndentMm() : 10);
        for (int i = 0; i < options.size(); i++) {
            String label = formatOptionLabel(s.getOptionStyle(), i);
            String text  = stripOptionPrefix(options.get(i));
            XWPFParagraph p = doc.createParagraph();
            p.setIndentationLeft((int) indentTwips);
            p.setSpacingAfter(0);
            applyLineSpacing(p, s.getLineSpacing());
            applyStyle(p.createRun(), cjkFont, fontSize, false)
                    .setText(label + " " + text);
        }
    }

    // ── 選項：多欄（tab stop 分欄）────────────────────────────────────────
    private void addOptionsMultiCol(XWPFDocument doc, List<String> options, Settings s,
                                     String cjkFont, double fontSize, int cols) {
        int optIndent = s.getOptionIndentMm() > 0 ? s.getOptionIndentMm() : 10;
        int[] paperWH  = paperWidthMm(s);
        int contentW   = paperWH[0] - s.getMarginLeft() - s.getMarginRight();
        int availW     = contentW - optIndent;
        long indentTwips  = mmToTwips(optIndent);
        long colWidthTwips = mmToTwips(availW / cols);

        int rows = (int) Math.ceil((double) options.size() / cols);
        for (int row = 0; row < rows; row++) {
            XWPFParagraph p = doc.createParagraph();
            p.setIndentationLeft((int) indentTwips);
            p.setSpacingAfter(0);
            applyLineSpacing(p, s.getLineSpacing());

            // 設定 tab stops（從 indent 起算，每欄一個 stop）
            CTPPr ppr = p.getCTP().isSetPPr() ? p.getCTP().getPPr() : p.getCTP().addNewPPr();
            CTTabs tabs = ppr.addNewTabs();
            for (int c = 1; c < cols; c++) {
                CTTabStop tabStop = tabs.addNewTab();
                tabStop.setVal(STTabJc.LEFT);
                tabStop.setPos(BigInteger.valueOf(indentTwips + colWidthTwips * c));
            }

            for (int col = 0; col < cols; col++) {
                int optIdx = row * cols + col;
                if (optIdx >= options.size()) break;
                if (col > 0) p.createRun().addTab();
                String label = formatOptionLabel(s.getOptionStyle(), optIdx);
                String text  = stripOptionPrefix(options.get(optIdx));
                applyStyle(p.createRun(), cjkFont, fontSize, false)
                        .setText(label + " " + text);
            }
        }
    }

    // ── 解答頁 ────────────────────────────────────────────────────────────
    private void addAnswerKey(XWPFDocument doc, Settings s, List<Question> questions,
                               String cjkFont, double fontSize) {
        doc.createParagraph().createRun().addBreak(BreakType.PAGE);

        XWPFParagraph titleP = doc.createParagraph();
        titleP.setSpacingAfter(120);
        applyStyle(titleP.createRun(), cjkFont, 14, true).setText("解答與解析");

        // 以獨立計數器確保題號連續（不因跳過空答案而錯位）
        int keyNum = Math.max(1, s.getQuestionStartNumber());
        for (Question q : questions) {
            String qType  = q.getType() != null ? q.getType() : "single";
            // 取答案字串：多選取 answers list；其餘取 answer 字串
            String ansStr = null;
            if ("multiple".equals(qType) && q.getAnswers() != null && !q.getAnswers().isEmpty()) {
                ansStr = String.join("、", q.getAnswers());
            } else if (q.getAnswer() != null && !q.getAnswer().isBlank()) {
                ansStr = q.getAnswer();
            }

            if (ansStr == null) { keyNum++; continue; }

            StringBuilder sb = new StringBuilder();
            sb.append(formatNumber(s.getNumberingStyle(), keyNum))
              .append(" 答案：（").append(ansStr).append("）");
            if (q.getExplanation() != null && !q.getExplanation().isBlank()) {
                sb.append("　").append(q.getExplanation());
            }
            XWPFParagraph p = doc.createParagraph();
            p.setSpacingAfter(60);
            applyLineSpacing(p, s.getLineSpacing());
            applyStyle(p.createRun(), cjkFont, fontSize, false).setText(sb.toString());
            keyNum++;
        }
    }

    // ── 分隔線 ────────────────────────────────────────────────────────────
    private void addRule(XWPFDocument doc) {
        XWPFParagraph p = doc.createParagraph();
        p.setSpacingBefore(0);
        p.setSpacingAfter(0);
        CTPPr ppr = p.getCTP().isSetPPr() ? p.getCTP().getPPr() : p.getCTP().addNewPPr();
        CTPBdr pBdr = ppr.isSetPBdr() ? ppr.getPBdr() : ppr.addNewPBdr();
        CTBorder bottom = pBdr.isSetBottom() ? pBdr.getBottom() : pBdr.addNewBottom();
        bottom.setVal(STBorder.SINGLE);
        bottom.setSz(BigInteger.valueOf(4));
        bottom.setSpace(BigInteger.valueOf(1));
        bottom.setColor("auto");
    }

    // ── 樣式輔助 ─────────────────────────────────────────────────────────
    private XWPFRun applyStyle(XWPFRun run, String cjkFont, double ptSize, boolean bold) {
        run.setBold(bold);
        run.setFontSize((int) ptSize);
        run.setFontFamily("Arial",   XWPFRun.FontCharRange.ascii);
        run.setFontFamily(cjkFont,   XWPFRun.FontCharRange.hAnsi);
        run.setFontFamily(cjkFont,   XWPFRun.FontCharRange.eastAsia);
        run.setFontFamily(cjkFont,   XWPFRun.FontCharRange.cs);
        return run;
    }

    /** 設定段落行距（使用 CTSpacing 的 line + AUTO 規則）*/
    private void applyLineSpacing(XWPFParagraph p, String spacing) {
        double factor = switch (spacing != null ? spacing : "1.5") {
            case "1.0" -> 1.0;
            case "1.2" -> 1.2;
            case "2.0" -> 2.0;
            default    -> 1.5;
        };
        // 240 = 單行距（OOXML twips 換算），factor 倍數
        CTPPr ppr = p.getCTP().isSetPPr() ? p.getCTP().getPPr() : p.getCTP().addNewPPr();
        CTSpacing sp = ppr.isSetSpacing() ? ppr.getSpacing() : ppr.addNewSpacing();
        sp.setLine(BigInteger.valueOf((long)(240 * factor)));
        sp.setLineRule(STLineSpacingRule.AUTO);
    }

    // ── 選項標籤 ─────────────────────────────────────────────────────────
    /** 根據樣式產生選項標籤，如 "A." / "A)" / "(A)" / "①" */
    private String formatOptionLabel(String style, int index) {
        char letter = (char)('A' + index);
        return switch (style != null ? style : "A.") {
            case "A)"  -> String.valueOf(letter) + ")";
            case "(A)" -> "(" + letter + ")";
            case "①"  -> new String[]{"①","②","③","④","⑤","⑥","⑦","⑧"}[Math.min(index, 7)];
            default    -> String.valueOf(letter) + ".";
        };
    }

    /** 去除資料庫中已存在的選項前綴（A. A) (A) ① 均可處理）*/
    private String stripOptionPrefix(String opt) {
        if (opt == null) return "";
        return opt.replaceAll(
                "^[①②③④⑤⑥⑦⑧]\\s*"     // ① 圈碼
                + "|^\\([A-Z]\\)\\s*"          // (A) 括號
                + "|^[A-Z][.)、]\\s*",          // A. A) A、
                "").trim();
    }

    // ── 節標題 ────────────────────────────────────────────────────────────
    private String buildSectionTitle(Settings s) {
        String custom = s.getSectionTitle();
        if (custom != null && !custom.isBlank()) return custom;
        String base = "第一部分：單選題";
        if (s.isShowPoints() && s.getPointsPerQuestion() > 0) {
            base += "（每題 " + s.getPointsPerQuestion() + " 分）";
        }
        return base;
    }

    // ── 題號格式 ─────────────────────────────────────────────────────────
    private String formatNumber(String style, int n) {
        if ("一、".equals(style)) {
            String[] cn = {"一","二","三","四","五","六","七","八","九","十",
                    "十一","十二","十三","十四","十五","十六","十七","十八","十九","二十"};
            return (n <= cn.length ? cn[n - 1] : String.valueOf(n)) + "、";
        }
        if ("(1)".equals(style)) return "(" + n + ")";
        return n + ".";
    }

    // ── 工具 ─────────────────────────────────────────────────────────────
    private boolean hasAnswers(List<Question> questions) {
        return questions.stream().anyMatch(q ->
                (q.getAnswer() != null && !q.getAnswer().isBlank())
                || (q.getAnswers() != null && !q.getAnswers().isEmpty()));
    }

    /** 回傳紙張寬高（mm），已考慮橫向 */
    private int[] paperWidthMm(Settings s) {
        boolean landscape = "landscape".equals(s.getOrientation());
        return switch (s.getPaper()) {
            case "a3"       -> landscape ? new int[]{420, 297} : new int[]{297, 420};
            case "b5"       -> landscape ? new int[]{250, 176} : new int[]{176, 250};
            case "us-letter"-> landscape ? new int[]{279, 216} : new int[]{216, 279};
            default         -> landscape ? new int[]{297, 210} : new int[]{210, 297};
        };
    }

    /** 回傳紙張 twips 陣列 [width, height]（直向） */
    private int[] paperTwips(String paper) {
        return switch (paper) {
            case "a3"        -> new int[]{16838, 23811};
            case "b5"        -> new int[]{9979,  14174};
            case "us-letter" -> new int[]{12240, 15840};
            default          -> new int[]{11906, 16838};
        };
    }

    private long mmToTwips(int mm) {
        return Math.round(mm * 1440.0 / 25.4);
    }

    private String mapCjkFont(String cssFont) {
        if (cssFont == null || cssFont.isBlank()) return "標楷體";
        if (cssFont.contains("KaiTi") || cssFont.contains("楷"))  return "標楷體";
        if (cssFont.contains("SimSun") || cssFont.contains("明體")) return "新細明體";
        if (cssFont.contains("Serif") || cssFont.contains("serif")) return "標楷體";
        if (cssFont.contains("Sans")  || cssFont.contains("sans"))  return "微軟正黑體";
        if (cssFont.contains("Arial")) return "Arial";
        return "標楷體";
    }

    private double parseFontSize(String fontSize) {
        if (fontSize == null) return 12;
        try {
            return Double.parseDouble(fontSize.replace("pt", "").trim());
        } catch (NumberFormatException e) {
            return 12;
        }
    }
}

package com.example.teatime.model.dto;

import lombok.Data;
import java.util.List;

@Data
public class WordExportReq {
    private Settings settings = new Settings();
    private List<Question> questions;

    @Data
    public static class Settings {
        // ── 紙張版面 ────────────────────────────
        private String paper = "a4";
        private String orientation = "portrait";
        private int marginTop    = 25;
        private int marginBottom = 25;
        private int marginLeft   = 30;
        private int marginRight  = 25;

        // ── 字型 ────────────────────────────────
        private String font     = "";
        private String fontSize = "12pt";
        private String lineSpacing = "1.5";  // "1.0" | "1.2" | "1.5" | "2.0"

        // ── 頁首 ────────────────────────────────
        private String schoolName = "";
        private String examTitle  = "測驗題目卷";
        private String subject    = "";
        private String grade      = "";
        private String date       = "";
        private boolean headerLine = true;

        // ── 作答欄位 ────────────────────────────
        private boolean showClassName    = true;
        private boolean showSeatNo       = true;
        private boolean showStudentName  = true;
        private boolean showTotalScore   = false;   // 新增：總分欄

        // ── 題號 / 選項格式 ─────────────────────
        private String  numberingStyle    = "1.";   // "1." | "一、" | "(1)"
        private int     questionStartNumber = 1;    // 起始題號（接續出題時用）
        private String  optionStyle       = "A.";   // "A." | "A)" | "(A)" | "①"
        private int     optionColumns     = 1;      // 1 | 2 | 4
        private int     optionIndentMm    = 10;     // 選項左縮排（mm）
        private int     questionSpacingPt = 10;     // 題目間距（pt）
        private String  sectionTitle      = "";     // 空白 = 自動產生

        // ── 評分 ────────────────────────────────
        private boolean showPoints         = false;
        private int     pointsPerQuestion  = 5;

        // ── 分節 ────────────────────────────────
        private boolean autoSections      = true;   // 自動依題型分節（一、單選題…）
        private int     openQuestionLines = 4;      // 計算/簡答題作答行數（0=不留空）

        // ── 解答 / 頁尾 ─────────────────────────
        private boolean showAnswerKey = false;
        private String  footerNote    = "";
        private boolean showPageNumber  = false;
        private String  pageNumberAlign = "center";  // "left" | "center" | "right"
    }

    @Data
    public static class Question {
        /** 題型：single | multiple | fill | calculation | short */
        private String type = "single";

        /** 題幹 */
        private String stem;

        /** 選項（單選/多選用） */
        private List<String> options;

        /** 單選答案字母（A/B/C/D）或填充答案 */
        private String answer;

        /** 多選答案字母清單，如 ["A","C"] */
        private List<String> answers;

        /** 解析 */
        private String explanation;

        /** 計算題解題步驟 */
        private String solutionSteps;

        /** 簡答題參考答案 */
        private String modelAnswer;

        /** 簡答題評分要點 */
        private List<String> scoringPoints;
    }
}

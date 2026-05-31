package com.example.teatime.model.dto;

import lombok.Data;
import java.util.List;

@Data
public class ExamGenerateReq {
    private String subject;
    private String grade;
    private String topic;

    /** 向後相容：若 questionTypes 為空則產生此數量的單選題 */
    private int questionCount;

    private String documentContext;
    private int difficultyLevel = 2;
    private String bloomTarget;

    /**
     * 多題型設定（優先使用）。
     * 若不為空，questionCount 與預設題型均忽略。
     * 各 entry 可指定 type / count / points。
     */
    private List<QuestionTypeEntry> questionTypes;
}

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

    /** 題組設定（可與 questionTypes 並用），每個題組由 AI 一次產生題材與所有小題 */
    private List<QuestionGroupEntry> questionGroups;

    /**
     * 試卷結構（最優先）：依大題順序出題，單題與題組可交錯。
     * 若不為空，questionTypes 與 questionGroups 均忽略。
     */
    private List<ExamSectionEntry> sections;
}

package com.example.teatime.model.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Getter
@Setter
@NoArgsConstructor
@Entity
@Table(name = "exam_entities")
public class ExamEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "user_id")
    private UUID userId;

    @Column(name = "title")
    private String title;

    @Column(name = "subject", length = 50)
    private String subject;

    @Column(name = "grade", length = 50)
    private String grade;

    @Column(name = "topic", length = 200)
    private String topic;

    @Column(name = "question_count")
    private Integer questionCount;

    @Column(name = "difficulty_level")
    private Integer difficultyLevel;

    @Column(name = "bloom_level", length = 50)
    private String bloomLevel;

    // ── 正規化欄位（方便查詢與前端直接使用）──────────────────────────────

    /**
     * 批次 ID：同一次「智能出題」操作所產生的題目共用此 UUID，
     * 用於前端依批次分組顯示。
     */
    @Column(name = "batch_id")
    private UUID batchId;

    /** 題型：single | multiple | fill | calculation | short */
    @Column(name = "question_type", length = 20)
    private String questionType;

    /** 題幹正文（非結構化備援欄位） */
    @Column(name = "stem_text", columnDefinition = "text")
    private String stemText;

    /** 選項清單（單選/多選適用） */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "options_data", columnDefinition = "jsonb")
    private List<String> optionsData;

    /** 單選/填充/計算的答案字串（單選：字母；填充：逗號分隔；計算：最終答案） */
    @Column(name = "answer_text", length = 2000)
    private String answerText;

    /** 多選題答案字母清單，如 ["A","C"] */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "answers_data", columnDefinition = "jsonb")
    private List<String> answersData;

    /** 解析全文 */
    @Column(name = "explanation_text", columnDefinition = "text")
    private String explanationText;

    /** 本題配分 */
    @Column(name = "points")
    private Integer points;

    /** AI 驗證是否通過 */
    @Column(name = "is_valid")
    private Boolean isValid;

    /** 本題在批次中的排列順序（從 1 開始） */
    @Column(name = "batch_order")
    private Integer batchOrder;

    // ── 舊有 JSONB 欄位（向後相容）────────────────────────────────────────

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "content", columnDefinition = "jsonb")
    private Map<String, Object> content;

    // ── 題組（非題組題目皆為 null）────────────────────────────
    /** 同一題組的小題共用同一個 groupId */
    @Column(name = "group_id")
    private UUID groupId;

    /** 在題組中的小題序號（1 起算） */
    @Column(name = "group_order")
    private Integer groupOrder;

    /** 題組類型名稱，例如「閱讀測驗」 */
    @Column(name = "group_label", length = 50)
    private String groupLabel;

    /** 題組共用題材（文章、情境、數據等） */
    @Column(name = "group_context", columnDefinition = "text")
    private String groupContext;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "feedback_log", columnDefinition = "jsonb")
    private List<Map<String, Object>> feedbackLog;

    @Column(name = "created_at")
    private LocalDateTime createdAt;

    @Column(name = "updated_at")
    private LocalDateTime updatedAt;

    @PrePersist
    private void prePersist() {
        if (createdAt == null) createdAt = LocalDateTime.now();
        updatedAt = LocalDateTime.now();
    }

    @PreUpdate
    private void preUpdate() {
        updatedAt = LocalDateTime.now();
    }
}

package com.example.teatime.model.dto;

import lombok.Builder;
import lombok.Data;

/**
 * Validation Pipeline 的驗證結果
 */
@Data
@Builder
public class ValidationResult {
    private boolean isValid;         // 是否通過驗證
    private String confidenceLevel;  // 信心水準 (High Confidence, Needs Human Review)
    private String feedbackMessage;  // 系統給老師的建議訊息
}
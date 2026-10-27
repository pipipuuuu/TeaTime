package com.example.teatime.model.dto;

import lombok.Data;
import java.util.List;

/**
 * 題組設定：一段共用題材（由 AI 撰寫）＋ 數個小題。
 * 例：{ groupType: "en_reading_group", items: [ { type: "single", count: 4, points: 2 } ] }
 */
@Data
public class QuestionGroupEntry {

    /** 題組類型代碼，例如 zh_reading_group、en_cloze_group、math_scenario_group */
    private String groupType;

    /** 小題組成（依序展開）：type / count / points */
    private List<QuestionTypeEntry> items;
}

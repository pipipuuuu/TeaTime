package com.example.teatime.model.dto;

import lombok.Data;

/**
 * 單一題型的出題設定：指定題型、題數、每題配分。
 * 例：{ type: "single", count: 5, points: 4 }
 */
@Data
public class QuestionTypeEntry {

    /** 題型代碼：single | multiple | fill | calculation | short */
    private String type = "single";

    /** 此題型要出幾題（1–30） */
    private int count = 1;

    /** 此題型每題配分（1–100） */
    private int points = 5;
}

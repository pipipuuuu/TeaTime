package com.example.teatime.model.dto;

import lombok.Data;
import java.util.List;

/**
 * 試卷中的一個大題（依段考卷「一、二、三…」順序）。
 *   kind = "single"：type / subType / count / points
 *   kind = "group" ：groupType / type（小題題型）/ groupCount 組 × itemsPerGroup 小題 / points
 */
@Data
public class ExamSectionEntry {

    /** single | group */
    private String kind = "single";

    /** 大題名稱，例如「字彙與文法」「克漏字」 */
    private String title;

    /** 基本題型（題組時為小題題型）：single | multiple | fill | calculation | short */
    private String type = "single";

    /** 單題子題型代碼（例如 zh_annotation、en_guided） */
    private String subType;

    /** 單題題數 */
    private int count;

    /** 題組類型代碼（例如 en_cloze_group） */
    private String groupType;

    /** 每一組各自的小題數（優先使用；例如 [3, 5, 4] 表示 3 組，分別 3、5、4 題） */
    private List<Integer> groupSizes;

    /** 題組組數（groupSizes 為空時使用，搭配 itemsPerGroup） */
    private int groupCount;

    /** 每組小題數 */
    private int itemsPerGroup;

    /** 每題（每小題）配分 */
    private int points = 2;
}

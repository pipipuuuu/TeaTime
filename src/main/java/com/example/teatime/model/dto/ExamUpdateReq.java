package com.example.teatime.model.dto;

import lombok.Data;

import java.util.Map;

@Data
public class ExamUpdateReq {
    private String title;
    private String bloomLevel;
    private Integer difficultyLevel;
    private Map<String, Object> content;
}

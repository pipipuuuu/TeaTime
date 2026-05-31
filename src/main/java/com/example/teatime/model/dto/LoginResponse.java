package com.example.teatime.model.dto;

import lombok.AllArgsConstructor;
import lombok.Data;

import java.time.LocalDateTime;
import java.util.UUID;

@Data
@AllArgsConstructor
public class LoginResponse {
    private String token;
    private UUID userId;
    private String username;
    private String displayName;
    private String email;
    private String subjects;
    private LocalDateTime createdAt;
}

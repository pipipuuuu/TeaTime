package com.example.teatime.controller;

import com.example.teatime.model.dto.LoginRequest;
import com.example.teatime.model.dto.LoginResponse;
import com.example.teatime.model.dto.RegisterRequest;
import com.example.teatime.model.entity.UserEntity;
import com.example.teatime.service.auth.JwtService;
import com.example.teatime.service.auth.UserService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequestMapping("/api/auth")
@RequiredArgsConstructor
public class AuthController {

    private final UserService userService;
    private final JwtService jwtService;
    private final AuthenticationManager authenticationManager;

    @PostMapping("/register")
    public ResponseEntity<?> register(@RequestBody RegisterRequest req) {
        try {
            UserEntity user = userService.register(req);
            String token = jwtService.generateToken(user);
            return ResponseEntity.ok(toResponse(token, user));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("message", e.getMessage()));
        }
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody LoginRequest req) {
        try {
            authenticationManager.authenticate(
                    new UsernamePasswordAuthenticationToken(req.getUsername(), req.getPassword()));
            UserEntity user = (UserEntity) userService.loadUserByUsername(req.getUsername());
            String token = jwtService.generateToken(user);
            return ResponseEntity.ok(toResponse(token, user));
        } catch (Exception e) {
            return ResponseEntity.status(401).body(Map.of("message", "帳號或密碼錯誤"));
        }
    }

    @GetMapping("/me")
    public ResponseEntity<LoginResponse> me(Authentication auth) {
        UserEntity user = (UserEntity) auth.getPrincipal();
        return ResponseEntity.ok(toResponse(null, user));
    }

    @PutMapping("/profile")
    public ResponseEntity<?> updateProfile(@RequestBody RegisterRequest req, Authentication auth) {
        UserEntity current = (UserEntity) auth.getPrincipal();
        UserEntity updated = userService.updateProfile(current.getId(), req);
        String token = jwtService.generateToken(updated);
        return ResponseEntity.ok(toResponse(token, updated));
    }

    private LoginResponse toResponse(String token, UserEntity user) {
        return new LoginResponse(
                token,
                user.getId(),
                user.getUsername(),
                user.getDisplayName(),
                user.getEmail(),
                user.getSubjects(),
                user.getCreatedAt()
        );
    }
}

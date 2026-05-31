package com.example.teatime.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;

@Configuration
public class TypstConfig {

    @Value("${app.typst.command:typst}")
    private String typstCommand;

    @Value("${app.typst.timeout-seconds:60}")
    private long timeoutSeconds;

    public String getTypstCommand() {
        return typstCommand;
    }

    public long getTimeoutSeconds() {
        return timeoutSeconds;
    }
}

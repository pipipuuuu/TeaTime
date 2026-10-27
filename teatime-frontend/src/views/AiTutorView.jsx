import React from 'react';

export default function AiTutorView() {
    return (
        <iframe
            src="/ai-tutor/index.html"
            className="w-full h-full border-0"
            title="課後 AI 助教"
            allow="microphone"
        />
    );
}

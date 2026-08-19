import OpenClawProtocol
import Testing
@testable import OpenClaw

struct TalkModeGatewayConfigTests {
    @Test func `mlx provider does not inherit elevenlabs defaults`() {
        let snapshot = ConfigSnapshot(
            path: nil,
            exists: true,
            raw: nil,
            hash: nil,
            parsed: nil,
            valid: true,
            config: [
                "talk": AnyCodable([
                    "provider": "mlx",
                    "providers": [
                        "mlx": [
                            "modelId": "mlx-community/fish-audio-s2-pro-8bit",
                            "voiceId": "unused-voice",
                            "referenceAudioPath": "/tmp/reference.wav",
                            "referenceText": "reference transcript",
                        ],
                    ],
                    "resolved": [
                        "provider": "mlx",
                        "config": [
                            "voiceId": "unused-voice",
                            "modelId": "mlx-community/fish-audio-s2-pro-8bit",
                            "referenceAudioPath": "/tmp/reference.wav",
                            "referenceText": "reference transcript",
                        ],
                    ],
                    "speechLocale": "ru-RU",
                    "idleTimeoutS": 30,
                ]),
            ],
            issues: nil)

        let parsed = TalkModeGatewayConfigParser.parse(
            snapshot: snapshot,
            defaultProvider: "elevenlabs",
            defaultModelIdFallback: "eleven_v3",
            defaultSilenceTimeoutMs: TalkDefaults.silenceTimeoutMs,
            envVoice: "env-voice",
            sagVoice: "sag-voice",
            envApiKey: "env-key")

        #expect(parsed.activeProvider == "mlx")
        #expect(parsed.modelId == "mlx-community/fish-audio-s2-pro-8bit")
        #expect(parsed.apiKey == nil)
        #expect(parsed.voiceId == "unused-voice")
        #expect(parsed.speechLocaleID == "ru-RU")
        #expect(parsed.idleTimeoutS == 30)
        #expect(parsed.referenceAudioPath == "/tmp/reference.wav")
        #expect(parsed.referenceText == "reference transcript")
    }

    @Test func `uses local idle timeout when gateway talk payload omits it`() {
        let snapshot = ConfigSnapshot(
            path: nil,
            exists: true,
            raw: nil,
            hash: nil,
            parsed: nil,
            valid: true,
            config: [
                "talk": AnyCodable([
                    "silenceTimeoutMs": 700,
                ]),
            ],
            issues: nil)
        let localTalk: [String: AnyCodable] = [
            "idleTimeoutS": AnyCodable(30),
        ]

        let parsed = TalkModeGatewayConfigParser.parse(
            snapshot: snapshot,
            defaultProvider: "elevenlabs",
            defaultModelIdFallback: "eleven_v3",
            defaultSilenceTimeoutMs: TalkDefaults.silenceTimeoutMs,
            envVoice: nil,
            sagVoice: nil,
            envApiKey: nil,
            localTalk: localTalk)

        #expect(parsed.idleTimeoutS == 30)
        #expect(parsed.silenceTimeoutMs == 700)
    }

    @Test func `prefers gateway idle timeout over local file`() {
        let snapshot = ConfigSnapshot(
            path: nil,
            exists: true,
            raw: nil,
            hash: nil,
            parsed: nil,
            valid: true,
            config: [
                "talk": AnyCodable([
                    "idleTimeoutS": 45,
                ]),
            ],
            issues: nil)

        let parsed = TalkModeGatewayConfigParser.parse(
            snapshot: snapshot,
            defaultProvider: "elevenlabs",
            defaultModelIdFallback: "eleven_v3",
            defaultSilenceTimeoutMs: TalkDefaults.silenceTimeoutMs,
            envVoice: nil,
            sagVoice: nil,
            envApiKey: nil,
            localTalk: ["idleTimeoutS": AnyCodable(30)])

        #expect(parsed.idleTimeoutS == 45)
    }

    @Test func `reads idle timeout from a local config snapshot`() {
        let snapshot = TalkModeGatewayConfigParser.snapshot(fromLocalConfig: [
            "talk": [
                "idleTimeoutS": 30,
                "silenceTimeoutMs": 700,
            ],
        ])

        #expect(snapshot != nil)
        let parsed = TalkModeGatewayConfigParser.parse(
            snapshot: snapshot!,
            defaultProvider: "elevenlabs",
            defaultModelIdFallback: "eleven_v3",
            defaultSilenceTimeoutMs: TalkDefaults.silenceTimeoutMs,
            envVoice: nil,
            sagVoice: nil,
            envApiKey: nil)

        #expect(parsed.idleTimeoutS == 30)
        #expect(parsed.silenceTimeoutMs == 700)
    }
}

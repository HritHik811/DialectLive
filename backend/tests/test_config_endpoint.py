"""The REST surface: /health and /api/config."""

from gemini_live_client import INPUT_SAMPLE_RATE, OUTPUT_SAMPLE_RATE
from personas import config_payload


def test_health(client):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["model"] == "gemini-test-model"
    # How busy the server is helps an attacker and nobody else.
    assert "active_sessions" not in body
    # Published so a deployment can be checked against the browser pipeline
    # without reading the source.
    assert body["input_sample_rate"] == INPUT_SAMPLE_RATE == 16000
    assert body["output_sample_rate"] == OUTPUT_SAMPLE_RATE == 24000


def test_config_matches_the_source_of_truth(client):
    response = client.get("/api/config")
    assert response.status_code == 200
    assert response.json() == config_payload()


def test_config_is_usable_by_the_pickers(client):
    payload = client.get("/api/config").json()
    assert payload["languages"] and payload["scenarios"] and payload["proficiencyLevels"]
    # Every id the UI could send back must be a string the start handler accepts.
    for language in payload["languages"]:
        assert isinstance(language["id"], str)
        for dialect in language["dialects"]:
            assert isinstance(dialect["id"], str)


def test_cors_headers_for_an_allowed_origin(client):
    response = client.get("/api/config", headers={"origin": "https://app.example.com"})
    assert response.headers["access-control-allow-origin"] == "https://app.example.com"


def test_no_cors_headers_for_an_unlisted_origin(client):
    response = client.get("/api/config", headers={"origin": "https://evil.example.com"})
    assert "access-control-allow-origin" not in response.headers


def test_preflight_is_answered(client):
    response = client.options(
        "/api/config",
        headers={
            "origin": "http://localhost:5173",
            "access-control-request-method": "GET",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"

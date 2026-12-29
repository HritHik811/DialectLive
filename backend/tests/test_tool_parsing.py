"""
Normalisation of Live API messages into client events.

`parse_live_message` is split out of `LiveSession.receive()` precisely so it can
be tested against stub messages — the real failure mode here is the model
returning a slightly-off tool payload, not the socket misbehaving.
"""

import base64

import pytest

from gemini_live_client import parse_live_message


class Stub:
    """Attribute bag that mimics the protobuf-ish objects the SDK yields."""

    def __init__(self, **fields):
        self.__dict__.update(fields)


def server_content(**fields):
    defaults = {
        "interrupted": False,
        "model_turn": None,
        "input_transcription": None,
        "output_transcription": None,
        "turn_complete": False,
    }
    defaults.update(fields)
    return Stub(server_content=Stub(**defaults), tool_call=None)


def feedback_message(args, call_id="call-1", name="provide_feedback"):
    return Stub(
        server_content=None,
        tool_call=Stub(function_calls=[Stub(name=name, id=call_id, args=args)]),
    )


class TestServerContent:
    def test_empty_message_yields_nothing(self):
        assert parse_live_message(Stub(server_content=None, tool_call=None)) == []

    def test_audio_is_base64_encoded(self):
        raw = b"\x01\x02\x03\xff"
        message = server_content(
            model_turn=Stub(parts=[Stub(inline_data=Stub(data=raw))])
        )
        events = parse_live_message(message)
        assert events == [{"type": "audio", "data": base64.b64encode(raw).decode()}]

    def test_text_only_parts_are_skipped(self):
        message = server_content(
            model_turn=Stub(parts=[Stub(inline_data=None), Stub(inline_data=Stub(data=b""))])
        )
        assert parse_live_message(message) == []

    def test_transcripts_and_turn_complete(self):
        message = server_content(
            input_transcription=Stub(text="ich will ein Bier"),
            output_transcription=Stub(text="Passt scho"),
            turn_complete=True,
        )
        assert parse_live_message(message) == [
            {"type": "input_transcript", "text": "ich will ein Bier"},
            {"type": "output_transcript", "text": "Passt scho"},
            {"type": "turn_complete"},
        ]

    def test_empty_transcript_text_is_ignored(self):
        message = server_content(input_transcription=Stub(text=""))
        assert parse_live_message(message) == []

    def test_interruption_comes_first(self):
        # Order matters: the client must clear its playback queue before it
        # schedules any audio that arrived in the same message.
        message = server_content(
            interrupted=True,
            model_turn=Stub(parts=[Stub(inline_data=Stub(data=b"\x00"))]),
        )
        events = parse_live_message(message)
        assert events[0] == {"type": "interrupted"}
        assert events[1]["type"] == "audio"


class TestFeedbackToolCall:
    def test_full_payload(self):
        event = parse_live_message(
            feedback_message(
                {
                    "corrected_text": "ich möchte ein Bier",
                    "had_errors": True,
                    "error_notes": "Too blunt.",
                    "corrections": [
                        {
                            "original": "ich will",
                            "correction": "ich möchte",
                            "explanation": "More polite.",
                            "category": "politeness",
                        }
                    ],
                    "slang_used": [
                        {
                            "term": "passt scho",
                            "meaning": "that's fine",
                            "literal": "it fits already",
                            "usage_note": "Very Bavarian.",
                        }
                    ],
                }
            )
        )[0]

        assert event["type"] == "feedback"
        assert event["call_id"] == "call-1"
        assert event["corrections"][0]["category"] == "politeness"
        assert event["slang_used"][0]["literal"] == "it fits already"

    def test_missing_fields_default_safely(self):
        event = parse_live_message(feedback_message({}))[0]
        assert event["corrected_text"] == ""
        assert event["had_errors"] is False
        assert event["error_notes"] == ""
        assert event["corrections"] == []
        assert event["slang_used"] == []

    def test_corrections_override_a_false_had_errors(self):
        # The model contradicts itself fairly often; the structured list is the
        # more reliable signal, so it wins.
        event = parse_live_message(
            feedback_message(
                {
                    "had_errors": False,
                    "corrections": [{"original": "der Bier", "correction": "das Bier"}],
                }
            )
        )[0]
        assert event["had_errors"] is True

    @pytest.mark.parametrize(
        "correction",
        [
            {"original": "", "correction": "das Bier"},  # nothing to highlight
            {"original": "der Bier", "correction": ""},  # nothing to suggest
            {"original": "der Bier"},
            "a bare string",
            None,
            42,
        ],
    )
    def test_unrenderable_corrections_are_dropped(self, correction):
        event = parse_live_message(
            feedback_message({"had_errors": True, "corrections": [correction]})
        )[0]
        assert event["corrections"] == []

    def test_correction_category_defaults_to_other(self):
        event = parse_live_message(
            feedback_message(
                {"corrections": [{"original": "a", "correction": "b", "explanation": "x"}]}
            )
        )[0]
        assert event["corrections"][0]["category"] == "other"

    @pytest.mark.parametrize(
        "slang", [{"meaning": "no term here"}, {"term": ""}, "che", None, 7]
    )
    def test_malformed_slang_is_dropped(self, slang):
        event = parse_live_message(feedback_message({"slang_used": [slang]}))[0]
        assert event["slang_used"] == []

    def test_slang_optional_fields_become_empty_strings(self):
        event = parse_live_message(
            feedback_message({"slang_used": [{"term": "che", "meaning": "hey"}]})
        )[0]
        assert event["slang_used"] == [
            {"term": "che", "meaning": "hey", "literal": "", "usage_note": ""}
        ]

    @pytest.mark.parametrize("raw", [None, "not a list", 5, {"a": 1}])
    def test_non_list_collections_are_tolerated(self, raw):
        event = parse_live_message(
            feedback_message({"corrections": raw, "slang_used": raw})
        )[0]
        assert event["corrections"] == []
        assert event["slang_used"] == []

    def test_other_tool_calls_are_ignored(self):
        assert parse_live_message(feedback_message({}, name="some_other_tool")) == []

    def test_args_of_none_is_tolerated(self):
        event = parse_live_message(feedback_message(None))[0]
        assert event["corrected_text"] == ""

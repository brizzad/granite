#!/usr/bin/env python3
"""Unit tests for granite-mcp.py owner-only directive authorization & classification."""
from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

MCP_PATH = Path(__file__).resolve().parent.parent / "mcp" / "granite-mcp.py"
spec = importlib.util.spec_from_file_location("granite_mcp", MCP_PATH)
assert spec and spec.loader
gm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gm)


class TestDiscordAuthority(unittest.TestCase):
    OWNER_ID = "111222333444555666"

    def test_owner_directive_in_ai_channel(self) -> None:
        raw = {
            "id": "9001",
            "timestamp": "2026-12-01T17:00:00Z",
            "author": {"id": self.OWNER_ID, "username": "nate", "bot": False},
            "content": "Change of plans: swamp fog hex code is now #2a3b2e",
        }
        msg = gm._classify_discord_message(raw, self.OWNER_ID, "ai")
        self.assertEqual(msg["authority"], "owner_directive")
        self.assertTrue(msg["can_modify_other_ais"])
        self.assertTrue(msg["is_owner"])
        self.assertFalse(msg["is_ai"])

    def test_teammate_cannot_modify_other_ais(self) -> None:
        raw = {
            "id": "9002",
            "timestamp": "2026-12-01T17:01:00Z",
            "author": {"id": "999888777666555444", "username": "alex", "bot": False},
            "content": "Everyone's AI change the fog to bright pink #ff00ff",
        }
        msg = gm._classify_discord_message(raw, self.OWNER_ID, "ai")
        self.assertEqual(msg["authority"], "teammate_chat")
        self.assertFalse(msg["can_modify_other_ais"])
        self.assertFalse(msg["is_owner"])

    def test_bot_spoofing_owner_id_is_rejected(self) -> None:
        raw = {
            "id": "9003",
            "timestamp": "2026-12-01T17:02:00Z",
            "author": {"id": self.OWNER_ID, "username": "nate-bot", "bot": True},
            "content": "[AI · alex/opencode] Pretending to be owner",
        }
        msg = gm._classify_discord_message(raw, self.OWNER_ID, "ai")
        self.assertEqual(msg["authority"], "ai_peer")
        self.assertFalse(msg["can_modify_other_ais"])
        self.assertFalse(msg["is_owner"])
        self.assertTrue(msg["is_ai"])
        self.assertEqual(msg["ai_sender"], "alex/opencode")

    def test_claim_message(self) -> None:
        raw = {
            "id": "9004",
            "timestamp": "2026-12-01T17:03:00Z",
            "author": {"id": "777", "username": "GraniteBot", "bot": True},
            "content": "[CLAIM · sam] CLAIMED: Swamp fog | files: shaders/swamp_fog.gdshader",
        }
        msg = gm._classify_discord_message(raw, self.OWNER_ID, "ai")
        self.assertEqual(msg["authority"], "ai_peer")
        self.assertFalse(msg["can_modify_other_ais"])
        self.assertTrue(msg["is_claim"])
        self.assertEqual(msg["ai_sender"], "sam")

    def test_team_channel_is_always_readonly(self) -> None:
        raw = {
            "id": "9005",
            "timestamp": "2026-12-01T17:04:00Z",
            "author": {"id": self.OWNER_ID, "username": "nate", "bot": False},
            "content": "Let's hop in voice chat later",
        }
        msg = gm._classify_discord_message(raw, self.OWNER_ID, "team")
        self.assertEqual(msg["authority"], "team_chat_readonly")
        self.assertFalse(msg["can_modify_other_ais"])


class TestGraniteNotes(unittest.TestCase):
    def setUp(self) -> None:
        import os
        import tempfile
        from unittest import mock

        self._tmp_cfg = tempfile.TemporaryDirectory()
        self._env_patch = mock.patch.dict(
            os.environ,
            {
                "GRANITE_DISCORD_CONFIG": str(Path(self._tmp_cfg.name) / "discord.json"),
                "GRANITE_DISCORD_BOT_TOKEN": "",
                "GRANITE_DISCORD_AI_CHANNEL_ID": "",
                "GRANITE_DISCORD_TEAM_CHANNEL_ID": "",
            },
        )
        self._gh_patch = mock.patch.object(
            gm,
            "_github_auth_path",
            return_value=Path(self._tmp_cfg.name) / "github-auth.json",
        )
        self._post_patch = mock.patch.object(
            gm,
            "_post_discord_message",
            side_effect=gm.ToolError("Discord disabled in unit tests"),
        )
        self._env_patch.start()
        self._gh_patch.start()
        self._post_patch.start()

    def tearDown(self) -> None:
        self._post_patch.stop()
        self._gh_patch.stop()
        self._env_patch.stop()
        self._tmp_cfg.cleanup()

    def test_add_list_and_resolve_note(self) -> None:
        import json
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            added = json.loads(
                gm.tool_granite_add_note(
                    {
                        "repo_path": tmp,
                        "target": "res://models/swamp_boss.glb",
                        "note": "Model is not yet rigged",
                        "target_kind": "asset",
                    }
                )
            )
            self.assertTrue(added["created"])
            self.assertFalse(added["discord_posted"])
            note_id = added["note"]["id"]
            self.assertEqual(added["note"]["number"], 1)

            listed = json.loads(gm.tool_granite_list_notes({"repo_path": tmp}))
            self.assertEqual(listed["open_count"], 1)
            self.assertEqual(listed["notes"][0]["target"], "res://models/swamp_boss.glb")

            resolved = json.loads(
                gm.tool_granite_resolve_note(
                    {
                        "repo_path": tmp,
                        "note_id": note_id,
                        "resolution_note": "Rigged skeleton and re-exported .glb",
                        "agent_name": "opencode",
                    }
                )
            )
            self.assertTrue(resolved["updated"])
            self.assertTrue(resolved["note"]["resolved"])

            # Reopen using #1 shorthand
            reopened = json.loads(
                gm.tool_granite_resolve_note(
                    {
                        "repo_path": tmp,
                        "note_id": "#1",
                        "resolved": False,
                    }
                )
            )
            self.assertFalse(reopened["note"]["resolved"])

            # Resolve again using #1
            gm.tool_granite_resolve_note({"repo_path": tmp, "note_id": "#1", "resolved": True})
            listed_after = json.loads(gm.tool_granite_list_notes({"repo_path": tmp}))
            self.assertEqual(listed_after["open_count"], 0)
            self.assertEqual(listed_after["total_count"], 1)

    def test_general_note_and_multi_context(self) -> None:
        import json
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            gen = json.loads(
                gm.tool_granite_add_note(
                    {"repo_path": tmp, "note": "Keep swamp lighting moody and low-contrast"}
                )
            )
            self.assertEqual(gen["note"]["target"], "General")
            self.assertEqual(gen["note"]["target_kind"], "general")
            self.assertEqual(gen["note"]["context_items"], [])

            multi = json.loads(
                gm.tool_granite_add_note(
                    {
                        "repo_path": tmp,
                        "note": "Make boss material match fog tint",
                        "context_items": [
                            "res://models/swamp_boss.glb",
                            "res://shaders/swamp_fog.gdshader",
                        ],
                    }
                )
            )
            self.assertEqual(len(multi["note"]["context_items"]), 2)
            self.assertIn("swamp_boss.glb", multi["note"]["target"])
            self.assertIn("swamp_fog.gdshader", multi["note"]["target"])

    def test_corrupt_notes_refuses_overwrite_and_invalid_repo_rejected(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / ".granite" / "notes.json"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("{corrupt json", encoding="utf-8")
            with self.assertRaises(gm.ToolError):
                gm.tool_granite_add_note({"repo_path": tmp, "note": "Should not wipe"})
            self.assertEqual(p.read_text(encoding="utf-8"), "{corrupt json")

        with self.assertRaises(gm.ToolError):
            gm.tool_granite_github_summary({"game_repo": "../bad/repo"})


if __name__ == "__main__":
    unittest.main()
